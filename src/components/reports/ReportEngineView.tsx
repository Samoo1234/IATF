'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  ChevronDown,
  Download,
  FileSpreadsheet,
  Filter,
  Layers,
  Lock,
  Printer,
  RefreshCw,
  Search,
  Syringe,
  Users,
  X,
} from 'lucide-react';
import { type Farm, type LotStat, type ReproductiveSeason, getCurrentUserRoleAndTenant } from '@/lib/db';
import { formatPregnancyRate, getTodayDateString } from '@/lib/dateUtils';
import {
  type AnimalHistoryResult,
  type ExcelReportSpec,
  type FarmsReportResult,
  type LotsReportResult,
  type MatrixStatusFilter,
  type MatricesReportResult,
  type SemenReportResult,
  exportReportToExcel,
  fetchAnimalHistoryReport,
  fetchFarmsReport,
  fetchLotsReport,
  fetchMatricesReport,
  fetchSemenReport,
} from '@/lib/services/reportEngineService';

type FamilyTab = 'matrizes' | 'lotes' | 'fazendas' | 'semen';
type MatrizesSubTab = 'prenha' | 'vazia' | 'pendente' | 'all';
type LotesSubTab = 'individual' | 'comparativo';
type FazendasSubTab = 'individual' | 'completo';
type SemenSubTab = 'extrato' | 'proprietario' | 'botijao';

interface ReportEngineViewProps {
  farms: Farm[];
  seasons: ReproductiveSeason[];
  lots: LotStat[];
  activeFarmId: string | null;
  activeSeasonId: string | null;
  vetDisplayName: string;
  vetCrmv: string;
}

function formatDatePtBr(val?: string | null): string {
  if (!val) return '—';
  const clean = val.slice(0, 10);
  const parts = clean.split('-');
  if (parts.length !== 3) return val;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatDateTimePtBr(val?: string | null): string {
  if (!val) return '—';
  try {
    const dt = new Date(val);
    if (Number.isNaN(dt.getTime())) return val;
    return dt.toLocaleString('pt-BR', { timeZone: 'America/Cuiaba' });
  } catch {
    return val;
  }
}

function formatMovementTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    INBOUND: 'Entrada',
    OUTBOUND: 'Saída manual',
    USAGE: 'IA (Consumo)',
    LOSS: 'Perda',
    ADJUSTMENT_POSITIVE: 'Ajuste (+)',
    ADJUSTMENT_NEGATIVE: 'Ajuste (−)',
    TRANSFER_OUT: 'Transf. Saída',
    TRANSFER_IN: 'Transf. Entrada',
    REVERSAL: 'Estorno',
    RESERVATION: 'Reserva',
    RESERVATION_RELEASE: 'Liberação reserva',
    TRANSIT_OUT: 'Retirada trânsito',
    TRANSIT_RETURN: 'Retorno trânsito',
  };
  return labels[type] || type;
}

function formatNumOrDash(val: number | null | undefined, decimals = 0): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  if (decimals > 0) return Number(val).toFixed(decimals).replace('.', ',');
  return String(val);
}

