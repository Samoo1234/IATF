import ExcelJS from 'exceljs';
import { createClient } from '@/lib/supabase/client';
import { getCurrentOrgId } from '@/lib/db';

export type MatrixStatusFilter = 'all' | 'prenha' | 'vazia' | 'pendente';

export interface ReportEngineFilters {
  farmId?: string | null;
  seasonId?: string | null;
  lotId?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  statusFilter?: MatrixStatusFilter;
  ownerFilter?: string; // 'all' | 'own' | 'client' | client UUID
  batchId?: string | null;
  search?: string | null;
  forExport?: boolean;
}

export interface ReportResponse<T> {
  data: T | null;
  error: string | null;
}

export interface MatricesReportSummary {
  unique_animals: number;
  lot_participations: number;
  prenhas: number;
  vazias: number;
  pendentes: number;
  diagnosed_qty: number;
  pregnancy_rate: number | null;
}

export interface MatricesReportRow {
  lot_animal_id: string;
  animal_id: string;
  tag_number: string;
  farm_id: string;
  farm_name: string;
  lot_id: string;
  lot_code: string;
  lot_name: string | null;
  season_id: string | null;
  season_name: string | null;
  cycle_state: string | null;
  pregnancy_status: 'prenha' | 'vazia' | 'pendente';
  is_active_cycle: boolean;
  current_stage: string;
  ia_date: string | null;
  ia_executed_at: string | null;
  dg_date: string | null;
  bull_name: string | null;
  expected_parturition_date: string | null;
  gestation_days: number | null;
  cycles_attempted: number;
  ready_for_resync: boolean;
  ecc_ia: number | null;
  ecc_dg: number | null;
}

export interface MatricesReportResult {
  summary: MatricesReportSummary;
  rows: MatricesReportRow[];
}

export interface AnimalHistoryCycle {
  lot_animal_id: string;
  lot_id: string;
  lot_code: string;
  lot_name: string | null;
  farm_name: string;
  season_name: string | null;
  protocol_name: string | null;
  start_date: string | null;
  ia_date: string | null;
  ia_executed_at: string | null;
  dg_date: string | null;
  bull_name: string | null;
  batch_number: string | null;
  cycle_state: string | null;
  is_active_cycle: boolean;
  pregnancy_status: string;
  expected_parturition_date: string | null;
  ecc_ia: number | null;
  ecc_dg: number | null;
  inseminator_name: string | null;
}

export interface AnimalHistoryResult {
  animal: {
    id: string;
    tag_number: string;
    farm_id: string;
    farm_name: string;
    reproductive_status: string | null;
    status: string | null;
    birth_date: string | null;
    notes: string | null;
  };
  cycles: AnimalHistoryCycle[];
}

export interface LotsReportSummary {
  lots_count: number;
  unique_animals: number;
  lot_participations: number;
  inseminated_qty: number;
  diagnosed_qty: number;
  prenhas: number;
  vazias: number;
  pendentes: number;
  pregnancy_rate: number | null;
  p4_losses_qty: number;
}

export interface LotsReportRow {
  lot_id: string;
  lot_code: string;
  lot_name: string | null;
  farm_id: string;
  farm_name: string;
  season_id: string | null;
  season_name: string | null;
  protocol_name: string;
  status: string;
  d0_date: string | null;
  d7_date: string | null;
  d9_date: string | null;
  ia_date: string | null;
  dg_date: string | null;
  unique_animals: number;
  lot_participations: number;
  inseminated_qty: number;
  diagnosed_qty: number;
  prenhas: number;
  vazias: number;
  pendentes: number;
  pregnancy_rate: number | null;
  avg_ecc_ia: number | null;
  measured_ecc_count: number;
  p4_losses_qty: number;
  bulls_summary: string | null;
}

export interface LotsReportResult {
  summary: LotsReportSummary;
  rows: LotsReportRow[];
}

