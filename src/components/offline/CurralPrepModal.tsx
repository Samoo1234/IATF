'use client';

import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  DownloadCloud,
  X,
  CheckCircle2,
  Building2,
  Calendar,
  Sparkles,
  ShieldCheck,
  AlertCircle,
  AlertTriangle
} from 'lucide-react';
import { syncEngine, APP_VERSION, type CurralPrepResult } from '@/lib/offline/syncEngine';
import { useActiveFarm } from '@/context/FarmContext';
import { useActiveSeason } from '@/context/SeasonContext';
import { getLots, type LotStat } from '@/lib/db';

interface CurralPrepModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function CurralPrepModal({ isOpen, onClose }: CurralPrepModalProps) {
  const { activeFarmId, activeFarm } = useActiveFarm();
  const { activeSeason, activeSeasonId } = useActiveSeason();

  const [lots, setLots] = useState<LotStat[]>([]);
  const [selectedLotIds, setSelectedLotIds] = useState<string[]>([]);
  const [downloadAll, setDownloadAll] = useState(true);
  const [isLoadingLots, setIsLoadingLots] = useState(false);
  const [lotsLoaded, setLotsLoaded] = useState(false);
  const [lotsLoadError, setLotsLoadError] = useState<string | null>(null);

  const [isDownloading, setIsDownloading] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressStep, setProgressStep] = useState('');
  const [downloadResult, setDownloadResult] = useState<CurralPrepResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDownloadResult(null);
    setErrorMsg(null);
    setLotsLoadError(null);
    setLotsLoaded(false);

    if (!activeFarmId) return;

    let mounted = true;
    async function loadFarmLots() {
      setIsLoadingLots(true);
      setLotsLoadError(null);
      try {
        const loadedLots = await getLots(true, activeFarmId!);
        if (!mounted) return;
        setLots(loadedLots);
        setSelectedLotIds(loadedLots.map((l) => l.id));
        setLotsLoaded(true);
      } catch (err) {
        console.error('Erro ao carregar lotes para o curral:', err);
        if (!mounted) return;
        const msg = err instanceof Error ? err.message : 'Falha ao consultar lotes ativos no servidor.';
        setLotsLoadError(msg);
        setLots([]);
        setLotsLoaded(false);
      } finally {
        if (mounted) setIsLoadingLots(false);
      }
    }

    void loadFarmLots();
    return () => {
      mounted = false;
    };
  }, [isOpen, activeFarmId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDownloading) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isDownloading, onClose]);

  if (!isOpen) return null;

  const handleStartDownload = async () => {
    if (!activeFarmId) return;

    setIsDownloading(true);
    setErrorMsg(null);
    setProgressPercent(5);
    setProgressStep('Iniciando preparação...');

    try {
      const targetLotIds = downloadAll ? undefined : selectedLotIds;
      const result = await syncEngine.downloadFarmDataForCurral(
        activeFarmId,
        activeSeasonId || undefined,
        targetLotIds,
        (p) => {
          setProgressPercent(p.percent);
          setProgressStep(p.step);
        }
      );
      setDownloadResult(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Falha ao baixar dados do servidor';
      setErrorMsg(msg);
    } finally {
      setIsDownloading(false);
    }
  };

  const toggleLotSelection = (lotId: string) => {
    if (selectedLotIds.includes(lotId)) {
      setSelectedLotIds(selectedLotIds.filter((id) => id !== lotId));
    } else {
      setSelectedLotIds([...selectedLotIds, lotId]);
    }
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-3 sm:p-4 overflow-y-auto bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="curral-prep-title"
    >
      <div className="relative w-full max-w-lg max-h-[calc(100dvh-1.5rem)] sm:max-h-[90dvh] my-auto flex flex-col bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden">
        <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="shrink-0 flex items-center justify-between p-4 sm:p-5 pb-3 sm:pb-4 border-b border-slate-800 relative z-10">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 shadow-sm shrink-0">
              <DownloadCloud className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 id="curral-prep-title" className="text-base font-black text-white truncate">Preparar para o Curral</h3>
              <p className="text-xs text-slate-400 truncate">
                Conferência completa para trabalhar sem internet • Versão <span className="font-mono text-emerald-400">{APP_VERSION}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isDownloading}
            aria-label="Fechar"
            className="p-2 text-slate-300 hover:text-white rounded-xl hover:bg-slate-800 border border-slate-700/70 transition-all disabled:opacity-30 shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {!downloadResult ? (
          <>
          <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 custom-scrollbar">
            <div className="p-3.5 rounded-2xl bg-slate-950/60 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-emerald-400" />
                  Propriedade:
                </span>
                <span className="font-bold text-white">{activeFarm?.name || 'Fazenda não selecionada'}</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-sky-400" />
                  Estação Reprodutiva:
                </span>
                <span className="font-bold text-white">{activeSeason?.name || 'Nenhuma selecionada'}</span>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs font-bold text-slate-300">Lotes para o Manejo:</label>
                <button
                  type="button"
                  onClick={() => setDownloadAll(!downloadAll)}
                  className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300"
                >
                  {downloadAll ? 'Selecionar lotes manualmente' : 'Baixar todos os lotes'}
                </button>
              </div>

              {downloadAll ? (
                <div className="space-y-2">
                  <div className="p-3 rounded-xl bg-emerald-950/20 border border-emerald-500/20 text-xs text-emerald-300 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>
                      {isLoadingLots
                        ? 'Consultando lotes ativos...'
                        : lotsLoadError
                        ? 'Lotes a conferir no download'
                        : lotsLoaded && lots.length > 0
                        ? `Todos os lotes ativos (${lots.length}) e suas matrizes serão baixados e conferidos.`
                        : 'Lotes a conferir no download (nenhum lote listado antes da sincronização).'}
                    </span>
                  </div>
                  {lotsLoadError && (
                    <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-[11px] text-red-400 flex items-center gap-2">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Erro ao consultar lotes: {lotsLoadError}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                  {isLoadingLots ? (
                    <p className="text-xs text-slate-500 py-3 text-center">Consultando lotes ativos...</p>
                  ) : lotsLoadError ? (
                    <p className="text-xs text-red-400 py-3 text-center">Erro ao consultar lotes: {lotsLoadError}</p>
                  ) : lots.length === 0 ? (
                    <p className="text-xs text-slate-500 py-3 text-center">Nenhum lote cadastrado.</p>
                  ) : (
                    lots.map((lot) => {
                      const isSelected = selectedLotIds.includes(lot.id);
                      return (
                        <div
                          key={lot.id}
                          onClick={() => toggleLotSelection(lot.id)}
                          className={`flex items-center justify-between p-2 rounded-xl border text-xs cursor-pointer transition-all ${
                            isSelected
                              ? 'bg-emerald-500/10 border-emerald-500/30 text-white'
                              : 'bg-slate-950/50 border-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => {}}
                              className="rounded border-slate-700 bg-slate-900 text-emerald-500 focus:ring-0"
                            />
                            <span className="font-bold font-mono">{lot.code}</span>
                            <span className="truncate max-w-[160px]">{lot.protocol_name || 'Lote IATF'}</span>
                          </div>
                          <span className="text-[10px] text-slate-400 font-mono">
                            {lot.worked_qty || 0} animais
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            <div className="p-3 rounded-2xl bg-slate-950 border border-slate-800 space-y-1 text-[11px] text-slate-400">
              <p className="font-semibold text-slate-300 mb-1 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                Checklist que será validado:
              </p>
              <div className="grid grid-cols-2 gap-1 text-[10px]">
                <span>• Fazenda e Estação</span>
                <span>• Telas prontas sem internet</span>
                <span>• Lotes e matrizes</span>
                <span>• Partidas/Saldos de sêmen</span>
                <span>• Reservas ativas</span>
                <span>• Versão do sistema ({APP_VERSION})</span>
              </div>
            </div>

            {isDownloading && (
              <div className="space-y-2 pt-1">
                <div className="flex justify-between text-xs text-slate-300">
                  <span className="font-medium">{progressStep}</span>
                  <span className="font-mono font-bold text-emerald-400">{progressPercent}%</span>
                </div>
                <div className="w-full bg-slate-800 h-2.5 rounded-full overflow-hidden">
                  <div
                    className="bg-emerald-500 h-full transition-all duration-300 ease-out rounded-full shadow-sm"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            )}

            {errorMsg && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-xs text-red-400 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>
          <div className="shrink-0 p-5 pt-3 border-t border-slate-800">
            <button
              type="button"
              onClick={handleStartDownload}
              disabled={isDownloading || (!downloadAll && selectedLotIds.length === 0)}
              className="w-full py-3 px-4 rounded-2xl font-bold text-sm text-slate-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed transition-all shadow-lg shadow-emerald-500/20 flex items-center justify-center gap-2 cursor-pointer"
            >
              <DownloadCloud className="w-4 h-4" />
              {isDownloading ? 'Validando e Baixando...' : 'Baixar Dados para o Curral'}
            </button>
          </div>
          </>
        ) : (
          <>
          <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 custom-scrollbar animate-in zoom-in-95 duration-200">
            <div className="text-center space-y-2">
              <div
                className={`w-14 h-14 rounded-full mx-auto flex items-center justify-center border shadow-lg ${
                  downloadResult.ready
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
                    : 'bg-amber-500/20 border-amber-500/40 text-amber-400'
                }`}
              >
                {downloadResult.ready ? <CheckCircle2 className="w-8 h-8" /> : <AlertTriangle className="w-8 h-8" />}
              </div>

              <h4 className="text-lg font-black text-white">
                {downloadResult.ready ? 'Pronto para o Curral!' : 'Preparo Parcial'}
              </h4>
              <p className="text-xs text-slate-400 max-w-sm mx-auto">
                {downloadResult.ready
                  ? `Checklist 100% validado na versão ${downloadResult.appVersion}.`
                  : 'Nem todos os itens obrigatórios foram confirmados. Confira abaixo antes de sair para o curral:'}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2 p-3 rounded-2xl bg-slate-950 border border-slate-800 text-xs text-center">
              <div className="p-2 rounded-xl bg-slate-900/50">
                <p className="text-lg font-mono font-black text-emerald-400">{downloadResult.animalsCount}</p>
                <p className="text-[10px] text-slate-400 font-medium">Matrizes</p>
              </div>
              <div className="p-2 rounded-xl bg-slate-900/50">
                <p className="text-lg font-mono font-black text-sky-400">{downloadResult.lotsCount}</p>
                <p className="text-[10px] text-slate-400 font-medium">Lotes</p>
              </div>
              <div className="p-2 rounded-xl bg-slate-950/80 border border-slate-800/80">
                <p className={`text-lg font-mono font-black ${downloadResult.batchesCount > 0 ? 'text-amber-400' : 'text-rose-400'}`}>
                  {downloadResult.batchesCount}
                </p>
                <p className="text-[10px] text-slate-400 font-medium">Partidas Sêmen</p>
                <p className="text-[9px] text-slate-500 font-mono">{downloadResult.totalFreeDoses} doses</p>
              </div>
            </div>

            <div className="p-3 rounded-2xl bg-slate-950 border border-slate-800 text-[11px] space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-400">Fazenda:</span>
                <span className={downloadResult.farmLoaded ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                  {downloadResult.farmLoaded ? 'OK' : 'Faltando'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Estação reprodutiva:</span>
                <span className={downloadResult.seasonLoaded ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                  {downloadResult.seasonLoaded ? 'OK' : 'Faltando'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Telas prontas sem internet:</span>
                <span className={downloadResult.routesCached ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                  {downloadResult.routesCached
                    ? `OK (${downloadResult.cachedRoutesCount}/${downloadResult.requiredRoutesCount})`
                    : `Parcial (${downloadResult.cachedRoutesCount}/${downloadResult.requiredRoutesCount})`}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Lotes salvos no aparelho:</span>
                <span className={downloadResult.lotsCount > 0 ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                  {downloadResult.lotsCount} lote(s)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Matrizes salvas no aparelho:</span>
                <span className={downloadResult.animalsCount > 0 ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                  {downloadResult.animalsCount} matriz(es)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Partidas/Saldos de sêmen:</span>
                <span className={downloadResult.batchesCount > 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                  {downloadResult.batchesCount} partida(s) ({downloadResult.totalFreeDoses} doses)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Reservas ativas:</span>
                <span className={downloadResult.reservationsLoaded ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                  {downloadResult.reservationsLoaded
                    ? `${downloadResult.reservationsCount} reserva(s)`
                    : 'Erro ao consultar'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Versão do sistema:</span>
                <span className="font-mono text-slate-200">{downloadResult.appVersion}</span>
              </div>
            </div>

            {downloadResult.missingItems.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] space-y-1">
                <p className="font-bold">Itens pendentes:</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {downloadResult.missingItems.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </div>
            )}

            {downloadResult.errors.length > 0 && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-[11px] space-y-1">
                <p className="font-bold">Erros de consulta no download:</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {downloadResult.errors.map((e, idx) => (
                    <li key={`${idx}-${e}`}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <div className="shrink-0 p-4 sm:p-5 pt-3 border-t border-slate-800">
            <button
              type="button"
              onClick={() => {
                setDownloadResult(null);
                onClose();
              }}
              className={`w-full py-3 px-4 rounded-2xl font-bold text-sm text-slate-950 transition-all shadow-lg cursor-pointer ${
                downloadResult.ready ? 'bg-emerald-400 hover:bg-emerald-300' : 'bg-amber-400 hover:bg-amber-300'
              }`}
            >
              {downloadResult.ready ? 'Pronto para o Campo!' : 'Entendi (Preparo Parcial)'}
            </button>
          </div>
          </>
        )}
      </div>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(modalContent, document.body);
}