export default function ReportEngineView({
  farms,
  seasons,
  lots,
  activeFarmId,
  activeSeasonId,
  vetDisplayName,
  vetCrmv,
}: ReportEngineViewProps) {
  // Identidade e RBAC
  const [userRole, setUserRole] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [orgName, setOrgName] = useState<string | null>(null);

  // Filtros universais
  const [farmId, setFarmId] = useState<string>('all');
  const [seasonId, setSeasonId] = useState<string>('all');
  const [lotId, setLotId] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<MatrixStatusFilter>('all');
  const [ownerFilter, setOwnerFilter] = useState<string>('all');
  const [search, setSearch] = useState<string>('');

  // Navegação de famílias e sub-relatórios
  const [family, setFamily] = useState<FamilyTab>('matrizes');
  const [matrizesSub, setMatrizesSub] = useState<MatrizesSubTab>('all');
  const [lotesSub, setLotesSub] = useState<LotesSubTab>('comparativo');
  const [fazendasSub, setFazendasSub] = useState<FazendasSubTab>('completo');
  const [semenSub, setSemenSub] = useState<SemenSubTab>('extrato');

  // Estados de dados e erro (nunca engolir erro como vazio)
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const [matricesData, setMatricesData] = useState<MatricesReportResult | null>(null);
  const [lotsData, setLotsData] = useState<LotsReportResult | null>(null);
  const [farmsData, setFarmsData] = useState<FarmsReportResult | null>(null);
  const [semenData, setSemenData] = useState<SemenReportResult | null>(null);

  // Modal de Ficha Individual da Matriz
  const [selectedAnimalId, setSelectedAnimalId] = useState<string | null>(null);
  const [animalHistory, setAnimalHistory] = useState<AnimalHistoryResult | null>(null);
  const [animalHistoryLoading, setAnimalHistoryLoading] = useState(false);
  const [animalHistoryError, setAnimalHistoryError] = useState<string | null>(null);

  // Inicializar contexto de usuário e filtros padrão com fazenda/estação ativa
  useEffect(() => {
    let mounted = true;
    getCurrentUserRoleAndTenant().then((info) => {
      if (!mounted) return;
      setUserRole(info.role);
      setUserEmail(info.userEmail);
      setOrgName(info.orgName);
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (activeFarmId && farmId === 'all') {
      setFarmId(activeFarmId);
    }
  }, [activeFarmId, farmId]);

  useEffect(() => {
    if (activeSeasonId && seasonId === 'all') {
      setSeasonId(activeSeasonId);
    }
  }, [activeSeasonId, seasonId]);

  const isViewer = (userRole || '').toLowerCase() === 'viewer';

  const effectiveMatrixStatus: MatrixStatusFilter = useMemo(() => {
    if (family === 'matrizes') return matrizesSub;
    return statusFilter;
  }, [family, matrizesSub, statusFilter]);

  const availableLots = useMemo(() => {
    return lots.filter((l) => (farmId === 'all' ? true : l.farm_id === farmId));
  }, [lots, farmId]);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setExportError(null);

    const commonFilters = {
      farmId,
      seasonId,
      lotId,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      statusFilter: effectiveMatrixStatus,
      ownerFilter,
      search: search || null,
      forExport: false,
    };

    try {
      if (family === 'matrizes') {
        const res = await fetchMatricesReport(commonFilters);
        if (res.error) setErrorMsg(res.error);
        setMatricesData(res.data);
      } else if (family === 'lotes') {
        const res = await fetchLotsReport(commonFilters);
        if (res.error) setErrorMsg(res.error);
        setLotsData(res.data);
      } else if (family === 'fazendas') {
        const res = await fetchFarmsReport(commonFilters);
        if (res.error) setErrorMsg(res.error);
        setFarmsData(res.data);
      } else if (family === 'semen') {
        const res = await fetchSemenReport(commonFilters);
        if (res.error) setErrorMsg(res.error);
        setSemenData(res.data);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro inesperado ao consultar relatório.');
    } finally {
      setLoading(false);
    }
  }, [family, farmId, seasonId, lotId, dateFrom, dateTo, effectiveMatrixStatus, ownerFilter, search]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const openAnimalFicha = useCallback(async (animalId: string) => {
    setSelectedAnimalId(animalId);
    setAnimalHistory(null);
    setAnimalHistoryError(null);
    setAnimalHistoryLoading(true);
    const res = await fetchAnimalHistoryReport(animalId);
    if (res.error) {
      setAnimalHistoryError(res.error);
    } else {
      setAnimalHistory(res.data);
    }
    setAnimalHistoryLoading(false);
  }, []);

  const farmLabel = useMemo(() => {
    if (farmId === 'all') return 'Todas as Fazendas';
    return farms.find((f) => f.id === farmId)?.name || farmId;
  }, [farmId, farms]);

  const lotLabel = useMemo(() => {
    if (lotId === 'all') return 'Todos os Lotes';
    const found = lots.find((l) => l.id === lotId);
    return found ? `${found.code}${found.protocol_name ? ` — ${found.protocol_name}` : ''}` : lotId;
  }, [lotId, lots]);

  const periodLabel = useMemo(() => {
    const seasonName = seasonId === 'all' ? 'Todas as Estações' : seasons.find((s) => s.id === seasonId)?.name || seasonId;
    if (dateFrom && dateTo) return `${seasonName} (${formatDatePtBr(dateFrom)} a ${formatDatePtBr(dateTo)})`;
    if (dateFrom) return `${seasonName} (a partir de ${formatDatePtBr(dateFrom)})`;
    if (dateTo) return `${seasonName} (até ${formatDatePtBr(dateTo)})`;
    return seasonName;
  }, [seasonId, seasons, dateFrom, dateTo]);

  const emittedAtStr = useMemo(() => new Date().toLocaleString('pt-BR', { timeZone: 'America/Cuiaba' }), []);
  const emittedByStr = useMemo(() => {
    if (userEmail) return `${userEmail}${userRole ? ` (${userRole})` : ''}`;
    return vetDisplayName;
  }, [userEmail, userRole, vetDisplayName]);

  const currentReportTitle = useMemo(() => {
    if (family === 'matrizes') {
      const map: Record<MatrizesSubTab, string> = {
        prenha: 'Relatório de Matrizes — Prenhas',
        vazia: 'Relatório de Matrizes — Vazias (Elegíveis para Resync)',
        pendente: 'Relatório de Matrizes — Pendentes / Em Protocolo',
        all: 'Relatório de Matrizes — Completo',
      };
      return map[matrizesSub];
    }
    if (family === 'lotes') {
      return lotesSub === 'individual' ? 'Relatório por Lote — Individual' : 'Relatório por Lote — Comparativo';
    }
    if (family === 'fazendas') {
      return fazendasSub === 'individual' ? 'Relatório por Fazenda — Individual' : 'Relatório por Fazenda — Completo Lado a Lado';
    }
    const semenMap: Record<SemenSubTab, string> = {
      extrato: 'Relatório de Sêmen — Extrato por Partida / Touro',
      proprietario: 'Relatório de Sêmen — Por Proprietário',
      botijao: 'Relatório de Sêmen — Completo por Botijão',
    };
    return semenMap[semenSub];
  }, [family, matrizesSub, lotesSub, fazendasSub, semenSub]);

  const handleExportExcel = async () => {
    setExportError(null);
    if (isViewer) {
      setExportError('Perfil somente leitura não possui permissão para exportar relatórios.');
      return;
    }

    setExporting(true);
    try {
      const dateStr = getTodayDateString();
      const baseFilters = {
        farmId,
        seasonId,
        lotId,
        dateFrom: dateFrom || null,
        dateTo: dateTo || null,
        statusFilter: effectiveMatrixStatus,
        ownerFilter,
        search: search || null,
        forExport: true,
      };
      const meta = {
        organization: orgName || undefined,
        farmLabel,
        periodLabel,
        lotLabel,
        emittedAt: new Date().toLocaleString('pt-BR', { timeZone: 'America/Cuiaba' }),
        emittedBy: emittedByStr,
      };

      let spec: ExcelReportSpec | null = null;

      if (family === 'matrizes') {
        const res = await fetchMatricesReport(baseFilters);
        if (res.error || !res.data) throw new Error(res.error || 'Falha ao autorizar exportação.');
        const s = res.data.summary;
        spec = {
          title: currentReportTitle,
          sheetName: `Matrizes_${matrizesSub}`,
          fileName: `IATF_Matrizes_${matrizesSub}_${dateStr}.xlsx`,
          metadata: meta,
          columns: [
            { key: 'tag_number', header: 'Brinco', width: 14 },
            { key: 'farm_name', header: 'Fazenda', width: 22 },
            { key: 'lot_code', header: 'Lote', width: 16 },
            { key: 'current_stage', header: 'Etapa', width: 15, align: 'center' },
            { key: 'pregnancy_status', header: 'Status', width: 12, align: 'center' },
            { key: 'ia_date', header: 'Data IA', width: 12, align: 'center' },
            { key: 'dg_date', header: 'Data DG', width: 12, align: 'center' },
            { key: 'bull_name', header: 'Touro', width: 20 },
            { key: 'expected_parturition_date', header: 'Prev. Parto', width: 13, align: 'center' },
            { key: 'gestation_days', header: 'Dias Gest.', width: 12, align: 'right' },
            { key: 'cycles_attempted', header: 'Ciclos', width: 10, align: 'right' },
            { key: 'ready_for_resync', header: 'Pronta Resync', width: 14, align: 'center' },
          ],
          rows: res.data.rows.map((r) => ({
            tag_number: r.tag_number,
            farm_name: r.farm_name,
            lot_code: r.lot_code,
            current_stage: r.current_stage,
            pregnancy_status: r.pregnancy_status,
            ia_date: formatDatePtBr(r.ia_date),
            dg_date: formatDatePtBr(r.dg_date),
            bull_name: r.bull_name || '—',
            expected_parturition_date: formatDatePtBr(r.expected_parturition_date),
            gestation_days: r.gestation_days !== null ? r.gestation_days : '—',
            cycles_attempted: r.cycles_attempted,
            ready_for_resync: r.ready_for_resync ? 'Sim' : 'Não',
          })),
          footerRow: {
            tag_number: `TOTAL: ${s.unique_animals} únicas`,
            lot_code: `${s.lot_participations} participações`,
            pregnancy_status: formatPregnancyRate(s.prenhas, s.diagnosed_qty),
            bull_name: `P:${s.prenhas} V:${s.vazias} Pend:${s.pendentes}`,
          },
        };
      } else if (family === 'lotes') {
        const res = await fetchLotsReport(baseFilters);
        if (res.error || !res.data) throw new Error(res.error || 'Falha ao autorizar exportação.');
        const s = res.data.summary;
        spec = {
          title: currentReportTitle,
          sheetName: 'Por_Lote',
          fileName: `IATF_Por_Lote_${dateStr}.xlsx`,
          metadata: meta,
          columns: [
            { key: 'lot_code', header: 'Lote', width: 16 },
            { key: 'farm_name', header: 'Fazenda', width: 20 },
            { key: 'protocol_name', header: 'Protocolo', width: 18 },
            { key: 'd0_date', header: 'D0', width: 12, align: 'center' },
            { key: 'd7_date', header: 'D7', width: 12, align: 'center' },
            { key: 'd9_date', header: 'D9', width: 12, align: 'center' },
            { key: 'ia_date', header: 'IA', width: 12, align: 'center' },
            { key: 'dg_date', header: 'DG', width: 12, align: 'center' },
            { key: 'unique_animals', header: 'Únicas', width: 10, align: 'right' },
            { key: 'lot_participations', header: 'Participações', width: 14, align: 'right' },
            { key: 'diagnosed_qty', header: 'Diag.', width: 9, align: 'right' },
            { key: 'prenhas', header: 'Prenhas', width: 9, align: 'right' },
            { key: 'vazias', header: 'Vazias', width: 9, align: 'right' },
            { key: 'pendentes', header: 'Pend.', width: 9, align: 'right' },
            { key: 'rate', header: 'Taxa (P/Diag)', width: 16, align: 'right' },
            { key: 'avg_ecc_ia', header: 'ECC Méd. IA', width: 12, align: 'right' },
            { key: 'bulls_summary', header: 'Touros / Partidas', width: 26 },
          ],
          rows: res.data.rows.map((r) => ({
            lot_code: r.lot_code,
            farm_name: r.farm_name,
            protocol_name: r.protocol_name,
            d0_date: formatDatePtBr(r.d0_date),
            d7_date: formatDatePtBr(r.d7_date),
            d9_date: formatDatePtBr(r.d9_date),
            ia_date: formatDatePtBr(r.ia_date),
            dg_date: formatDatePtBr(r.dg_date),
            unique_animals: r.unique_animals,
            lot_participations: r.lot_participations,
            diagnosed_qty: r.diagnosed_qty,
            prenhas: r.prenhas,
            vazias: r.vazias,
            pendentes: r.pendentes,
            rate: formatPregnancyRate(r.prenhas, r.diagnosed_qty),
            avg_ecc_ia: r.avg_ecc_ia !== null ? formatNumOrDash(r.avg_ecc_ia, 2) : '—',
            bulls_summary: r.bulls_summary || '—',
          })),
          footerRow: {
            lot_code: `TOTAL (${s.lots_count} lotes)`,
            unique_animals: s.unique_animals,
            lot_participations: s.lot_participations,
            diagnosed_qty: s.diagnosed_qty,
            prenhas: s.prenhas,
            vazias: s.vazias,
            pendentes: s.pendentes,
            rate: formatPregnancyRate(s.prenhas, s.diagnosed_qty),
          },
        };
      } else if (family === 'fazendas') {
        const res = await fetchFarmsReport(baseFilters);
        if (res.error || !res.data) throw new Error(res.error || 'Falha ao autorizar exportação.');
        const s = res.data.summary;
        spec = {
          title: currentReportTitle,
          sheetName: 'Por_Fazenda',
          fileName: `IATF_Por_Fazenda_${dateStr}.xlsx`,
          metadata: meta,
          columns: [
            { key: 'farm_name', header: 'Fazenda', width: 24 },
            { key: 'lots_count', header: 'Lotes', width: 10, align: 'right' },
            { key: 'unique_animals', header: 'Únicas', width: 10, align: 'right' },
            { key: 'lot_participations', header: 'Participações', width: 14, align: 'right' },
            { key: 'prenhas', header: 'Prenhas', width: 10, align: 'right' },
            { key: 'vazias', header: 'Vazias', width: 10, align: 'right' },
            { key: 'pendentes', header: 'Pendentes', width: 10, align: 'right' },
            { key: 'rate', header: 'Taxa (P/Diag)', width: 16, align: 'right' },
            { key: 'own_semen_doses', header: 'Sêmen Próprio', width: 14, align: 'right' },
            { key: 'client_custody_doses', header: 'Custódia Cliente', width: 16, align: 'right' },
            { key: 'expected_parturitions_count', header: 'Prev. Partos', width: 13, align: 'right' },
          ],
          rows: res.data.rows.map((r) => ({
            farm_name: r.farm_name,
            lots_count: r.lots_count,
            unique_animals: r.unique_animals,
            lot_participations: r.lot_participations,
            prenhas: r.prenhas,
            vazias: r.vazias,
            pendentes: r.pendentes,
            rate: formatPregnancyRate(r.prenhas, r.diagnosed_qty),
            own_semen_doses: r.own_semen_doses,
            client_custody_doses: r.client_custody_doses,
            expected_parturitions_count: r.expected_parturitions_count,
          })),
          footerRow: {
            farm_name: `TOTAL (${s.farms_count} fazendas)`,
            lots_count: s.lots_count,
            unique_animals: s.unique_animals,
            lot_participations: s.lot_participations,
            prenhas: s.prenhas,
            vazias: s.vazias,
            pendentes: s.pendentes,
            rate: formatPregnancyRate(s.prenhas, s.diagnosed_qty),
            own_semen_doses: s.own_semen_doses,
            client_custody_doses: s.client_custody_doses,
            expected_parturitions_count: s.expected_parturitions_count,
          },
        };
      } else if (family === 'semen') {
        const res = await fetchSemenReport(baseFilters);
        if (res.error || !res.data) throw new Error(res.error || 'Falha ao autorizar exportação.');
        const s = res.data.summary;
        if (semenSub === 'extrato') {
          spec = {
            title: currentReportTitle,
            sheetName: 'Semen_Extrato',
            fileName: `IATF_Semen_Extrato_${dateStr}.xlsx`,
            metadata: meta,
            columns: [
              { key: 'occurred_at', header: 'Data/Hora', width: 20, align: 'center' },
              { key: 'movement_type', header: 'Tipo', width: 16 },
              { key: 'batch_number', header: 'Partida', width: 16 },
              { key: 'bull_name', header: 'Touro', width: 20 },
              { key: 'owner_label', header: 'Proprietário', width: 16 },
              { key: 'position', header: 'Botijão / Caneca', width: 24 },
              { key: 'quantity', header: 'Mov.', width: 10, align: 'right' },
              { key: 'running_balance', header: 'Saldo Acum.', width: 13, align: 'right' },
              { key: 'animal_tag', header: 'Brinco', width: 12 },
              { key: 'reason', header: 'Motivo', width: 26 },
            ],
            rows: res.data.statement_rows.map((r) => ({
              occurred_at: formatDateTimePtBr(r.occurred_at),
              movement_type: formatMovementTypeLabel(r.movement_type),
              batch_number: r.batch_number,
              bull_name: r.bull_name || '—',
              owner_label: r.owner_label,
              position: [r.tank_label, r.canister_label].filter(Boolean).join(' / ') || '—',
              quantity: r.quantity > 0 ? `+${r.quantity}` : r.quantity,
              running_balance: r.running_balance,
              animal_tag: r.animal_tag || '—',
              reason: r.reason || '—',
            })),
            footerRow: {
              occurred_at: `TOTAL (${s.movements_count} mov.)`,
              owner_label: `Próprio: ${s.own_physical} | Custódia: ${s.custody_physical}`,
              running_balance: s.total_physical,
            },
          };
        } else if (semenSub === 'proprietario') {
          spec = {
            title: currentReportTitle,
            sheetName: 'Semen_Proprietario',
            fileName: `IATF_Semen_Proprietario_${dateStr}.xlsx`,
            metadata: meta,
            columns: [
              { key: 'owner_label', header: 'Proprietário / Custódia', width: 26 },
              { key: 'batches_count', header: 'Partidas', width: 11, align: 'right' },
              { key: 'quantity_physical', header: 'Físico', width: 12, align: 'right' },
              { key: 'quantity_reserved', header: 'Reservado', width: 12, align: 'right' },
              { key: 'quantity_in_transit', header: 'Trânsito', width: 12, align: 'right' },
              { key: 'quantity_free', header: 'Disponível', width: 12, align: 'right' },
            ],
            rows: res.data.by_owner.map((r) => ({
              owner_label: r.owner_label,
              batches_count: r.batches_count,
              quantity_physical: r.quantity_physical,
              quantity_reserved: r.quantity_reserved,
              quantity_in_transit: r.quantity_in_transit,
              quantity_free: r.quantity_free,
            })),
            footerRow: {
              owner_label: 'TOTAL GERAL',
              quantity_physical: s.total_physical,
              quantity_reserved: s.total_reserved,
              quantity_in_transit: s.total_in_transit,
              quantity_free: s.total_free,
            },
          };
        } else {
          spec = {
            title: currentReportTitle,
            sheetName: 'Semen_Botijao',
            fileName: `IATF_Semen_Botijao_${dateStr}.xlsx`,
            metadata: meta,
            columns: [
              { key: 'tank_number', header: 'Botijão', width: 16 },
              { key: 'canister_position', header: 'Caneca', width: 10, align: 'center' },
              { key: 'batch_number', header: 'Partida', width: 16 },
              { key: 'bull_name', header: 'Touro', width: 20 },
              { key: 'owner_label', header: 'Proprietário', width: 16 },
              { key: 'quantity_physical', header: 'Físico', width: 10, align: 'right' },
              { key: 'quantity_reserved', header: 'Reservado', width: 11, align: 'right' },
              { key: 'quantity_in_transit', header: 'Trânsito', width: 11, align: 'right' },
              { key: 'quantity_free', header: 'Disponível', width: 11, align: 'right' },
              { key: 'stock_alert', header: 'Alerta', width: 11, align: 'center' },
            ],
            rows: res.data.by_tank.map((r) => ({
              tank_number: r.tank_number,
              canister_position: `Caneca ${String(r.canister_position).padStart(2, '0')}`,
              batch_number: r.batch_number,
              bull_name: r.bull_name || '—',
              owner_label: r.owner_label,
              quantity_physical: r.quantity_physical,
              quantity_reserved: r.quantity_reserved,
              quantity_in_transit: r.quantity_in_transit,
              quantity_free: r.quantity_free,
              stock_alert: r.stock_alert,
            })),
            footerRow: {
              tank_number: `TOTAL (${s.batches_positions_count} pos.)`,
              owner_label: `Próp: ${s.own_physical} | Cust: ${s.custody_physical}`,
              quantity_physical: s.total_physical,
              quantity_reserved: s.total_reserved,
              quantity_in_transit: s.total_in_transit,
              quantity_free: s.total_free,
              stock_alert: `Baixo:${s.low_stock_count} Zero:${s.zero_stock_count}`,
            },
          };
        }
      }

      if (spec) {
        await exportReportToExcel(spec);
      }
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Erro ao exportar Excel.');
    } finally {
      setExporting(false);
    }
  };

  const handlePrintPdf = async () => {
    setExportError(null);
    if (isViewer) {
      setExportError('Perfil somente leitura não possui permissão para exportar PDF.');
      return;
    }
    const baseFilters = {
      farmId,
      seasonId,
      lotId,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      statusFilter: effectiveMatrixStatus,
      ownerFilter,
      search: search || null,
      forExport: true,
    };
    const check =
      family === 'matrizes'
        ? await fetchMatricesReport(baseFilters)
        : family === 'lotes'
        ? await fetchLotsReport(baseFilters)
        : family === 'fazendas'
        ? await fetchFarmsReport(baseFilters)
        : await fetchSemenReport(baseFilters);
    if (check.error) {
      setExportError(check.error);
      return;
    }
    window.print();
  };

  return (
    <div className="space-y-4">
      {/* Barra de Filtros Universais */}
      <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-emerald-400 uppercase tracking-wider">
            <Filter className="w-4 h-4" />
            <span>Filtros dos Relatórios</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadReports()}
              disabled={loading}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
            <div className="relative">
              <button
                type="button"
                onClick={() => setExportMenuOpen((prev) => !prev)}
                disabled={isViewer || exporting || loading}
                title={
                  isViewer
                    ? 'Perfil Somente Leitura não pode exportar relatórios.'
                    : 'Exportar relatório atual em Excel ou PDF'
                }
                aria-expanded={exportMenuOpen}
                aria-haspopup="menu"
                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isViewer ? <Lock className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
                <span>{exporting ? 'Gerando...' : 'Exportar'}</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              {exportMenuOpen && !isViewer && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1.5 w-48 rounded-xl bg-slate-900 border border-slate-700 shadow-2xl p-1.5 z-40 text-xs space-y-1"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportExcel();
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-100 flex items-center gap-2 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                    <span>Excel (.xlsx)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handlePrintPdf();
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-100 flex items-center gap-2 cursor-pointer"
                  >
                    <Printer className="w-4 h-4 text-sky-400" />
                    <span>Imprimir / PDF A4</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {isViewer && (
          <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center gap-2">
            <Lock className="w-4 h-4 shrink-0" />
            <span>Perfil Somente Leitura: visualização liberada na tela, exportação Excel e PDF bloqueada.</span>
          </div>
        )}

        {exportError && (
          <div role="alert" className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{exportError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 text-xs">
          <div>
            <label htmlFor="re-farm" className="block text-[10px] font-semibold text-slate-400 mb-1">
              <Building2 className="w-3 h-3 inline mr-1 text-emerald-400" />
              Fazenda
            </label>
            <select
              id="re-farm"
              value={farmId}
              onChange={(e) => {
                setFarmId(e.target.value);
                setLotId('all');
              }}
              className="w-full bg-slate-900 border border-slate-700 text-white px-2.5 py-2 rounded-lg focus:outline-none focus:border-emerald-500"
            >
              <option value="all">Todas as Fazendas</option>
              {farms.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="re-season" className="block text-[10px] font-semibold text-slate-400 mb-1">
              <Calendar className="w-3 h-3 inline mr-1 text-sky-400" />
              Estação
            </label>
            <select
              id="re-season"
              value={seasonId}
              onChange={(e) => setSeasonId(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 text-white px-2.5 py-2 rounded-lg focus:outline-none focus:border-emerald-500"
            >
              <option value="all">Todas as Estações</option>
              {seasons.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.id === activeSeasonId ? '(Vigente)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="re-date-from" className="block text-[10px] font-semibold text-slate-400 mb-1">
              De
            </label>
            <input
              id="re-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 text-white px-2.5 py-1.5 rounded-lg focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label htmlFor="re-date-to" className="block text-[10px] font-semibold text-slate-400 mb-1">
              Até
            </label>
            <input
              id="re-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 text-white px-2.5 py-1.5 rounded-lg focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label htmlFor="re-lot" className="block text-[10px] font-semibold text-slate-400 mb-1">
              <Layers className="w-3 h-3 inline mr-1 text-indigo-400" />
              Lote
            </label>
            <select
              id="re-lot"
              value={lotId}
              onChange={(e) => setLotId(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 text-white px-2.5 py-2 rounded-lg focus:outline-none focus:border-emerald-500"
            >
              <option value="all">Todos os Lotes</option>
              {availableLots.map((l) => (
                <option key={l.id} value={l.id}>{l.code}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="re-owner" className="block text-[10px] font-semibold text-slate-400 mb-1">
              <Syringe className="w-3 h-3 inline mr-1 text-cyan-400" />
              Proprietário Sêmen
            </label>
            <select
              id="re-owner"
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 text-white px-2.5 py-2 rounded-lg focus:outline-none focus:border-emerald-500"
            >
              <option value="all">Todos</option>
              <option value="own">Próprio</option>
              <option value="client">Somente Custódia</option>
              {(semenData?.owners || []).map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="re-search" className="block text-[10px] font-semibold text-slate-400 mb-1">
              <Search className="w-3 h-3 inline mr-1 text-slate-400" />
              Brinco / Touro / Partida
            </label>
            <input
              id="re-search"
              type="text"
              placeholder="Buscar..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 text-white px-2.5 py-2 rounded-lg focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>
      </div>

      {/* Abas de Família */}
      <div className="flex flex-wrap gap-2 print:hidden">
        {[
          { id: 'matrizes' as const, label: 'Matrizes', icon: Users },
          { id: 'lotes' as const, label: 'Por Lote', icon: Layers },
          { id: 'fazendas' as const, label: 'Por Fazenda', icon: Building2 },
          { id: 'semen' as const, label: 'Sêmen', icon: Syringe },
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setFamily(id)}
            className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-2 cursor-pointer transition-all ${
              family === id
                ? 'bg-emerald-500 text-slate-950 shadow-md'
                : 'bg-slate-900 border border-slate-800 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Icon className="w-4 h-4" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Sub-abas por família */}
      <div className="flex flex-wrap gap-2 print:hidden">
        {family === 'matrizes' &&
          [
            { id: 'prenha' as const, label: 'Prenhas' },
            { id: 'vazia' as const, label: 'Vazias' },
            { id: 'pendente' as const, label: 'Pendentes / Protocolo' },
            { id: 'all' as const, label: 'Completo' },
          ].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                setMatrizesSub(s.id);
                setStatusFilter(s.id);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border ${
                matrizesSub === s.id
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              {s.label}
            </button>
          ))}

        {family === 'lotes' &&
          [
            { id: 'individual' as const, label: 'Individual' },
            { id: 'comparativo' as const, label: 'Comparativo' },
          ].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setLotesSub(s.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border ${
                lotesSub === s.id
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              {s.label}
            </button>
          ))}

        {family === 'fazendas' &&
          [
            { id: 'individual' as const, label: 'Individual' },
            { id: 'completo' as const, label: 'Completo Lado a Lado' },
          ].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setFazendasSub(s.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border ${
                fazendasSub === s.id
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              {s.label}
            </button>
          ))}

        {family === 'semen' &&
          [
            { id: 'extrato' as const, label: 'Extrato por Partida / Touro' },
            { id: 'proprietario' as const, label: 'Por Proprietário' },
            { id: 'botijao' as const, label: 'Completo por Botijão' },
          ].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSemenSub(s.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border ${
                semenSub === s.id
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              {s.label}
            </button>
          ))}
      </div>

      {/* Área de Conteúdo + Impressão A4 Isolada */}
      <div id="printable-report-engine" className="rounded-2xl border border-slate-800 bg-slate-950/60 overflow-hidden">
        {/* Cabeçalho Oficial (visível na impressão A4 e discreto na tela) */}
        <div className="p-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-white">
              {currentReportTitle}
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Fazenda: <strong>{farmLabel}</strong> • Lote: <strong>{lotLabel}</strong> • Período: <strong>{periodLabel}</strong>
            </p>
            <p className="text-[10px] text-slate-500 mt-0.5">
              Emissão: {emittedAtStr} • Emitido por: <strong>{emittedByStr}</strong>
            </p>
          </div>
          <div className="text-left sm:text-right text-[11px] font-mono">
            <div className="font-bold text-slate-200">{vetDisplayName}</div>
            <div className="text-emerald-400">{vetCrmv}</div>
          </div>
        </div>

        {errorMsg && (
          <div role="alert" className="m-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Erro ao carregar relatório no servidor: {errorMsg}</span>
          </div>
        )}

        {loading && (
          <div className="py-16 flex items-center justify-center gap-3 text-slate-400 text-xs">
            <RefreshCw className="w-5 h-5 animate-spin text-emerald-400" />
            <span>Carregando relatório...</span>
          </div>
        )}

        {!loading && !errorMsg && family === 'matrizes' && matricesData && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-200">
              <thead className="bg-slate-900 text-slate-400 uppercase text-[10px] border-b border-slate-800">
                <tr>
                  <th className="p-2.5">Brinco</th>
                  <th className="p-2.5">Fazenda</th>
                  <th className="p-2.5">Lote</th>
                  <th className="p-2.5 text-center">Etapa</th>
                  <th className="p-2.5 text-center">Status</th>
                  <th className="p-2.5 text-center">IA</th>
                  <th className="p-2.5 text-center">DG</th>
                  <th className="p-2.5">Touro</th>
                  <th className="p-2.5 text-center">Prev. Parto</th>
                  <th className="p-2.5 text-right">Dias Gest.</th>
                  <th className="p-2.5 text-right">Ciclos</th>
                  <th className="p-2.5 text-center">Resync?</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                {matricesData.rows.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="p-8 text-center text-slate-400 font-sans">
                      Nenhuma matriz encontrada para os filtros selecionados.
                    </td>
                  </tr>
                ) : (
                  matricesData.rows.map((r) => (
                    <tr
                      key={r.lot_animal_id}
                      onClick={() => void openAnimalFicha(r.animal_id)}
                      className="hover:bg-slate-800/50 cursor-pointer transition-colors"
                      title="Clique para abrir a ficha individual da matriz"
                    >
                      <td className="p-2.5 font-bold text-emerald-400 underline decoration-dotted">{r.tag_number}</td>
                      <td className="p-2.5 font-sans">{r.farm_name}</td>
                      <td className="p-2.5">{r.lot_code}</td>
                      <td className="p-2.5 text-center">{r.current_stage}</td>
                      <td className="p-2.5 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            r.pregnancy_status === 'prenha'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : r.pregnancy_status === 'vazia'
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-amber-500/20 text-amber-300'
                          }`}
                        >
                          {r.pregnancy_status}
                        </span>
                      </td>
                      <td className="p-2.5 text-center">{formatDatePtBr(r.ia_date)}</td>
                      <td className="p-2.5 text-center">{formatDatePtBr(r.dg_date)}</td>
                      <td className="p-2.5 font-sans">{r.bull_name || '—'}</td>
                      <td className="p-2.5 text-center">{formatDatePtBr(r.expected_parturition_date)}</td>
                      <td className="p-2.5 text-right">{r.gestation_days !== null ? `${r.gestation_days} d` : '—'}</td>
                      <td className="p-2.5 text-right">{r.cycles_attempted}</td>
                      <td className="p-2.5 text-center">{r.ready_for_resync ? 'Sim' : 'Não'}</td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot className="bg-slate-900 border-t-2 border-slate-700 font-bold font-mono text-xs">
                <tr>
                  <td colSpan={4} className="p-3 text-white">
                    {matricesData.summary.unique_animals} únicas / {matricesData.summary.lot_participations} participações
                  </td>
                  <td colSpan={4} className="p-3 text-emerald-400">
                    Taxa: {formatPregnancyRate(matricesData.summary.prenhas, matricesData.summary.diagnosed_qty)}
                  </td>
                  <td colSpan={4} className="p-3 text-right text-slate-300">
                    P: {matricesData.summary.prenhas} • V: {matricesData.summary.vazias} • Pend: {matricesData.summary.pendentes}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {!loading && !errorMsg && family === 'lotes' && lotsData && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-200">
              <thead className="bg-slate-900 text-slate-400 uppercase text-[10px] border-b border-slate-800">
                <tr>
                  <th className="p-2.5">Lote</th>
                  <th className="p-2.5">Fazenda / Protocolo</th>
                  <th className="p-2.5 text-center">D0 / D7 / D9</th>
                  <th className="p-2.5 text-center">IA / DG</th>
                  <th className="p-2.5 text-right">Únicas</th>
                  <th className="p-2.5 text-right">Partic.</th>
                  <th className="p-2.5 text-right">P / V / Pend</th>
                  <th className="p-2.5 text-right">Taxa (P/Diag)</th>
                  <th className="p-2.5 text-right">ECC IA</th>
                  <th className="p-2.5 text-right">P4</th>
                  {lotesSub === 'individual' && <th className="p-2.5">Touros / Partidas</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                {lotsData.rows.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="p-8 text-center text-slate-400 font-sans">
                      Nenhum lote encontrado para os filtros selecionados.
                    </td>
                  </tr>
                ) : (
                  lotsData.rows.map((r) => (
                    <tr key={r.lot_id} className="hover:bg-slate-800/40">
                      <td className="p-2.5 font-bold text-white">
                        {r.lot_code}
                        {r.lot_name && <div className="text-[10px] font-sans text-slate-400 font-normal">{r.lot_name}</div>}
                      </td>
                      <td className="p-2.5 font-sans">
                        <div>{r.farm_name}</div>
                        <div className="text-[10px] text-slate-400">{r.protocol_name}</div>
                      </td>
                      <td className="p-2.5 text-center text-[10px]">
                        <div>{formatDatePtBr(r.d0_date)}</div>
                        <div className="text-slate-400">{formatDatePtBr(r.d7_date)} • {formatDatePtBr(r.d9_date)}</div>
                      </td>
                      <td className="p-2.5 text-center text-[10px]">
                        <div>{formatDatePtBr(r.ia_date)}</div>
                        <div className="text-slate-400">{formatDatePtBr(r.dg_date)}</div>
                      </td>
                      <td className="p-2.5 text-right">{r.unique_animals}</td>
                      <td className="p-2.5 text-right">{r.lot_participations}</td>
                      <td className="p-2.5 text-right">
                        {r.prenhas} / {r.vazias} / {r.pendentes}
                      </td>
                      <td className="p-2.5 text-right font-bold text-emerald-400">
                        {formatPregnancyRate(r.prenhas, r.diagnosed_qty)}
                      </td>
                      <td className="p-2.5 text-right">
                        {r.avg_ecc_ia !== null ? `${formatNumOrDash(r.avg_ecc_ia, 2)} (${r.measured_ecc_count})` : '—'}
                      </td>
                      <td className="p-2.5 text-right">{r.p4_losses_qty}</td>
                      {lotesSub === 'individual' && <td className="p-2.5 font-sans text-[10px]">{r.bulls_summary || '—'}</td>}
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot className="bg-slate-900 border-t-2 border-slate-700 font-bold font-mono text-xs">
                <tr>
                  <td colSpan={4} className="p-3 text-white">
                    TOTAL ({lotsData.summary.lots_count} lote(s))
                  </td>
                  <td className="p-3 text-right">{lotsData.summary.unique_animals}</td>
                  <td className="p-3 text-right">{lotsData.summary.lot_participations}</td>
                  <td className="p-3 text-right">
                    {lotsData.summary.prenhas} / {lotsData.summary.vazias} / {lotsData.summary.pendentes}
                  </td>
                  <td className="p-3 text-right text-emerald-400">
                    {formatPregnancyRate(lotsData.summary.prenhas, lotsData.summary.diagnosed_qty)}
                  </td>
                  <td className="p-3 text-right">—</td>
                  <td className="p-3 text-right">{lotsData.summary.p4_losses_qty}</td>
                  {lotesSub === 'individual' && <td className="p-3" />}
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {!loading && !errorMsg && family === 'fazendas' && farmsData && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-200">
              <thead className="bg-slate-900 text-slate-400 uppercase text-[10px] border-b border-slate-800">
                <tr>
                  <th className="p-2.5">Fazenda</th>
                  <th className="p-2.5 text-right">Lotes</th>
                  <th className="p-2.5 text-right">Únicas</th>
                  <th className="p-2.5 text-right">Partic.</th>
                  <th className="p-2.5 text-right">Prenhas</th>
                  <th className="p-2.5 text-right">Vazias</th>
                  <th className="p-2.5 text-right">Pendentes</th>
                  <th className="p-2.5 text-right">Taxa (P/Diag)</th>
                  <th className="p-2.5 text-right">Sêmen Próprio</th>
                  <th className="p-2.5 text-right">Custódia Cliente</th>
                  <th className="p-2.5 text-right">Prev. Partos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                {farmsData.rows.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="p-8 text-center text-slate-400 font-sans">
                      Nenhuma fazenda encontrada para os filtros selecionados.
                    </td>
                  </tr>
                ) : (
                  farmsData.rows.map((r) => (
                    <tr key={r.farm_id} className="hover:bg-slate-800/40">
                      <td className="p-2.5 font-sans font-bold text-white">
                        {r.farm_name}
                        {r.is_main_farm && (
                          <span className="ml-2 text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-semibold">
                            Principal
                          </span>
                        )}
                      </td>
                      <td className="p-2.5 text-right">{r.lots_count}</td>
                      <td className="p-2.5 text-right">{r.unique_animals}</td>
                      <td className="p-2.5 text-right">{r.lot_participations}</td>
                      <td className="p-2.5 text-right text-emerald-400">{r.prenhas}</td>
                      <td className="p-2.5 text-right text-rose-400">{r.vazias}</td>
                      <td className="p-2.5 text-right text-amber-300">{r.pendentes}</td>
                      <td className="p-2.5 text-right font-bold text-emerald-400">
                        {formatPregnancyRate(r.prenhas, r.diagnosed_qty)}
                      </td>
                      <td className="p-2.5 text-right text-cyan-300">{r.own_semen_doses}</td>
                      <td className="p-2.5 text-right text-indigo-300">{r.client_custody_doses}</td>
                      <td className="p-2.5 text-right">{r.expected_parturitions_count}</td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot className="bg-slate-900 border-t-2 border-slate-700 font-bold font-mono text-xs">
                <tr>
                  <td className="p-3 text-white">TOTAL ({farmsData.summary.farms_count} faz.)</td>
                  <td className="p-3 text-right">{farmsData.summary.lots_count}</td>
                  <td className="p-3 text-right" title="Contagem distinta global sem dupla contagem entre fazendas">
                    {farmsData.summary.unique_animals}
                  </td>
                  <td className="p-3 text-right">{farmsData.summary.lot_participations}</td>
                  <td className="p-3 text-right text-emerald-400">{farmsData.summary.prenhas}</td>
                  <td className="p-3 text-right text-rose-400">{farmsData.summary.vazias}</td>
                  <td className="p-3 text-right text-amber-300">{farmsData.summary.pendentes}</td>
                  <td className="p-3 text-right text-emerald-400">
                    {formatPregnancyRate(farmsData.summary.prenhas, farmsData.summary.diagnosed_qty)}
                  </td>
                  <td className="p-3 text-right text-cyan-300">{farmsData.summary.own_semen_doses}</td>
                  <td className="p-3 text-right text-indigo-300">{farmsData.summary.client_custody_doses}</td>
                  <td className="p-3 text-right">{farmsData.summary.expected_parturitions_count}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {!loading && !errorMsg && family === 'semen' && semenData && (
          <div className="overflow-x-auto">
            {semenSub === 'extrato' && (
              <table className="w-full text-left text-xs text-slate-200">
                <thead className="bg-slate-900 text-slate-400 uppercase text-[10px] border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">Data/Hora</th>
                    <th className="p-2.5">Tipo</th>
                    <th className="p-2.5">Partida / Touro</th>
                    <th className="p-2.5">Proprietário</th>
                    <th className="p-2.5">Botijão / Caneca</th>
                    <th className="p-2.5 text-right">Mov.</th>
                    <th className="p-2.5 text-right">Saldo Acum.</th>
                    <th className="p-2.5">Brinco / Motivo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                  {semenData.statement_rows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-8 text-center text-slate-400 font-sans">
                        Nenhum movimento de sêmen encontrado para os filtros selecionados.
                      </td>
                    </tr>
                  ) : (
                    semenData.statement_rows.map((r) => (
                      <tr key={r.movement_id} className="hover:bg-slate-800/40">
                        <td className="p-2.5">{formatDateTimePtBr(r.occurred_at)}</td>
                        <td className="p-2.5 font-sans font-semibold">{formatMovementTypeLabel(r.movement_type)}</td>
                        <td className="p-2.5">
                          <div className="font-bold text-white">{r.batch_number}</div>
                          <div className="text-[10px] font-sans text-slate-400">{r.bull_name || '—'}</div>
                        </td>
                        <td className="p-2.5 font-sans">{r.owner_label}</td>
                        <td className="p-2.5 font-sans text-[10px]">
                          {[r.tank_label, r.canister_label].filter(Boolean).join(' • ') || '—'}
                        </td>
                        <td
                          className={`p-2.5 text-right font-bold ${
                            r.quantity > 0 ? 'text-emerald-400' : r.quantity < 0 ? 'text-rose-400' : 'text-slate-400'
                          }`}
                        >
                          {r.quantity > 0 ? `+${r.quantity}` : r.quantity}
                        </td>
                        <td className="p-2.5 text-right font-bold text-cyan-300">{r.running_balance}</td>
                        <td className="p-2.5 font-sans text-[10px]">
                          {r.animal_tag ? `${r.animal_tag} • ` : ''}
                          {r.reason || '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                <tfoot className="bg-slate-900 border-t-2 border-slate-700 font-bold font-mono text-xs">
                  <tr>
                    <td colSpan={4} className="p-3 text-white">
                      {semenData.summary.movements_count} movimento(s) (sem truncamento)
                    </td>
                    <td colSpan={2} className="p-3 text-right text-slate-300">
                      Próprio: {semenData.summary.own_physical} • Custódia: {semenData.summary.custody_physical}
                    </td>
                    <td colSpan={2} className="p-3 text-right text-emerald-400">
                      Saldo Físico: {semenData.summary.total_physical} (Livre: {semenData.summary.total_free})
                    </td>
                  </tr>
                </tfoot>
              </table>
            )}

            {semenSub === 'proprietario' && (
              <table className="w-full text-left text-xs text-slate-200">
                <thead className="bg-slate-900 text-slate-400 uppercase text-[10px] border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">Proprietário / Custódia</th>
                    <th className="p-2.5 text-right">Partidas</th>
                    <th className="p-2.5 text-right">Físico</th>
                    <th className="p-2.5 text-right">Reservado</th>
                    <th className="p-2.5 text-right">Em Trânsito</th>
                    <th className="p-2.5 text-right">Disponível</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                  {semenData.by_owner.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-slate-400 font-sans">
                        Nenhum saldo encontrado por proprietário.
                      </td>
                    </tr>
                  ) : (
                    semenData.by_owner.map((r) => (
                      <tr key={r.owner_client_id || 'own'} className="hover:bg-slate-800/40">
                        <td className="p-2.5 font-sans font-bold text-white">
                          {r.owner_label}
                          <span
                            className={`ml-2 text-[9px] px-1.5 py-0.5 rounded font-semibold ${
                              r.is_own ? 'bg-cyan-500/20 text-cyan-300' : 'bg-indigo-500/20 text-indigo-300'
                            }`}
                          >
                            {r.is_own ? 'Próprio' : 'Custódia'}
                          </span>
                        </td>
                        <td className="p-2.5 text-right">{r.batches_count}</td>
                        <td className="p-2.5 text-right">{r.quantity_physical}</td>
                        <td className="p-2.5 text-right">{r.quantity_reserved}</td>
                        <td className="p-2.5 text-right">{r.quantity_in_transit}</td>
                        <td className="p-2.5 text-right font-bold text-emerald-400">{r.quantity_free}</td>
                      </tr>
                    ))
                  )}
                </tbody>
                <tfoot className="bg-slate-900 border-t-2 border-slate-700 font-bold font-mono text-xs">
                  <tr>
                    <td className="p-3 text-white">TOTAL GERAL</td>
                    <td className="p-3 text-right">—</td>
                    <td className="p-3 text-right">{semenData.summary.total_physical}</td>
                    <td className="p-3 text-right">{semenData.summary.total_reserved}</td>
                    <td className="p-3 text-right">{semenData.summary.total_in_transit}</td>
                    <td className="p-3 text-right text-emerald-400">{semenData.summary.total_free}</td>
                  </tr>
                </tfoot>
              </table>
            )}

            {semenSub === 'botijao' && (
              <table className="w-full text-left text-xs text-slate-200">
                <thead className="bg-slate-900 text-slate-400 uppercase text-[10px] border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">Botijão</th>
                    <th className="p-2.5 text-center">Caneca</th>
                    <th className="p-2.5">Partida / Touro</th>
                    <th className="p-2.5">Proprietário</th>
                    <th className="p-2.5 text-right">Físico</th>
                    <th className="p-2.5 text-right">Reserv.</th>
                    <th className="p-2.5 text-right">Trâns.</th>
                    <th className="p-2.5 text-right">Dispon.</th>
                    <th className="p-2.5 text-center">Alerta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                  {semenData.by_tank.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-8 text-center text-slate-400 font-sans">
                        Nenhuma posição de botijão encontrada para os filtros selecionados.
                      </td>
                    </tr>
                  ) : (
                    semenData.by_tank.map((r) => (
                      <tr key={r.balance_id} className="hover:bg-slate-800/40">
                        <td className="p-2.5 font-bold text-white">
                          {r.tank_number}
                          {r.tank_name && r.tank_name !== r.tank_number && (
                            <div className="text-[10px] font-sans text-slate-400 font-normal">{r.tank_name}</div>
                          )}
                        </td>
                        <td className="p-2.5 text-center">Caneca {String(r.canister_position).padStart(2, '0')}</td>
                        <td className="p-2.5">
                          <div className="font-bold text-white">{r.batch_number}</div>
                          <div className="text-[10px] font-sans text-slate-400">{r.bull_name || '—'}</div>
                        </td>
                        <td className="p-2.5 font-sans">
                          <span className={r.is_own ? 'text-cyan-300' : 'text-indigo-300'}>{r.owner_label}</span>
                        </td>
                        <td className="p-2.5 text-right">{r.quantity_physical}</td>
                        <td className="p-2.5 text-right">{r.quantity_reserved}</td>
                        <td className="p-2.5 text-right">{r.quantity_in_transit}</td>
                        <td className="p-2.5 text-right font-bold text-emerald-400">{r.quantity_free}</td>
                        <td className="p-2.5 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[9px] font-bold ${
                              r.stock_alert === 'ZERADO'
                                ? 'bg-rose-500/20 text-rose-300'
                                : r.stock_alert === 'BAIXO'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-emerald-500/20 text-emerald-300'
                            }`}
                          >
                            {r.stock_alert}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                <tfoot className="bg-slate-900 border-t-2 border-slate-700 font-bold font-mono text-xs">
                  <tr>
                    <td colSpan={4} className="p-3 text-white">
                      TOTAL ({semenData.summary.batches_positions_count} pos.) • Próprio: {semenData.summary.own_physical} | Custódia: {semenData.summary.custody_physical}
                    </td>
                    <td className="p-3 text-right">{semenData.summary.total_physical}</td>
                    <td className="p-3 text-right">{semenData.summary.total_reserved}</td>
                    <td className="p-3 text-right">{semenData.summary.total_in_transit}</td>
                    <td className="p-3 text-right text-emerald-400">{semenData.summary.total_free}</td>
                    <td className="p-3 text-center text-[10px]">
                      B:{semenData.summary.low_stock_count} / Z:{semenData.summary.zero_stock_count}
                    </td>
                  </tr>
                </tfoot>
              </table>
            )}
          </div>
        )}
      </div>

      {/* Modal de Ficha Individual da Matriz */}
      {selectedAnimalId && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Ficha Individual da Matriz"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 print:hidden"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-3xl w-full max-h-[85vh] overflow-hidden flex flex-col">
            <div className="p-4 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h4 className="text-base font-bold text-white">
                  Ficha Individual da Matriz {animalHistory?.animal.tag_number || ''}
                </h4>
                <p className="text-xs text-slate-400">
                  {animalHistory?.animal.farm_name || 'Carregando...'} • Histórico completo de ciclos, IAs, DGs e partos
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAnimalId(null)}
                aria-label="Fechar ficha individual"
                className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-4">
              {animalHistoryLoading && (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
                  <span>Carregando histórico reprodutivo...</span>
                </div>
              )}

              {animalHistoryError && (
                <div role="alert" className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
                  {animalHistoryError}
                </div>
              )}

              {animalHistory && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                      <span className="text-[10px] text-slate-400 uppercase block">Brinco</span>
                      <strong className="text-emerald-400 font-mono text-sm">{animalHistory.animal.tag_number}</strong>
                    </div>
                    <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                      <span className="text-[10px] text-slate-400 uppercase block">Status Global</span>
                      <strong className="text-white uppercase">{animalHistory.animal.reproductive_status || '—'}</strong>
                    </div>
                    <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                      <span className="text-[10px] text-slate-400 uppercase block">Total Ciclos</span>
                      <strong className="text-white font-mono">{animalHistory.cycles.length}</strong>
                    </div>
                    <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                      <span className="text-[10px] text-slate-400 uppercase block">Situação Cadastral</span>
                      <strong className="text-white">{animalHistory.animal.status || '—'}</strong>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-slate-800">
                    <table className="w-full text-left text-[11px] text-slate-200">
                      <thead className="bg-slate-950 text-slate-400 uppercase text-[10px]">
                        <tr>
                          <th className="p-2.5">Lote / Fazenda</th>
                          <th className="p-2.5 text-center">IA</th>
                          <th className="p-2.5 text-center">DG</th>
                          <th className="p-2.5">Touro / Partida</th>
                          <th className="p-2.5 text-center">Estado / DG</th>
                          <th className="p-2.5 text-center">Prev. Parto</th>
                          <th className="p-2.5 text-right">ECC IA</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800 font-mono">
                        {animalHistory.cycles.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="p-6 text-center text-slate-400 font-sans">
                              Sem histórico de ciclos para esta matriz.
                            </td>
                          </tr>
                        ) : (
                          animalHistory.cycles.map((c) => (
                            <tr key={c.lot_animal_id}>
                              <td className="p-2.5">
                                <div className="font-bold text-white">{c.lot_code}</div>
                                <div className="text-[10px] font-sans text-slate-400">{c.farm_name}</div>
                              </td>
                              <td className="p-2.5 text-center">{formatDatePtBr(c.ia_date)}</td>
                              <td className="p-2.5 text-center">{formatDatePtBr(c.dg_date)}</td>
                              <td className="p-2.5 font-sans">
                                {c.bull_name || '—'}
                                {c.batch_number ? ` (${c.batch_number})` : ''}
                              </td>
                              <td className="p-2.5 text-center">
                                {c.cycle_state || '—'} / <strong>{c.pregnancy_status}</strong>
                              </td>
                              <td className="p-2.5 text-center">{formatDatePtBr(c.expected_parturition_date)}</td>
                              <td className="p-2.5 text-right">{c.ecc_ia !== null ? formatNumOrDash(c.ecc_ia, 2) : '—'}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
