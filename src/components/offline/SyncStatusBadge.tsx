'use client';

import { useState, useEffect, useRef } from 'react';
import {
  Wifi,
  WifiOff,
  RefreshCw,
  DownloadCloud,
  FileDown,
  FileUp,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  Trash2,
  RotateCcw
} from 'lucide-react';
import { syncEngine, APP_VERSION, type SyncState, type QueueSnapshot } from '@/lib/offline/syncEngine';

interface SyncStatusBadgeProps {
  onOpenPrepModal?: () => void;
}

export default function SyncStatusBadge({ onOpenPrepModal }: SyncStatusBadgeProps) {
  const [syncState, setSyncState] = useState<SyncState>({
    isOnline: typeof window !== 'undefined' ? navigator.onLine : true,
    isSyncing: false,
    pendingCount: 0,
    failedCount: 0,
    conflictCount: 0,
    lastSyncAt: null,
    lastError: null,
    appVersion: APP_VERSION,
  });
  const [snapshot, setSnapshot] = useState<QueueSnapshot>({
    pending: [],
    processing: [],
    failed: [],
    conflict: [],
    conflicts: [],
  });
  const [feedback, setFeedback] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadSnapshot = async () => {
    const snap = await syncEngine.getQueueSnapshot();
    setSnapshot(snap);
  };

  useEffect(() => {
    const unsubscribe = syncEngine.subscribe((state) => {
      setSyncState(state);
      void loadSnapshot();
    });

    if (typeof window !== 'undefined' && navigator.onLine) {
      syncEngine.syncDownAllData().catch((err) => {
        console.warn('Initial offline cache preload failed:', err);
      });
    }

    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);

    return () => {
      unsubscribe();
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const totalAttention = syncState.pendingCount + syncState.failedCount + syncState.conflictCount;

  const handleSyncNow = async () => {
    const res = await syncEngine.syncNow();
    setFeedback(`Sync concluído: ${res.synced} ok, ${res.failed} falha(s), ${res.conflicts} conflito(s).`);
    await loadSnapshot();
  };

  const handleRetry = async (id: number) => {
    await syncEngine.retryQueueItem(id);
    setFeedback('Item reenviado para sincronização.');
    await loadSnapshot();
  };

  const handleDiscard = async (id: number, label: string) => {
    if (!window.confirm(`Descartar permanentemente o item pendente "${label}"?`)) return;
    await syncEngine.discardQueueItem(id);
    setFeedback('Item descartado da fila.');
    await loadSnapshot();
  };

  const handleResolveConflict = async (conflictId: number, resolution: 'keep_server' | 'force_client') => {
    await syncEngine.resolveConflict(conflictId, resolution);
    setFeedback(resolution === 'keep_server' ? 'Versão do servidor mantida.' : 'Versão local reenviada para sincronização.');
    await loadSnapshot();
  };

  const handleExportBackup = async () => {
    try {
      const backupJson = await syncEngine.exportBlackboxBackup();
      const blob = new Blob([backupJson], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `iatf-backup-curral-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setFeedback('Backup JSON exportado.');
    } catch (err) {
      console.error('Erro ao exportar backup:', err);
      setFeedback('Erro ao exportar backup JSON.');
    }
  };

  const handleImportBackup = async (file: File) => {
    try {
      const text = await file.text();
      const res = await syncEngine.importBlackboxBackup(text);
      if (!res.success) {
        setFeedback(`Erro ao restaurar backup: ${res.error}`);
      } else {
        setFeedback(`Backup restaurado: ${res.restoredQueue} evento(s) restaurado(s), ${res.skippedDuplicates} duplicado(s) ignorado(s).`);
      }
      await loadSnapshot();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Erro ao ler backup.');
    }
  };

  return (
    <div className="relative" ref={menuRef}>
      <button
        onClick={() => {
          setMenuOpen(!menuOpen);
          void loadSnapshot();
        }}
        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition-all shadow-sm ${
          syncState.failedCount > 0 || syncState.conflictCount > 0
            ? 'bg-rose-500/15 border-rose-500/40 text-rose-300 hover:bg-rose-500/25'
            : !syncState.isOnline
            ? 'bg-amber-500/10 border-amber-500/30 text-amber-400 hover:bg-amber-500/20'
            : syncState.isSyncing
            ? 'bg-sky-500/10 border-sky-500/30 text-sky-400 hover:bg-sky-500/20'
            : syncState.pendingCount > 0
            ? 'bg-amber-500/10 border-amber-500/30 text-amber-400 hover:bg-amber-500/20'
            : 'bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
        }`}
        title={syncState.isOnline ? `Online - v${syncState.appVersion}` : 'Modo Curral (Offline)'}
      >
        {syncState.isSyncing ? (
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-sky-400" />
        ) : !syncState.isOnline ? (
          <WifiOff className="w-3.5 h-3.5 text-amber-400" />
        ) : (
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
          </span>
        )}

        <span className="hidden sm:inline font-mono">
          {!syncState.isOnline ? 'Curral (Offline)' : syncState.isSyncing ? 'Sincronizando...' : 'Online'}
        </span>

        {totalAttention > 0 && (
          <span
            className={`px-1.5 py-0.2 text-[10px] font-black rounded-full text-slate-950 ${
              syncState.failedCount > 0 || syncState.conflictCount > 0 ? 'bg-rose-400' : 'bg-amber-500'
            }`}
          >
            {totalAttention}
          </span>
        )}

        <ChevronDown className="w-3 h-3 text-slate-400 ml-0.5" />
      </button>

      {menuOpen && (
        <div className="absolute right-0 mt-2 w-80 max-h-[80vh] overflow-y-auto bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-3 z-50 animate-in fade-in zoom-in-95 duration-150">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800">
            <div className="flex items-center gap-2">
              {syncState.isOnline ? (
                <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  <Wifi className="w-4 h-4" />
                </div>
              ) : (
                <div className="p-1.5 rounded-lg bg-amber-500/10 text-amber-400 border border-amber-500/20">
                  <WifiOff className="w-4 h-4" />
                </div>
              )}
              <div>
                <p className="text-xs font-bold text-white">Sincronização & Offline</p>
                <p className="text-[10px] text-slate-400 font-mono">
                  {syncState.isOnline ? 'Conexão Estabelecida' : 'Modo Curral Ativo'} • v{syncState.appVersion}
                </p>
              </div>
            </div>

            {syncState.isOnline && syncState.failedCount === 0 && syncState.conflictCount === 0 && (
              <span className="text-[10px] font-mono text-emerald-400 flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" /> OK
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-center text-[10px] mb-2">
            <div className="p-1.5 rounded-lg bg-slate-950 border border-slate-800">
              <p className="font-mono font-bold text-amber-400">{syncState.pendingCount}</p>
              <p className="text-slate-400">Pendentes</p>
            </div>
            <div className="p-1.5 rounded-lg bg-slate-950 border border-slate-800">
              <p className="font-mono font-bold text-rose-400">{syncState.failedCount}</p>
              <p className="text-slate-400">Falhos</p>
            </div>
            <div className="p-1.5 rounded-lg bg-slate-950 border border-slate-800">
              <p className="font-mono font-bold text-purple-400">{syncState.conflictCount}</p>
              <p className="text-slate-400">Conflitos</p>
            </div>
          </div>

          {syncState.lastSyncAt && (
            <p className="text-[10px] text-slate-400 px-1 mb-2">
              Último sync: <span className="font-mono text-slate-300">{syncState.lastSyncAt.toLocaleTimeString('pt-BR')}</span>
            </p>
          )}

          {feedback && (
            <div className="p-2 mb-2 rounded-lg bg-slate-950 border border-slate-700 text-[10px] text-emerald-300">
              {feedback}
            </div>
          )}

          {syncState.lastError && (
            <div className="p-2 mb-2 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-[10px] flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{syncState.lastError}</span>
            </div>
          )}

          {snapshot.failed.length > 0 && (
            <div className="mb-2 space-y-1.5">
              <p className="text-[10px] font-bold text-rose-400 uppercase px-1">Itens falhos (ação necessária)</p>
              {snapshot.failed.map((item) => (
                <div key={item.id} className="p-2 rounded-lg bg-rose-950/30 border border-rose-500/30 text-[10px] space-y-1">
                  <p className="font-mono text-rose-200 truncate">{item.operation_type || item.action} • {item.table}</p>
                  <p className="text-rose-300">{item.last_error || 'Erro desconhecido'}</p>
                  <div className="flex gap-1.5 pt-0.5">
                    {item.id !== undefined && (
                      <>
                        <button
                          onClick={() => handleRetry(item.id!)}
                          className="flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 font-semibold"
                        >
                          <RotateCcw className="w-3 h-3" /> Reenviar
                        </button>
                        <button
                          onClick={() => handleDiscard(item.id!, item.operation_type || item.table)}
                          className="flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 font-semibold"
                        >
                          <Trash2 className="w-3 h-3" /> Descartar
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {snapshot.conflicts.length > 0 && (
            <div className="mb-2 space-y-1.5">
              <p className="text-[10px] font-bold text-purple-400 uppercase px-1">Conflitos entre aparelhos</p>
              {snapshot.conflicts.map((c) => (
                <div key={c.id} className="p-2 rounded-lg bg-purple-950/30 border border-purple-500/30 text-[10px] space-y-1">
                  <p className="font-bold text-purple-200">{c.reason}</p>
                  <p className="text-slate-300">
                    Servidor: <span className="font-mono">{String(c.server_snapshot?.pregnancy_status || c.server_snapshot?.updated_at || '-')}</span>
                  </p>
                  <p className="text-slate-300">
                    Local: <span className="font-mono">{String(c.client_payload?.pregnancy_status || '-')}</span>
                  </p>
                  {c.id !== undefined && (
                    <div className="flex gap-1.5 pt-0.5">
                      <button
                        onClick={() => handleResolveConflict(c.id!, 'keep_server')}
                        className="px-2 py-0.5 rounded bg-slate-700 text-white hover:bg-slate-600 font-semibold"
                      >
                        Manter servidor
                      </button>
                      <button
                        onClick={() => handleResolveConflict(c.id!, 'force_client')}
                        className="px-2 py-0.5 rounded bg-purple-500/30 text-purple-200 hover:bg-purple-500/40 font-semibold"
                      >
                        Reenviar local
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1.5 pt-2 border-t border-slate-800">
            <button
              onClick={() => void handleSyncNow()}
              disabled={syncState.isSyncing || !syncState.isOnline}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-semibold text-white bg-slate-800/80 hover:bg-slate-700/80 disabled:opacity-50 transition-all"
            >
              <span className="flex items-center gap-2">
                <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${syncState.isSyncing ? 'animate-spin' : ''}`} />
                Sincronizar Agora
              </span>
              <span className="text-[10px] text-slate-400 font-mono">{syncState.isSyncing ? 'Enviando...' : 'Enviar fila'}</span>
            </button>

            <button
              onClick={() => syncEngine.setForcedOffline(!syncEngine.getForcedOffline())}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-semibold transition-all border ${
                syncEngine.getForcedOffline()
                  ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                  : 'bg-slate-800/80 border-slate-700/50 text-slate-300 hover:bg-slate-700/80'
              }`}
            >
              <span className="flex items-center gap-2">
                <WifiOff className="w-3.5 h-3.5 text-amber-400" />
                {syncEngine.getForcedOffline() ? 'Modo Curral (Forçado)' : 'Forçar Modo Offline'}
              </span>
              <span className="text-[10px] font-mono font-bold">{syncEngine.getForcedOffline() ? 'ATIVO' : 'OFF'}</span>
            </button>

            {onOpenPrepModal && (
              <button
                onClick={() => {
                  setMenuOpen(false);
                  onOpenPrepModal();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-semibold text-emerald-300 bg-emerald-950/40 hover:bg-emerald-900/50 border border-emerald-500/20 transition-all"
              >
                <span className="flex items-center gap-2">
                  <DownloadCloud className="w-3.5 h-3.5 text-emerald-400" />
                  Preparar para o Curral
                </span>
                <span className="text-[10px] text-emerald-400/80 font-mono">Checklist</span>
              </button>
            )}

            <button
              onClick={() => void handleExportBackup()}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[11px] font-medium text-slate-400 hover:text-slate-200 hover:bg-slate-800/50 transition-all"
            >
              <span className="flex items-center gap-2">
                <FileDown className="w-3.5 h-3.5 text-slate-400" />
                Exportar Backup Local
              </span>
              <span className="text-[9px] text-slate-500 font-mono">JSON</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportBackup(file);
                e.target.value = '';
              }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[11px] font-medium text-slate-400 hover:text-slate-200 hover:bg-slate-800/50 transition-all"
            >
              <span className="flex items-center gap-2">
                <FileUp className="w-3.5 h-3.5 text-slate-400" />
                Restaurar Backup Local
              </span>
              <span className="text-[9px] text-slate-500 font-mono">JSON</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