export interface FarmsReportSummary {
  farms_count: number;
  lots_count: number;
  unique_animals: number;
  lot_participations: number;
  prenhas: number;
  vazias: number;
  pendentes: number;
  diagnosed_qty: number;
  pregnancy_rate: number | null;
  own_semen_doses: number;
  client_custody_doses: number;
  expected_parturitions_count: number;
}

export interface FarmsReportRow {
  farm_id: string;
  farm_name: string;
  is_main_farm: boolean;
  timezone: string;
  lots_count: number;
  unique_animals: number;
  lot_participations: number;
  prenhas: number;
  vazias: number;
  pendentes: number;
  diagnosed_qty: number;
  pregnancy_rate: number | null;
  own_semen_doses: number;
  client_custody_doses: number;
  expected_parturitions_count: number;
}

export interface FarmsReportResult {
  summary: FarmsReportSummary;
  rows: FarmsReportRow[];
}

export interface SemenReportSummary {
  total_physical: number;
  total_reserved: number;
  total_in_transit: number;
  total_free: number;
  own_physical: number;
  own_free: number;
  custody_physical: number;
  custody_free: number;
  low_stock_count: number;
  zero_stock_count: number;
  batches_positions_count: number;
  movements_count: number;
}

export interface SemenTankRow {
  balance_id: string;
  farm_id: string;
  farm_name: string;
  tank_id: string;
  tank_number: string;
  tank_name: string | null;
  canister_id: string;
  canister_position: number;
  canister_nickname: string | null;
  batch_id: string;
  batch_number: string;
  material_type: string;
  bull_name: string | null;
  breed_name: string | null;
  sexing: string | null;
  owner_client_id: string | null;
  owner_label: string;
  is_own: boolean;
  quantity_physical: number;
  quantity_reserved: number;
  quantity_in_transit: number;
  quantity_free: number;
  stock_alert: 'OK' | 'BAIXO' | 'ZERADO';
  last_movement_at: string | null;
}

export interface SemenOwnerRow {
  owner_client_id: string | null;
  owner_label: string;
  is_own: boolean;
  batches_count: number;
  quantity_physical: number;
  quantity_reserved: number;
  quantity_in_transit: number;
  quantity_free: number;
}

export interface SemenStatementRow {
  movement_id: string;
  occurred_at: string;
  movement_type: string;
  material_type: string;
  batch_id: string;
  batch_number: string;
  bull_name: string | null;
  farm_id: string;
  farm_name: string;
  owner_client_id: string | null;
  owner_label: string;
  tank_label: string | null;
  canister_label: string | null;
  raw_quantity: number;
  quantity: number;
  running_balance: number;
  reason: string | null;
  notes: string | null;
  animal_tag: string | null;
  transfer_group_id: string | null;
  reversed_movement_id: string | null;
}

export interface SemenReportResult {
  summary: SemenReportSummary;
  owners: Array<{ id: string; name: string }>;
  by_tank: SemenTankRow[];
  by_owner: SemenOwnerRow[];
  statement_rows: SemenStatementRow[];
}

export interface ExcelReportColumn {
  key: string;
  header: string;
  width?: number;
  align?: 'left' | 'center' | 'right';
}

export interface ExcelReportSpec {
  title: string;
  sheetName: string;
  fileName: string;
  metadata: {
    organization?: string;
    farmLabel?: string;
    periodLabel?: string;
    lotLabel?: string;
    emittedAt?: string;
    emittedBy?: string;
  };
  columns: ExcelReportColumn[];
  rows: Array<Record<string, string | number | null | undefined>>;
  footerRow?: Record<string, string | number | null | undefined>;
}

function normalizeNull(value?: string | null): string | null {
  if (!value || value === 'all' || value.trim() === '') return null;
  return value.trim();
}

