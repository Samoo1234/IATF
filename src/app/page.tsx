'use client';

import { useEffect, useState, useMemo } from 'react';
import {
  getOrgMetrics,
  getReproductiveMetrics,
  getLots,
  getSemenBatches,
  type OrgMetrics,
  type ReproductiveMetricsReport,
  type LotStat,
  type SemenBatch,
} from '@/lib/db';
import { getGeneticInventoryBalancesByFarm } from '@/lib/services/geneticInventoryService';
import { useActiveFarm } from '@/context/FarmContext';
import { useActiveSeason } from '@/context/SeasonContext';
import { formatPregnancyRate } from '@/lib/dateUtils';
import {
  TrendingUp,
  CheckCircle2,
  AlertTriangle,
  Calendar,
  Layers,
  Dna,
  BarChart3,
  ArrowUpRight,
  RefreshCw,
  Building2,
  Package,
  ArrowRight,
  Sparkles,
  MapPin,
  User,
} from 'lucide-react';
import Link from 'next/link';

export default function DashboardPage() {
  const { farms, activeFarmId, activeFarm, setActiveFarmId } = useActiveFarm();
  const { activeSeason } = useActiveSeason();
  const [viewScope, setViewScope] = useState<'farm' | 'consolidated'>('farm');
  const [metrics, setMetrics] = useState<OrgMetrics | null>(null);
  const [reproMetrics, setReproMetrics] = useState<ReproductiveMetricsReport | null>(null);
  const [reproMetricsError, setReproMetricsError] = useState<string | null>(null);
  const [lots, setLots] = useState<LotStat[]>([]);
  const [semenBatches, setSemenBatches] = useState<SemenBatch[]>([]);
  const [farmBalances, setFarmBalances] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    async function load() {
      setLoading(true);
      const [m, l, s, balancesMap] = await Promise.all([
        getOrgMetrics(true),
        getLots(true),
        getSemenBatches(true),
        getGeneticInventoryBalancesByFarm(true),
      ]);
      if (!mounted) return;
      setMetrics(m);
      setLots(l);
      setSemenBatches(s);
      setFarmBalances(balancesMap);
      setLoading(false);
    }
    load();

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    async function loadScopedMetrics() {
      const targetFarmId = viewScope === 'farm' ? (activeFarmId || undefined) : undefined;
      const targetSeasonId = activeSeason?.id || undefined;
      const res = await getReproductiveMetrics({
        farmId: targetFarmId,
        seasonId: targetSeasonId,
      });
      if (!mounted) return;
      setReproMetrics(res.data);
      setReproMetricsError(res.error);
    }
    void loadScopedMetrics();
    return () => {
      mounted = false;
    };
  }, [viewScope, activeFarmId, activeSeason?.id]);

  const handleSelectFarm = (farmId: string) => {
    setActiveFarmId(farmId);
    setViewScope('farm');
  };

  const selectedFarm = activeFarm;

  // Filtra lotes ESTRITAMENTE pela estação reprodutiva ativa quando selecionada (nunca inclui sem estação escondido)
  const seasonLots = useMemo(() => {
    if (!activeSeason?.id) return lots;
    return lots.filter((l) => l.season_id === activeSeason.id);
  }, [lots, activeSeason]);

  const unassignedSeasonLotsCount = useMemo(() => {
    if (!activeSeason?.id) return 0;
    return lots.filter((l) => !l.season_id).length;
  }, [lots, activeSeason]);

  // Compute stats for each farm using accurate farm_id and trimmed name
  const farmStats = useMemo(() => {
    return farms.map((farm) => {
      const farmLotsList = seasonLots.filter(
        (l) =>
          l.farm_id === farm.id ||
          (l.farm_name && l.farm_name.trim().toLowerCase() === farm.name.trim().toLowerCase())
      );

      const totalLots = farmLotsList.length;
      const totalParticipations = farmLotsList.reduce((acc, l) => acc + (l.worked_qty || 0), 0);
      const totalInseminated = farmLotsList.reduce((acc, l) => acc + (l.inseminated_qty || 0), 0);
      const totalDiagnosed = farmLotsList.reduce(
        (acc, l) => acc + (l.diagnosed_qty ?? (l.pregnancies + l.empty_count)),
        0
      );
      const totalPregnancies = farmLotsList.reduce((acc, l) => acc + (l.pregnancies || 0), 0);
      const totalEmpty = farmLotsList.reduce((acc, l) => acc + (l.empty_count || 0), 0);
      const totalPendingDg = farmLotsList.reduce((acc, l) => acc + (l.pending_dg || 0), 0);
      const totalP4Losses = farmLotsList.reduce((acc, l) => acc + (l.p4_losses_qty || 0), 0);

      // Taxa real de prenhez: prenhas ÷ diagnosticadas × 100 (null quando diagnosticadas = 0)
      const rate = totalDiagnosed > 0 ? (totalPregnancies / totalDiagnosed) * 100 : null;

      // Saldo de sêmen específico desta fazenda (no botijão da propriedade)
      const farmSemenBalance = farmBalances[farm.id] ?? 0;
      const dosesUsed = totalInseminated;

      return {
        farm,
        totalLots,
        totalWorked: totalParticipations,
        totalInseminated,
        totalDiagnosed,
        totalPregnancies,
        totalEmpty,
        totalPendingDg,
        totalP4Losses,
        rate,
        dosesUsed,
        semenBalance: farmSemenBalance,
        lots: farmLotsList,
      };
    });
  }, [farms, seasonLots, farmBalances]);

  // Total semen balance available across batches / inventory
  const totalSemenAvailable = useMemo(() => {
    const balanceVals = Object.values(farmBalances);
    if (balanceVals.length > 0) {
      return balanceVals.reduce((acc, b) => acc + b, 0);
    }
    return semenBatches.reduce(
      (acc, b) => acc + Math.max(0, b.initial_quantity - b.used_quantity - b.lost_quantity),
      0
    );
  }, [farmBalances, semenBatches]);

  // Filter lots based on selected viewScope
  const displayedLots = useMemo(() => {
    if (viewScope === 'consolidated') return seasonLots;
    return seasonLots.filter(
      (l) =>
        l.farm_id === activeFarmId ||
        (selectedFarm && l.farm_name?.trim().toLowerCase() === selectedFarm.name.trim().toLowerCase())
    );
  }, [seasonLots, activeFarmId, selectedFarm, viewScope]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex items-center gap-3 text-slate-400">
          <RefreshCw className="w-6 h-6 animate-spin text-emerald-400" />
          <span className="text-lg font-medium">Carregando dados do sistema...</span>
        </div>
      </div>
    );
  }

  // Fonte única compartilhada: fn_get_reproductive_metrics (idêntica à tela de relatórios)
  const activeFarmStat = farmStats.find((fs) => fs.farm.id === activeFarmId);
  const isFarmView = viewScope === 'farm' && activeFarmStat;

  const totalPregnancies = reproMetrics
    ? reproMetrics.summary.pregnant_qty
    : (isFarmView
        ? activeFarmStat.totalPregnancies
        : (activeSeason?.id
            ? seasonLots.reduce((acc, l) => acc + (l.pregnancies || 0), 0)
            : (metrics?.total_pregnancies ?? 0)));

  const totalDiagnoses = reproMetrics
    ? reproMetrics.summary.diagnosed_qty
    : (isFarmView
        ? activeFarmStat.totalDiagnosed
        : (activeSeason?.id
            ? seasonLots.reduce((acc, l) => acc + (l.diagnosed_qty ?? (l.pregnancies + l.empty_count)), 0)
            : (metrics?.total_diagnoses ?? 0)));

  const totalParticipations = reproMetrics
    ? reproMetrics.summary.lot_participations
    : (isFarmView
        ? activeFarmStat.totalWorked
        : (activeSeason?.id
            ? seasonLots.reduce((acc, l) => acc + (l.worked_qty || 0), 0)
            : (metrics?.total_participations ?? metrics?.total_animals ?? 0)));

  const totalUniqueAnimals = reproMetrics
    ? reproMetrics.summary.unique_animals
    : (metrics?.total_animals ?? 0);

  const activeLotsCount = reproMetrics ? reproMetrics.by_lot.length : displayedLots.length;

  const totalInseminations = reproMetrics
    ? reproMetrics.summary.inseminated_qty
    : (isFarmView
        ? activeFarmStat.totalInseminated
        : (activeSeason?.id
            ? seasonLots.reduce((acc, l) => acc + (l.inseminated_qty || 0), 0)
            : (metrics?.total_inseminations ?? 0)));

  const totalPendingDg = reproMetrics
    ? reproMetrics.summary.pending_dg
    : (isFarmView
        ? activeFarmStat.totalPendingDg
        : displayedLots.reduce((acc, l) => acc + (l.pending_dg || 0), 0));

  const deviceLosses = reproMetrics
    ? reproMetrics.summary.p4_losses_qty
    : (isFarmView
        ? activeFarmStat.totalP4Losses
        : (activeSeason?.id
            ? seasonLots.reduce((acc, l) => acc + (l.p4_losses_qty || 0), 0)
            : (metrics?.total_device_losses ?? 0)));

  const effectiveUnassignedSeasonLots = reproMetrics
    ? reproMetrics.scope.unassigned_season_lots_count
    : unassignedSeasonLotsCount;

  const overallRateLabel = formatPregnancyRate(totalPregnancies, totalDiagnoses);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-linear-to-r from-slate-900 via-slate-800 to-emerald-950/60 p-6 rounded-2xl border border-slate-800 shadow-xl">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
            <span>Estação Reprodutiva <span className="text-emerald-400 font-semibold">{activeSeason?.name || 'Ativa'}</span></span>
            <span>•</span>
            <span className="font-semibold text-slate-200">
              {viewScope === 'farm' ? (selectedFarm?.name || 'Fazenda Ativa') : 'Visão Geral Consolidada'}
            </span>
            <span>•</span>
            <span className="inline-flex items-center gap-1 text-xs text-amber-300 font-semibold bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full">
              <Package className="w-3 h-3 text-amber-400" />
              {totalSemenAvailable.toLocaleString('pt-BR')} {totalSemenAvailable === 1 ? 'dose' : 'doses'} em estoque
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-emerald-500 font-semibold bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full ml-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block animate-pulse" />
              Conectado
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Toggle de Escopo: Fazenda Selecionada vs Consolidado Geral */}
          <div className="flex items-center bg-slate-950/90 p-1 rounded-xl border border-slate-800 text-xs">
            <button
              onClick={() => setViewScope('farm')}
              className={`px-3 py-1.5 rounded-lg font-semibold transition-all cursor-pointer ${
                viewScope === 'farm'
                  ? 'bg-emerald-600 text-slate-950 font-bold shadow-md glow-emerald'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {selectedFarm?.name || 'Fazenda Ativa'}
            </button>
            <button
              onClick={() => setViewScope('consolidated')}
              className={`px-3 py-1.5 rounded-lg font-semibold transition-all cursor-pointer ${
                viewScope === 'consolidated'
                  ? 'bg-emerald-600 text-slate-950 font-bold shadow-md glow-emerald'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Consolidado Geral
            </button>
          </div>

          <Link
            href="/agenda"
            className="flex items-center gap-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium px-4 py-2.5 rounded-xl border border-slate-700 transition-all text-sm cursor-pointer"
          >
            <Calendar className="w-4 h-4" />
            Agenda
          </Link>
          <Link
            href="/lots"
            className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold px-4 py-2.5 rounded-xl transition-all shadow-lg glow-emerald text-sm cursor-pointer"
          >
            <Layers className="w-4 h-4" />
            Lotes
          </Link>
        </div>
      </div>

      {/* Erro visível da fonte única de métricas */}
      {reproMetricsError && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>Não foi possível carregar os indicadores reprodutivos: {reproMetricsError}</span>
        </div>
      )}

      {/* KPI Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* KPI 1: Taxa de Prenhez */}
        <div className="glass-card p-5 rounded-2xl border border-emerald-500/30 bg-slate-900/60 relative overflow-hidden group hover:border-emerald-500/50 transition-all">
          <div className="absolute top-0 right-0 w-24 h-24 bg-emerald-500/10 rounded-full blur-2xl group-hover:bg-emerald-500/20 transition-all"></div>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
              {selectedFarm && viewScope === 'farm' ? `Taxa Prenhez (${selectedFarm.name})` : 'Taxa de Prenhez Geral'}
            </span>
            <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400">
              <TrendingUp className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-3xl font-extrabold text-white tracking-tight">
              {overallRateLabel}
            </div>
            <p className="text-xs font-medium text-emerald-400 mt-1 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {totalDiagnoses > 0
                  ? `${totalPregnancies} ${totalPregnancies === 1 ? 'prenha' : 'prenhas'} / ${totalDiagnoses} ${totalDiagnoses === 1 ? 'diagnosticada' : 'diagnosticadas'}`
                  : totalInseminations > 0
                    ? `${totalInseminations} ${totalInseminations === 1 ? 'inseminada' : 'inseminadas'} (aguardando DG)`
                    : `${totalParticipations} ${totalParticipations === 1 ? 'participação' : 'participações'} em sincronização`}
              </span>
            </p>
          </div>
        </div>

        {/* KPI 2: Matrizes Únicas vs Participações */}
        <div className="glass-card p-5 rounded-2xl border border-slate-800 bg-slate-900/60">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Matrizes Únicas</span>
            <div className="p-2 rounded-xl bg-blue-500/20 text-blue-400">
              <Dna className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-3xl font-extrabold text-white tracking-tight">
              {reproMetrics || metrics ? totalUniqueAnimals : '—'}
            </div>
            <p className="text-xs text-slate-400 mt-1">
              <strong className="text-slate-200">{totalParticipations}</strong> {totalParticipations === 1 ? 'participação' : 'participações'} em{' '}
              <strong className="text-slate-200">{activeLotsCount}</strong> {activeLotsCount === 1 ? 'lote' : 'lotes'}
              {effectiveUnassignedSeasonLots > 0 ? ` • ${effectiveUnassignedSeasonLots} ${effectiveUnassignedSeasonLots === 1 ? 'lote sem estação fora' : 'lotes sem estação fora'} do recorte` : ''}
            </p>
          </div>
        </div>

        {/* KPI 3: Inseminações Realizadas */}
        <div className="glass-card p-5 rounded-2xl border border-slate-800 bg-slate-900/60">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Inseminações Realizadas</span>
            <div className="p-2 rounded-xl bg-purple-500/20 text-purple-400">
              <BarChart3 className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-3xl font-extrabold text-white tracking-tight">
              {totalInseminations}
            </div>
            <p className="text-xs text-purple-300 mt-1 font-medium">
              {totalDiagnoses > 0 || totalPendingDg > 0
                ? `${totalDiagnoses} diagnosticadas • ${totalPendingDg} aguardando DG`
                : totalParticipations > 0
                  ? 'Nenhuma IA executada ainda'
                  : 'Nenhum lote ativo'}
            </p>
          </div>
        </div>

        {/* KPI 4: Perdas de Implantes */}
        <div className="glass-card p-5 rounded-2xl border border-amber-500/20 bg-slate-900/60">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Perdas de Implantes P4</span>
            <div className="p-2 rounded-xl bg-amber-500/20 text-amber-400">
              <AlertTriangle className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-3xl font-extrabold text-white tracking-tight">
              {deviceLosses} <span className="text-sm font-normal text-slate-400">dispositivos</span>
            </div>
            <p className="text-xs text-amber-400 mt-1">
              {totalParticipations > 0 ? `${((deviceLosses / totalParticipations) * 100).toFixed(2).replace('.', ',')}% taxa de perda` : 'Sem participações no período'}
            </p>
          </div>
        </div>
      </div>

      {/* Main Grid: Taxa de Prenhez por Fazenda & Estoque de Sêmen por Fazenda */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* BLOCO 1: Taxa de Prenhez por Fazenda */}
        <div className="lg:col-span-2 glass-card p-6 rounded-2xl border border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <Building2 className="w-5 h-5 text-emerald-400" />
                Taxa de Prenhez por Fazenda
              </h2>
              <p className="text-xs text-slate-400">Desempenho reprodutivo consolidado de cada propriedade</p>
            </div>
            {viewScope === 'farm' ? (
              <button
                onClick={() => setViewScope('consolidated')}
                className="text-xs font-semibold text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
              >
                Ver Consolidado <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                onClick={() => setViewScope('farm')}
                className="text-xs font-semibold text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
              >
                Focar na Fazenda Ativa <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {farmStats.length === 0 ? (
            <p className="text-sm text-slate-400 text-center py-8">Nenhuma fazenda cadastrada ainda.</p>
          ) : (
            <div className="space-y-3 pt-2">
              {farmStats.map(({ farm, totalLots, totalWorked, totalInseminated, totalDiagnosed, totalPregnancies, rate }) => {
                const isSelected = activeFarmId === farm.id;
                return (
                  <div
                    key={farm.id}
                    onClick={() => handleSelectFarm(farm.id)}
                    className={`p-4 rounded-xl border transition-all cursor-pointer space-y-2.5 ${
                      isSelected
                        ? 'bg-slate-900 border-emerald-500/60 shadow-lg shadow-emerald-500/10 ring-1 ring-emerald-400/30'
                        : 'bg-slate-900/80 border-slate-800 hover:border-slate-700 hover:bg-slate-900'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-extrabold text-base text-white hover:text-emerald-400 transition-colors">
                            {farm.name}
                          </span>
                          {isSelected && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                              Ativa
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                          {(farm.city || farm.state) && (
                            <span className="flex items-center gap-1">
                              <MapPin className="w-3 h-3 text-slate-500" />
                              {[farm.city, farm.state].filter(Boolean).join(' - ')}
                            </span>
                          )}
                          {farm.technical_responsible && (
                            <span className="flex items-center gap-1">
                              <User className="w-3 h-3 text-slate-500" />
                              {farm.technical_responsible}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="text-left sm:text-right">
                        <div className="text-lg font-black text-emerald-400">
                          {formatPregnancyRate(totalPregnancies, totalDiagnosed)}
                        </div>
                        <span className="text-xs text-slate-400">
                          {totalDiagnosed > 0
                            ? `${totalPregnancies} ${totalPregnancies === 1 ? 'prenha' : 'prenhas'} / ${totalDiagnosed} ${totalDiagnosed === 1 ? 'diagnosticada' : 'diagnosticadas'} • ${totalLots} ${totalLots === 1 ? 'lote' : 'lotes'}`
                            : totalInseminated > 0
                              ? `${totalInseminated} ${totalInseminated === 1 ? 'inseminada' : 'inseminadas'} (aguardando DG) • ${totalLots} ${totalLots === 1 ? 'lote' : 'lotes'}`
                              : `${totalWorked} ${totalWorked === 1 ? 'participação' : 'participações'} • ${totalLots} ${totalLots === 1 ? 'lote' : 'lotes'}`}
                        </span>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                      <div
                        className="bg-linear-to-r from-emerald-500 to-teal-400 h-full rounded-full transition-all duration-500"
                        style={{ width: `${rate ?? 0}%` }}
                      />
                    </div>

                    {/* Link / CTA para abrir o Workflow da Fazenda */}
                    <div className="pt-1 flex items-center justify-between text-xs border-t border-slate-800/60">
                      <span className="text-slate-400">
                        {totalLots > 0 ? `${totalLots} lotes registrados` : 'Nenhum lote criado'}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectFarm(farm.id);
                        }}
                        className="font-bold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <span>{isSelected ? 'Acompanhamento Ativo no Painel' : 'Abrir Acompanhamento desta Fazenda'}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* BLOCO 2: Estoque de Sêmen por Fazenda */}
        <div className="glass-card p-6 rounded-2xl border border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <Package className="w-5 h-5 text-amber-400" />
                Estoque de Sêmen por Fazenda
              </h2>
              <p className="text-xs text-slate-400">Consumo e disponibilidade nas propriedades</p>
            </div>
            <Link href="/estoque-semen" className="text-xs text-slate-400 hover:text-white cursor-pointer">
              Gerenciar Estoque
            </Link>
          </div>

          <div className="space-y-3 pt-1">
            {farmStats.map(({ farm, dosesUsed, semenBalance }) => {
              const isSelected = activeFarmId === farm.id;
              return (
                <div
                  key={farm.id}
                  onClick={() => handleSelectFarm(farm.id)}
                  className={`p-3.5 rounded-xl border space-y-2 cursor-pointer transition-all ${
                    isSelected
                      ? 'bg-slate-900 border-amber-500/50 ring-1 ring-amber-400/25'
                      : 'bg-slate-900/80 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-xs text-white truncate max-w-44 flex items-center gap-1.5">
                      <Building2 className="w-3.5 h-3.5 text-slate-400" />
                      {farm.name}
                    </span>
                    <span
                      className={`text-[10px] font-mono border px-2 py-0.5 rounded ${
                        semenBalance > 0
                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                          : 'bg-slate-800/80 text-slate-400 border-slate-700/80'
                      }`}
                    >
                      {semenBalance > 0 ? 'Botijão com Estoque' : 'Sem Botijão / Saldo 0'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-center text-xs pt-1 border-t border-slate-800/80">
                    <div>
                      <span className="text-slate-500 text-[10px] block">DOSES APLICADAS</span>
                      <span className="font-bold text-slate-200">{dosesUsed}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 text-[10px] block">SALDO BOTIJÃO</span>
                      <span className={`font-bold ${semenBalance > 0 ? 'text-emerald-400' : 'text-slate-400'}`}>
                        {semenBalance}
                      </span>
                    </div>
                  </div>

                  <div className="pt-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span>{farm.technical_responsible || 'Responsável Técnico'}</span>
                    <span className="text-emerald-400 font-semibold flex items-center gap-1 hover:underline">
                      Ver Acompanhamento <ArrowRight className="w-3 h-3" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* BLOCO 3: Painel de Workflow da Fazenda Selecionada */}
      {selectedFarm && (
        <div className="glass-card p-6 rounded-2xl border border-emerald-500/40 bg-slate-900/90 shadow-xl space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 text-xs font-bold border border-emerald-500/30 flex items-center gap-1">
                  <Sparkles className="w-3 h-3" />
                  Em Acompanhamento
                </span>
                <h3 className="text-xl font-bold text-white tracking-tight">
                  {selectedFarm.name}
                </h3>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Acompanhamento operacional, lotes de IATF e agenda de campo desta fazenda
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                href="/lots"
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow-md glow-emerald transition-all cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                Lotes desta Fazenda
                <ArrowRight className="w-3 h-3" />
              </Link>
              <Link
                href="/agenda"
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs border border-slate-700 flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                Agenda de Manejos
              </Link>
              <button
                onClick={() => setViewScope('consolidated')}
                className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white text-xs border border-slate-800 transition-colors cursor-pointer"
              >
                Ver Todas
              </button>
            </div>
          </div>

          {/* Lotes vinculados a esta fazenda */}
          <div className="space-y-3">
            <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">
              Lotes em Operação ({displayedLots.length})
            </h4>

            {displayedLots.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                Nenhum lote cadastrado para esta fazenda ainda.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {displayedLots.map((lot) => (
                  <div
                    key={lot.id}
                    className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800/80 hover:border-slate-700 transition-all space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-extrabold text-sm text-white">{lot.code}</span>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                        {formatPregnancyRate(lot.pregnancies, lot.diagnosed_qty ?? (lot.pregnancies + lot.empty_count))}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 space-y-0.5">
                      <p>Protocolo: <strong className="text-slate-300">{lot.protocol_name || 'Padrão'}</strong></p>
                      <p>D0: <strong className="text-slate-300">{lot.start_date}</strong> {lot.ia_planned_date && `• IA: ${lot.ia_planned_date}`}</p>
                    </div>
                    <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-xs">
                      <span className="text-slate-500 text-[11px]">{lot.worked_qty} matrizes</span>
                      <Link
                        href="/lots"
                        className="text-emerald-400 hover:underline flex items-center gap-1 font-semibold text-[11px]"
                      >
                        Abrir Lote <ArrowRight className="w-3 h-3" />
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
