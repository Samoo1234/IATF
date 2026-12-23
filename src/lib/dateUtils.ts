/**
 * Utilitários centralizados de data e fuso horário para o IATF Master SaaS.
 * 
 * Fuso horário operacional padrão: 'America/Cuiaba' (UTC-04:00) para a operação auditada.
 * Permite sobrescrita por fazenda (`farms.timezone`).
 * Garante que a virada de data ocorra pontualmente às 00:00 locais,
 * evitando o bug clássico de virada antecipada às 20:00/21:00 que acontece ao usar `new Date().toISOString().split('T')[0]`.
 */

export const DEFAULT_OPERATIONAL_TIMEZONE = 'America/Cuiaba';
export const TIMEZONE_BRASILIA = 'America/Sao_Paulo';

export const DEFAULT_PROTOCOL_OFFSETS = {
  d7: 7,
  d9: 9,
  ia: 11,
  dg: 44, // D0 + 44 / IA + 33
  parturitionDays: 295,
} as const;

/**
 * Retorna a data atual (ou de um objeto Date específico) formatada como 'YYYY-MM-DD'
 * considerando o fuso horário operacional (padrão: America/Cuiaba).
 * Vira apenas após as 00:00hs locais.
 */
export function getTodayDateString(
  date: Date = new Date(),
  timeZone: string = DEFAULT_OPERATIONAL_TIMEZONE
): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Converte qualquer Date para 'YYYY-MM-DD' no fuso horário especificado.
 */
export function formatDateToLocalISO(
  date: Date,
  timeZone: string = DEFAULT_OPERATIONAL_TIMEZONE
): string {
  return getTodayDateString(date, timeZone);
}

/**
 * Adiciona ou subtrai dias de uma string de data 'YYYY-MM-DD' de forma estritamente
 * de calendário (aritmética pura de dias), imune a shifts de fuso horário e horário de verão.
 */
export function addDaysToDateString(dateStr: string, days: number): string {
  if (!dateStr) return '';
  const cleanDate = dateStr.slice(0, 10);
  const [year, month, day] = cleanDate.split('-').map(Number);
  if (!year || !month || !day) return dateStr;

  const utc = new Date(Date.UTC(year, month - 1, day + days));
  return utc.toISOString().split('T')[0];
}

/**
 * Formata com segurança uma data ou string de data para o formato brasileiro 'DD/MM/YYYY'.
 * Trata strings 'YYYY-MM-DD' sem subtrair 1 dia devido ao offset UTC.
 */
export function formatDateBR(
  dateOrStr?: string | Date | null,
  timeZone: string = DEFAULT_OPERATIONAL_TIMEZONE
): string {
  if (!dateOrStr) return '-';

  if (typeof dateOrStr === 'string') {
    const trimmed = dateOrStr.trim();
    // Se for formato simples YYYY-MM-DD (sem hora), divide diretamente para evitar shift de fuso
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const [year, month, day] = trimmed.split('-');
      return `${day}/${month}/${year}`;
    }
    const parsed = new Date(trimmed);
    if (isNaN(parsed.getTime())) return '-';
    return new Intl.DateTimeFormat('pt-BR', { timeZone }).format(parsed);
  }

  if (isNaN(dateOrStr.getTime())) return '-';
  return new Intl.DateTimeFormat('pt-BR', { timeZone }).format(dateOrStr);
}

/**
 * Formata data e hora para exibição amigável em pt-BR (ex: 02/10/2026 às 15:30)
 * no fuso horário de Brasília.
 */
export function formatDateTimeBR(
  dateOrStr?: string | Date | null,
  timeZone: string = DEFAULT_OPERATIONAL_TIMEZONE
): string {
  if (!dateOrStr) return '-';
  const d = typeof dateOrStr === 'string' ? new Date(dateOrStr) : dateOrStr;
  if (isNaN(d.getTime())) return '-';

  const datePart = new Intl.DateTimeFormat('pt-BR', { timeZone }).format(d);
  const timePart = new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);

  return `${datePart} às ${timePart}`;
}

/**
 * Retorna o timestamp ISO em UTC para persistência nos campos `created_at` e `updated_at`.
 */
export function getNowISOString(): string {
  return new Date().toISOString();
}

