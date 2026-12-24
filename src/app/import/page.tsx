'use client';

import { useState, useRef, useEffect } from 'react';
import ExcelJS from 'exceljs';
import {
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  Database,
  RefreshCw,
  Trash2,
  ShieldCheck,
} from 'lucide-react';
import { useActiveFarm } from '@/context/FarmContext';
import {
  importAnimalsBatch,
  importSemenBatch,
  type BatchImportResult,
} from '@/lib/db';

type ImportMode = 'animals' | 'semen';

const LIMITS = {
  maxBytes: 5 * 1024 * 1024, // 5 MB
  maxSheets: 20,
  maxRows: 2000,
  maxCols: 50,
  maxCellChars: 500,
};

interface ParsedAnimalRow {
  rowNumber: number;
  tagNumber: string;
  categoryName: string;
  breedName: string;
  propertyName: string;
  notes: string;
  valid: boolean;
  error?: string;
}

interface ParsedSemenRow {
  rowNumber: number;
  bullName: string;
  batchNumber: string;
  tankNumber: string;
  canisterPosition: string;
  quantity: string;
  sexing: string;
  ownerClientName: string;
  notes: string;
  valid: boolean;
  error?: string;
}

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function readCellText(cell: ExcelJS.Cell): string {
  const raw = cell.text ?? (cell.value !== null && cell.value !== undefined ? String(cell.value) : '');
  const trimmed = String(raw).trim();
  if (trimmed.length > LIMITS.maxCellChars) {
    throw new Error(`Célula excede o limite de ${LIMITS.maxCellChars} caracteres.`);
  }
  return trimmed;
}

async function computeFileHash(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 32);
  }
  return `size-${buffer.byteLength}-${Date.now()}`;
}