export async function fetchMatricesReport(
  filters: ReportEngineFilters
): Promise<ReportResponse<MatricesReportResult>> {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return { data: null, error: 'Organização ativa não identificada.' };
  }
  const supabase = createClient();
  const { data, error } = await supabase.rpc('fn_report_matrices', {
    p_organization_id: orgId,
    p_farm_id: normalizeNull(filters.farmId),
    p_season_id: normalizeNull(filters.seasonId),
    p_lot_id: normalizeNull(filters.lotId),
    p_date_from: normalizeNull(filters.dateFrom),
    p_date_to: normalizeNull(filters.dateTo),
    p_status_filter: filters.statusFilter || 'all',
    p_search: normalizeNull(filters.search),
    p_for_export: Boolean(filters.forExport),
  });
  if (error) {
    return { data: null, error: error.message };
  }
  return { data: data as MatricesReportResult, error: null };
}

export async function fetchAnimalHistoryReport(
  animalId: string
): Promise<ReportResponse<AnimalHistoryResult>> {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return { data: null, error: 'Organização ativa não identificada.' };
  }
  const supabase = createClient();
  const { data, error } = await supabase.rpc('fn_report_animal_history', {
    p_organization_id: orgId,
    p_animal_id: animalId,
  });
  if (error) {
    return { data: null, error: error.message };
  }
  return { data: data as AnimalHistoryResult, error: null };
}

export async function fetchLotsReport(
  filters: ReportEngineFilters
): Promise<ReportResponse<LotsReportResult>> {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return { data: null, error: 'Organização ativa não identificada.' };
  }
  const supabase = createClient();
  const { data, error } = await supabase.rpc('fn_report_lots', {
    p_organization_id: orgId,
    p_farm_id: normalizeNull(filters.farmId),
    p_season_id: normalizeNull(filters.seasonId),
    p_lot_id: normalizeNull(filters.lotId),
    p_date_from: normalizeNull(filters.dateFrom),
    p_date_to: normalizeNull(filters.dateTo),
    p_search: normalizeNull(filters.search),
    p_for_export: Boolean(filters.forExport),
  });
  if (error) {
    return { data: null, error: error.message };
  }
  return { data: data as LotsReportResult, error: null };
}

export async function fetchFarmsReport(
  filters: ReportEngineFilters
): Promise<ReportResponse<FarmsReportResult>> {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return { data: null, error: 'Organização ativa não identificada.' };
  }
  const supabase = createClient();
  const { data, error } = await supabase.rpc('fn_report_farms', {
    p_organization_id: orgId,
    p_farm_id: normalizeNull(filters.farmId),
    p_season_id: normalizeNull(filters.seasonId),
    p_date_from: normalizeNull(filters.dateFrom),
    p_date_to: normalizeNull(filters.dateTo),
    p_for_export: Boolean(filters.forExport),
  });
  if (error) {
    return { data: null, error: error.message };
  }
  return { data: data as FarmsReportResult, error: null };
}

export async function fetchSemenReport(
  filters: ReportEngineFilters
): Promise<ReportResponse<SemenReportResult>> {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return { data: null, error: 'Organização ativa não identificada.' };
  }
  const supabase = createClient();
  const { data, error } = await supabase.rpc('fn_report_semen', {
    p_organization_id: orgId,
    p_farm_id: normalizeNull(filters.farmId),
    p_batch_id: normalizeNull(filters.batchId),
    p_owner_filter: filters.ownerFilter || 'all',
    p_date_from: normalizeNull(filters.dateFrom),
    p_date_to: normalizeNull(filters.dateTo),
    p_search: normalizeNull(filters.search),
    p_for_export: Boolean(filters.forExport),
  });
  if (error) {
    return { data: null, error: error.message };
  }
  return { data: data as SemenReportResult, error: null };
}

/**
 * Constrói o buffer .xlsx completo usando ExcelJS, SEM truncamento em 100 linhas.
 * Mantém cabeçalho oficial (escopo, emissão, quem emitiu) e linha de rodapé (totais).
 */