/**
 * Calcula a diferença em dias corridos entre duas datas no formato 'YYYY-MM-DD' (dateStrB - dateStrA).
 * Positivo se dateStrB for posterior a dateStrA.
 */
export function getDaysDifference(dateStrA: string, dateStrB: string): number {
  if (!dateStrA || !dateStrB) return 0;
  const [yA, mA, dA] = dateStrA.slice(0, 10).split('-').map(Number);
  const [yB, mB, dB] = dateStrB.slice(0, 10).split('-').map(Number);
  if (!yA || !mA || !dA || !yB || !mB || !dB) return 0;
  const utcA = Date.UTC(yA, mA - 1, dA);
  const utcB = Date.UTC(yB, mB - 1, dB);
  return Math.round((utcB - utcA) / (1000 * 60 * 60 * 24));
}

/**
 * Compara dois códigos de lote priorizando o número do lote em ordem numérica crescente (1, 2, 3... 10).
 * Extrai o primeiro número do código do lote (ex: "Lote 1", "Lote 2", "lote 2 novilhas", "lote 3 - 2ª IA", "Lote-04", "Lote 10").
 */
export function compareLotCodes(
  a: string | null | undefined,
  b: string | null | undefined,
  order: 'asc' | 'desc' = 'asc'
): number {
  const codeA = (a || '').trim();
  const codeB = (b || '').trim();

  const matchA = codeA.match(/\d+/);
  const matchB = codeB.match(/\d+/);

  const numA = matchA ? parseInt(matchA[0], 10) : Infinity;
  const numB = matchB ? parseInt(matchB[0], 10) : Infinity;

  let result = 0;
  if (numA !== numB) {
    result = numA - numB;
  } else {
    result = codeA.localeCompare(codeB, 'pt-BR', { numeric: true, sensitivity: 'base' });
  }

  return order === 'asc' ? result : -result;
}

/**
 * Calcula as datas previstas do protocolo IATF a partir do D0 usando offsets explícitos
 * (padrão único: D7=D0+7, D9=D0+9, IA=D0+11, DG=D0+44 / IA+33).
 */
export function calculateProtocolDates(
  startDate: string,
  offsets?: { d7?: number; d9?: number; ia?: number; dg?: number }
): { d0: string; d7: string; d9: string; ia: string; dg: string } {
  const cleanStart = startDate.slice(0, 10);
  const d7Offset = offsets?.d7 ?? DEFAULT_PROTOCOL_OFFSETS.d7;
  const d9Offset = offsets?.d9 ?? DEFAULT_PROTOCOL_OFFSETS.d9;
  const iaOffset = offsets?.ia ?? DEFAULT_PROTOCOL_OFFSETS.ia;
  const dgOffset = offsets?.dg ?? (iaOffset + 33);
  return {
    d0: cleanStart,
    d7: addDaysToDateString(cleanStart, d7Offset),
    d9: addDaysToDateString(cleanStart, d9Offset),
    ia: addDaysToDateString(cleanStart, iaOffset),
    dg: addDaysToDateString(cleanStart, dgOffset),
  };
}

/**
 * Previsão de parto única: SOMENTE para matriz prenha com data real da IA executada + 295 dias.
 * Vazia, pendente ou sem data de IA retorna null (nunca fabrica parto fantasma).
 */
export function calculateExpectedParturition(
  iaExecutedAt: string | null | undefined,
  pregnancyStatus: string | null | undefined
): string | null {
  if (!iaExecutedAt) return null;
  const normStatus = (pregnancyStatus || '').trim().toLowerCase();
  if (normStatus !== 'prenha' && normStatus !== 'prenhe') return null;
  return addDaysToDateString(iaExecutedAt, DEFAULT_PROTOCOL_OFFSETS.parturitionDays);
}

/**
 * Formata taxa de prenhez/concepção pela definição única:
 * prenhas ÷ diagnosticadas × 100, sempre com absoluto (prenhas/diagnosticadas).
 * Sem diagnosticadas, retorna '— (0/0)' (nunca '0,0%').
 */
export function formatPregnancyRate(
  pregnant: number | null | undefined,
  diagnosed: number | null | undefined
): string {
  const p = Number(pregnant || 0);
  const d = Number(diagnosed || 0);
  if (d <= 0) return '— (0/0)';
  const pct = ((p / d) * 100).toFixed(1).replace('.', ',');
  return `${pct}% (${p}/${d})`;
}