export default function ImportPage() {
  const { farms, activeFarmId, activeFarm, setActiveFarmId, loading: farmLoading } = useActiveFarm();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const resolvedFarm =
    activeFarm || farms.find((f) => f.id === activeFarmId) || (farms.length > 0 ? farms[0] : null);
  const resolvedFarmId = activeFarmId || resolvedFarm?.id || null;

  useEffect(() => {
    if (!farmLoading && !activeFarmId && resolvedFarm) {
      setActiveFarmId(resolvedFarm.id);
    }
  }, [farmLoading, activeFarmId, resolvedFarm, setActiveFarmId]);

  const [mode, setMode] = useState<ImportMode>('animals');
  const [atomicMode, setAtomicMode] = useState(true);
  const [fileName, setFileName] = useState<string>('');
  const [fileHash, setFileHash] = useState<string>('');
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState<string>('');
  const [unsupportedColumns, setUnsupportedColumns] = useState<string[]>([]);
  const [animalRows, setAnimalRows] = useState<ParsedAnimalRow[]>([]);
  const [semenRows, setSemenRows] = useState<ParsedSemenRow[]>([]);
  const [isParsing, setIsParsing] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<BatchImportResult | null>(null);

  const isFarmFrozen = resolvedFarm?.status === 'frozen';

  const parseAnimalWorksheet = (worksheet: ExcelJS.Worksheet): { rows: ParsedAnimalRow[]; unsupported: string[] } => {
    if (worksheet.rowCount > LIMITS.maxRows + 20) {
      throw new Error(`Planilha excede o limite máximo de ${LIMITS.maxRows} linhas.`);
    }
    if (worksheet.columnCount > LIMITS.maxCols) {
      throw new Error(`Planilha excede o limite máximo de ${LIMITS.maxCols} colunas.`);
    }

    let headerRowIdx = -1;
    let colTag = -1;
    let colCategory = -1;
    let colBreed = -1;
    let colProperty = -1;
    let colNotes = -1;
    const unsupported: string[] = [];

    const maxScan = Math.min(worksheet.rowCount, 20);
    for (let r = 1; r <= maxScan; r++) {
      const row = worksheet.getRow(r);
      const values = row.values as unknown[];
      if (!Array.isArray(values)) continue;

      const candidateUnsupported: string[] = [];
      let foundTag = -1;
      for (let c = 1; c < values.length; c++) {
        const rawHeader = String(values[c] ?? '').trim();
        const h = normalizeHeader(rawHeader);
        if (!h) continue;
        if (foundTag === -1 && (h.includes('brinco') || h.includes('numero da femea') || h === 'tag' || h === 'animal' || h === 'identificacao')) {
          foundTag = c;
          colTag = c;
          headerRowIdx = r;
        } else if (colCategory === -1 && h.includes('categoria')) {
          colCategory = c;
        } else if (colBreed === -1 && (h.includes('raca') || h.includes('breed'))) {
          colBreed = c;
        } else if (colProperty === -1 && (h.includes('retiro') || h.includes('propriedade') || h.includes('pasto'))) {
          colProperty = c;
        } else if (colNotes === -1 && (h.includes('obs') || h.includes('nota'))) {
          colNotes = c;
        } else {
          candidateUnsupported.push(rawHeader);
        }
      }
      if (foundTag !== -1) {
        unsupported.push(...candidateUnsupported);
        break;
      }
    }

    if (headerRowIdx === -1 || colTag === -1) {
      throw new Error('Coluna de identificação do animal ("Brinco" ou "Número da fêmea") não encontrada nas primeiras 20 linhas.');
    }

    const parsed: ParsedAnimalRow[] = [];
    const seenTags = new Set<string>();

    for (let r = headerRowIdx + 1; r <= worksheet.rowCount; r++) {
      const row = worksheet.getRow(r);
      const rawTag = readCellText(row.getCell(colTag));
      if (!rawTag) continue;

      if (parsed.length >= LIMITS.maxRows) {
        throw new Error(`Limite excedido: máximo de ${LIMITS.maxRows} registros por importação.`);
      }

      const upperTag = rawTag.toUpperCase();
      const isDuplicate = seenTags.has(upperTag);
      seenTags.add(upperTag);

      parsed.push({
        rowNumber: r,
        tagNumber: rawTag,
        categoryName: colCategory > 0 ? readCellText(row.getCell(colCategory)) : '',
        breedName: colBreed > 0 ? readCellText(row.getCell(colBreed)) : '',
        propertyName: colProperty > 0 ? readCellText(row.getCell(colProperty)) : '',
        notes: colNotes > 0 ? readCellText(row.getCell(colNotes)) : '',
        valid: !isDuplicate && rawTag.length <= 100,
        error: isDuplicate ? 'Brinco duplicado na planilha' : rawTag.length > 100 ? 'Brinco excede 100 caracteres' : undefined,
      });
    }

    return { rows: parsed, unsupported };
  };

  const parseSemenWorksheet = (worksheet: ExcelJS.Worksheet): { rows: ParsedSemenRow[]; unsupported: string[] } => {
    if (worksheet.rowCount > LIMITS.maxRows + 20) {
      throw new Error(`Planilha excede o limite máximo de ${LIMITS.maxRows} linhas.`);
    }
    if (worksheet.columnCount > LIMITS.maxCols) {
      throw new Error(`Planilha excede o limite máximo de ${LIMITS.maxCols} colunas.`);
    }

    let headerRowIdx = -1;
    let colBull = -1;
    let colBatch = -1;
    let colTank = -1;
    let colCanister = -1;
    let colQty = -1;
    let colSexing = -1;
    let colClient = -1;
    let colNotes = -1;
    const unsupported: string[] = [];

    const maxScan = Math.min(worksheet.rowCount, 20);
    for (let r = 1; r <= maxScan; r++) {
      const row = worksheet.getRow(r);
      const values = row.values as unknown[];
      if (!Array.isArray(values)) continue;

      const candidateUnsupported: string[] = [];
      let foundBull = -1;
      for (let c = 1; c < values.length; c++) {
        const rawHeader = String(values[c] ?? '').trim();
        const h = normalizeHeader(rawHeader);
        if (!h) continue;
        if (foundBull === -1 && (h.includes('touro') || h === 'bull')) {
          foundBull = c;
          colBull = c;
          headerRowIdx = r;
        } else if (colBatch === -1 && (h.includes('partida') || h.includes('batch'))) {
          colBatch = c;
        } else if (colTank === -1 && (h.includes('botijao') || h.includes('tank'))) {
          colTank = c;
        } else if (colCanister === -1 && (h.includes('caneca') || h.includes('canister'))) {
          colCanister = c;
        } else if (colQty === -1 && (h.includes('qtd') || h.includes('quant') || h.includes('doses'))) {
          colQty = c;
        } else if (colSexing === -1 && h.includes('sexag')) {
          colSexing = c;
        } else if (colClient === -1 && (h.includes('cliente') || h.includes('proprietario'))) {
          colClient = c;
        } else if (colNotes === -1 && (h.includes('obs') || h.includes('nota'))) {
          colNotes = c;
        } else {
          candidateUnsupported.push(rawHeader);
        }
      }
      if (foundBull !== -1) {
        unsupported.push(...candidateUnsupported);
        break;
      }
    }

    if (headerRowIdx === -1 || colBull === -1 || colBatch === -1 || colTank === -1 || colCanister === -1 || colQty === -1) {
      throw new Error('Colunas obrigatórias de sêmen não encontradas: Touro, Partida, Botijão, Caneca e Quantidade.');
    }

    const parsed: ParsedSemenRow[] = [];
    for (let r = headerRowIdx + 1; r <= worksheet.rowCount; r++) {
      const row = worksheet.getRow(r);
      const bullName = readCellText(row.getCell(colBull));
      const batchNumber = readCellText(row.getCell(colBatch));
      const tankNumber = readCellText(row.getCell(colTank));
      const canisterPosition = readCellText(row.getCell(colCanister));
      const quantity = readCellText(row.getCell(colQty));
      if (!bullName && !batchNumber && !tankNumber && !quantity) continue;

      if (parsed.length >= LIMITS.maxRows) {
        throw new Error(`Limite excedido: máximo de ${LIMITS.maxRows} registros por importação.`);
      }

      const qtyNum = Number(quantity);
      const canNum = Number(canisterPosition);
      const sexing = colSexing > 0 ? (readCellText(row.getCell(colSexing)).toLowerCase() || 'convencional') : 'convencional';

      let err: string | undefined;
      if (!bullName) err = 'Touro obrigatório';
      else if (!batchNumber) err = 'Partida obrigatória';
      else if (!tankNumber) err = 'Botijão obrigatório';
      else if (!Number.isInteger(canNum) || canNum <= 0) err = 'Caneca inválida (> 0)';
      else if (!Number.isInteger(qtyNum) || qtyNum <= 0) err = 'Quantidade inválida (> 0)';
      else if (!['convencional', 'sexado_femea', 'sexado_macho'].includes(sexing)) err = 'Sexagem inválida';

      parsed.push({
        rowNumber: r,
        bullName,
        batchNumber,
        tankNumber,
        canisterPosition,
        quantity,
        sexing,
        ownerClientName: colClient > 0 ? readCellText(row.getCell(colClient)) : '',
        notes: colNotes > 0 ? readCellText(row.getCell(colNotes)) : '',
        valid: !err,
        error: err,
      });
    }

    return { rows: parsed, unsupported };
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setErrorMsg(null);
    setImportResult(null);
    setAnimalRows([]);
    setSemenRows([]);
    setUnsupportedColumns([]);
    setFileName(file.name);
    setIsParsing(true);

    try {
      if (file.size > LIMITS.maxBytes) {
        throw new Error(`Arquivo excede o limite de 5 MB (${(file.size / 1024 / 1024).toFixed(2)} MB).`);
      }
      const arrayBuffer = await file.arrayBuffer();
      const hash = await computeFileHash(arrayBuffer);
      setFileHash(hash);

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(arrayBuffer);

      const names = workbook.worksheets.map((ws) => ws.name);
      if (names.length === 0) throw new Error('A planilha não contém nenhuma aba legível.');
      if (names.length > LIMITS.maxSheets) throw new Error(`Planilha excede o limite de ${LIMITS.maxSheets} abas.`);

      setSheetNames(names);
      const firstSheet = workbook.worksheets[0];
      setSelectedSheet(firstSheet.name);

      if (mode === 'animals') {
        const res = parseAnimalWorksheet(firstSheet);
        setAnimalRows(res.rows);
        setUnsupportedColumns(res.unsupported);
      } else {
        const res = parseSemenWorksheet(firstSheet);
        setSemenRows(res.rows);
        setUnsupportedColumns(res.unsupported);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao ler o arquivo Excel (.xlsx).');
    } finally {
      setIsParsing(false);
    }
  };

  const handleImport = async () => {
    if (!resolvedFarmId) {
      setErrorMsg('Nenhuma fazenda ativa disponível. Selecione uma fazenda no cabeçalho antes de importar.');
      return;
    }
    if (isFarmFrozen) {
      setErrorMsg('Esta fazenda está congelada e não permite importações.');
      return;
    }

    setIsImporting(true);
    setErrorMsg(null);
    setImportResult(null);

    try {
      const importKey = `${mode}:${resolvedFarmId}:${fileHash}`;
      const result =
        mode === 'animals'
          ? await importAnimalsBatch({
              farmId: resolvedFarmId,
              importKey,
              atomic: atomicMode,
              rows: animalRows.map((r) => ({
                row_number: r.rowNumber,
                tag_number: r.tagNumber,
                category_name: r.categoryName || undefined,
                breed_name: r.breedName || undefined,
                property_name: r.propertyName || undefined,
                notes: r.notes || undefined,
              })),
            })
          : await importSemenBatch({
              farmId: resolvedFarmId,
              importKey,
              atomic: atomicMode,
              rows: semenRows.map((r) => ({
                row_number: r.rowNumber,
                bull_name: r.bullName,
                batch_number: r.batchNumber,
                tank_number: r.tankNumber,
                canister_position: r.canisterPosition,
                quantity: r.quantity,
                sexing: r.sexing,
                owner_client_name: r.ownerClientName || undefined,
                notes: r.notes || undefined,
              })),
            });

      setImportResult(result);
      if (result.fatal_error) {
        setErrorMsg(result.fatal_error);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao executar importação.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleReset = () => {
    setFileName('');
    setFileHash('');
    setSheetNames([]);
    setSelectedSheet('');
    setUnsupportedColumns([]);
    setAnimalRows([]);
    setSemenRows([]);
    setErrorMsg(null);
    setImportResult(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const totalRows = mode === 'animals' ? animalRows.length : semenRows.length;
  const validCount = mode === 'animals' ? animalRows.filter((r) => r.valid).length : semenRows.filter((r) => r.valid).length;
  const invalidCount = totalRows - validCount;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-900/80 p-5 rounded-2xl border border-slate-800">
        <div>
          <p className="text-sm text-slate-400">
            Validação automática de fazenda e permissão para{' '}
            <strong className="text-slate-200">
              {farmLoading
                ? 'Carregando fazenda ativa...'
                : resolvedFarm
                ? resolvedFarm.name
                : 'nenhuma fazenda cadastrada/selecionada — selecione uma fazenda no cabeçalho'}
            </strong>
            . Limites: 5 MB • 20 abas • 2.000 linhas • 50 colunas • 500 caracteres/célula.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => {
              const rows =
                mode === 'animals'
                  ? [{ Brinco: 'BR-001', Categoria: 'Multípara', Raca: 'Nelore', Retiro: 'Sede', Observacoes: '' }]
                  : [{ Touro: 'Exemplo Touro', Partida: 'P-001', Botijao: 'BOT-01', Caneca: 1, Quantidade: 10, Sexagem: 'Convencional', Cliente: '', Observacoes: '' }];
              void import('@/lib/excelUtils').then(({ exportRowsToExcel }) =>
                exportRowsToExcel(
                  rows,
                  mode === 'animals' ? 'Modelo_Matrizes' : 'Modelo_Semen',
                  mode === 'animals' ? 'Modelo_Importacao_Matrizes.xlsx' : 'Modelo_Importacao_Semen.xlsx'
                )
              );
            }}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" /> Baixar modelo (.xlsx)
          </button>
          {fileName && (
            <button
              onClick={handleReset}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" /> Limpar
            </button>
          )}
        </div>
      </div>

      {/* Mode Switch */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => {
              setMode('animals');
              handleReset();
            }}
            className={`px-4 py-2 rounded-lg font-bold cursor-pointer ${
              mode === 'animals' ? 'bg-emerald-600 text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            Matrizes (Animais)
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('semen');
              handleReset();
            }}
            className={`px-4 py-2 rounded-lg font-bold cursor-pointer ${
              mode === 'semen' ? 'bg-emerald-600 text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            Estoque de Sêmen (Partidas)
          </button>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={atomicMode}
            onChange={(e) => setAtomicMode(e.target.checked)}
            className="rounded border-slate-700 bg-slate-900 text-emerald-500"
          />
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
          Gravação segura (se houver erro em qualquer linha, nada é gravado)
        </label>
      </div>

      {isFarmFrozen && (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          A fazenda ativa está congelada e não permite importações.
        </div>
      )}

      {errorMsg && (
        <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {errorMsg}
        </div>
      )}

      {unsupportedColumns.length > 0 && (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs space-y-1">
          <p className="font-bold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            Colunas não suportadas detectadas (não serão descartadas silenciosamente):
          </p>
          <p className="font-mono text-[11px]">{unsupportedColumns.join(', ')}</p>
        </div>
      )}

      <div className="glass-card p-8 rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 text-center space-y-4">
        <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center justify-center mx-auto">
          <FileSpreadsheet className="w-8 h-8" />
        </div>
        <div>
          <h3 className="text-lg font-bold text-white">
            {fileName || `Selecione uma planilha .xlsx (${mode === 'animals' ? 'Brinco, Categoria, Raça, Retiro, Obs' : 'Touro, Partida, Botijão, Caneca, Quantidade, Sexagem, Cliente, Obs'})`}
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            {sheetNames.length > 0
              ? `Aba analisada: ${selectedSheet} • ${totalRows} registros • Código da planilha: ${fileHash.slice(0, 12)}`
              : 'Reenviar exatamente a mesma planilha é seguro e não duplica registros ou doses.'}
          </p>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx"
          onChange={handleFileSelected}
          className="hidden"
          id="excel-import-input"
        />
        <label
          htmlFor="excel-import-input"
          className="bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold px-6 py-3 rounded-xl transition-all shadow-lg text-sm inline-flex items-center gap-2 cursor-pointer"
        >
          {isParsing ? (
            <>
              <RefreshCw className="w-4 h-4 animate-spin" /> Lendo Planilha...
            </>
          ) : (
            <>
              <Upload className="w-4 h-4" /> Escolher Arquivo .xlsx
            </>
          )}
        </label>
      </div>

      {totalRows > 0 && (
        <div className="space-y-4">
          <div className="glass-card p-6 rounded-2xl border border-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Database className="w-5 h-5 text-emerald-400" />
                Pré-visualização ({validCount} válidos • {invalidCount} com erro)
              </h3>
              <button
                onClick={handleImport}
                disabled={isImporting || totalRows === 0 || isFarmFrozen || !resolvedFarmId}
                className="bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold px-5 py-2.5 rounded-xl text-xs inline-flex items-center gap-2 cursor-pointer"
              >
                {isImporting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" /> Validando no Servidor...
                  </>
                ) : (
                  <>Executar Importação ({totalRows} linhas)</>
                )}
              </button>
            </div>

            <div className="overflow-x-auto max-h-80 border border-slate-800 rounded-xl">
              {mode === 'animals' ? (
                <table className="w-full text-left text-xs text-slate-300">
                  <thead className="bg-slate-950 text-[10px] uppercase text-slate-400 sticky top-0">
                    <tr>
                      <th className="p-2.5">Linha</th>
                      <th className="p-2.5">Brinco</th>
                      <th className="p-2.5">Categoria</th>
                      <th className="p-2.5">Raça</th>
                      <th className="p-2.5">Retiro</th>
                      <th className="p-2.5">Validação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {animalRows.slice(0, 100).map((r) => (
                      <tr key={`${r.rowNumber}-${r.tagNumber}`} className="hover:bg-slate-900/60">
                        <td className="p-2.5 font-mono text-slate-500">{r.rowNumber}</td>
                        <td className="p-2.5 font-mono font-bold text-white">{r.tagNumber}</td>
                        <td className="p-2.5">{r.categoryName || '—'}</td>
                        <td className="p-2.5">{r.breedName || '—'}</td>
                        <td className="p-2.5">{r.propertyName || '—'}</td>
                        <td className="p-2.5">
                          {r.valid ? (
                            <span className="text-emerald-400 font-semibold">OK</span>
                          ) : (
                            <span className="text-rose-400 font-semibold">{r.error}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-left text-xs text-slate-300">
                  <thead className="bg-slate-950 text-[10px] uppercase text-slate-400 sticky top-0">
                    <tr>
                      <th className="p-2.5">Linha</th>
                      <th className="p-2.5">Touro</th>
                      <th className="p-2.5">Partida</th>
                      <th className="p-2.5">Botijão/Caneca</th>
                      <th className="p-2.5">Qtd</th>
                      <th className="p-2.5">Custódia</th>
                      <th className="p-2.5">Validação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {semenRows.slice(0, 100).map((r) => (
                      <tr key={`${r.rowNumber}-${r.batchNumber}`} className="hover:bg-slate-900/60">
                        <td className="p-2.5 font-mono text-slate-500">{r.rowNumber}</td>
                        <td className="p-2.5 font-bold text-white">{r.bullName}</td>
                        <td className="p-2.5 font-mono text-amber-400">{r.batchNumber}</td>
                        <td className="p-2.5 font-mono">{r.tankNumber} / #{r.canisterPosition}</td>
                        <td className="p-2.5 font-mono">{r.quantity}</td>
                        <td className="p-2.5">{r.ownerClientName || 'Próprio'}</td>
                        <td className="p-2.5">
                          {r.valid ? (
                            <span className="text-emerald-400 font-semibold">OK</span>
                          ) : (
                            <span className="text-rose-400 font-semibold">{r.error}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {totalRows > 100 && (
              <p className="text-[11px] text-slate-500">
                Pré-visualização mostra as primeiras 100 linhas de {totalRows} registros (todas serão enviadas ao servidor).
              </p>
            )}
          </div>

          {importResult && (
            <div
              className={`glass-card p-5 rounded-2xl border space-y-2 ${
                importResult.atomic_aborted || !importResult.success
                  ? 'border-rose-500/30 bg-rose-950/15'
                  : 'border-emerald-500/30 bg-emerald-950/15'
              }`}
            >
              <div
                className={`flex items-center gap-2 font-bold text-sm ${
                  importResult.atomic_aborted || !importResult.success ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {importResult.atomic_aborted || !importResult.success ? (
                  <AlertTriangle className="w-5 h-5" />
                ) : (
                  <CheckCircle2 className="w-5 h-5" />
                )}
                <span>
                  {importResult.atomic_aborted
                    ? `Importação cancelada (nenhum registro gravado) — ${importResult.errors.length} erro(s) encontrado(s).`
                    : importResult.idempotent_replay
                    ? `Planilha já importada anteriormente (0 duplicações).`
                    : `Importação concluída: ${importResult.inserted} inserido(s), ${importResult.existing} já existente(s), ${importResult.errors.length} erro(s).`}
                </span>
              </div>
              {importResult.errors.length > 0 && (
                <ul className="text-xs text-rose-300 list-disc pl-5 space-y-1 max-h-40 overflow-y-auto">
                  {importResult.errors.slice(0, 50).map((e, idx) => (
                    <li key={idx}>
                      Linha {e.row_number}
                      {e.tag_number ? ` (${e.tag_number})` : ''}: {e.error}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