export async function buildReportExcelBuffer(spec: ExcelReportSpec): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = spec.metadata.emittedBy || 'IATF Master';
  workbook.created = new Date();

  const safeSheetName = spec.sheetName.slice(0, 31).replace(/[\\/*?:[\]]/g, '_');
  const ws = workbook.addWorksheet(safeSheetName);

  const colCount = Math.max(1, spec.columns.length);

  // Linha 1: Título
  ws.mergeCells(1, 1, 1, colCount);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = spec.title;
  titleCell.font = { name: 'Arial', size: 13, bold: true, color: { argb: 'FF0F172A' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(1).height = 24;

  // Linhas 2 e 3: Metadados de escopo e emissão
  const metaPartsLine1 = [
    spec.metadata.organization ? `Empresa: ${spec.metadata.organization}` : null,
    `Fazenda: ${spec.metadata.farmLabel || 'Todas'}`,
    spec.metadata.lotLabel ? `Lote: ${spec.metadata.lotLabel}` : null,
  ].filter(Boolean);
  const metaPartsLine2 = [
    `Período/Estação: ${spec.metadata.periodLabel || 'Todos'}`,
    `Emissão: ${spec.metadata.emittedAt || new Date().toLocaleString('pt-BR')}`,
    `Emitido por: ${spec.metadata.emittedBy || '—'}`,
  ].filter(Boolean);

  ws.mergeCells(2, 1, 2, colCount);
  ws.getCell(2, 1).value = metaPartsLine1.join('  •  ');
  ws.getCell(2, 1).font = { name: 'Arial', size: 9, color: { argb: 'FF475569' } };

  ws.mergeCells(3, 1, 3, colCount);
  ws.getCell(3, 1).value = metaPartsLine2.join('  •  ');
  ws.getCell(3, 1).font = { name: 'Arial', size: 9, color: { argb: 'FF475569' } };

  // Linha 4 vazia (separador)
  ws.getRow(4).height = 8;

  // Configurar larguras
  spec.columns.forEach((col, idx) => {
    ws.getColumn(idx + 1).width = col.width || Math.max(14, Math.min(38, col.header.length + 6));
  });

  // Linha 5: Cabeçalho da tabela
  const headerRow = ws.getRow(5);
  spec.columns.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = col.header;
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    cell.alignment = { vertical: 'middle', horizontal: col.align || 'left', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF0F172A' } },
      bottom: { style: 'thin', color: { argb: 'FF0F172A' } },
      left: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } },
    };
  });
  headerRow.height = 22;

  // Dados (sem qualquer truncamento)
  spec.rows.forEach((rowObj, rIdx) => {
    const row = ws.getRow(6 + rIdx);
    spec.columns.forEach((col, cIdx) => {
      const cell = row.getCell(cIdx + 1);
      const val = rowObj[col.key];
      cell.value = val === null || val === undefined || val === '' ? '—' : val;
      cell.font = { name: 'Arial', size: 9, color: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'middle', horizontal: col.align || 'left' };
      cell.border = {
        bottom: { style: 'hair', color: { argb: 'FFCBD5E1' } },
        left: { style: 'hair', color: { argb: 'FFE2E8F0' } },
        right: { style: 'hair', color: { argb: 'FFE2E8F0' } },
      };
      if (rIdx % 2 === 1) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        };
      }
    });
  });

  // Linha de rodapé (Totais idênticos à tela)
  if (spec.footerRow) {
    const footerRowIndex = 6 + spec.rows.length;
    const footerRow = ws.getRow(footerRowIndex);
    spec.columns.forEach((col, cIdx) => {
      const cell = footerRow.getCell(cIdx + 1);
      const val = spec.footerRow?.[col.key];
      cell.value = val === null || val === undefined ? '' : val;
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'middle', horizontal: col.align || 'left' };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFE2E8F0' },
      };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF0F172A' } },
        bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
      };
    });
    footerRow.height = 20;
  }

  return await workbook.xlsx.writeBuffer() as ArrayBuffer;
}

export async function exportReportToExcel(spec: ExcelReportSpec): Promise<void> {
  const buffer = await buildReportExcelBuffer(spec);
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = spec.fileName.endsWith('.xlsx') ? spec.fileName : `${spec.fileName}.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.URL.revokeObjectURL(url);
}
