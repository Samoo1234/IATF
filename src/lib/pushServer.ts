import * as webpush from 'web-push';

export interface TomorrowEventRow {
  id: string;
  organization_id: string;
  farm_id: string | null;
  step_code: string;
  title: string | null;
  planned_date: string;
  status: string;
  farms?: { name: string } | { name: string }[] | null;
  iatf_lots?: { code: string; name?: string | null } | { code: string; name?: string | null }[] | null;
}

export function configureWebPush(): { ok: boolean; error?: string } {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;

  if (!publicKey || !privateKey) {
    return {
      ok: false,
      error: 'Chaves VAPID não configuradas (NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).',
    };
  }

  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:suporte@iatfmaster.com.br',
    publicKey,
    privateKey
  );

  return { ok: true };
}

/**
 * Retorna a data de amanhã (YYYY-MM-DD) e formatada (DD/MM) no fuso de Brasília (America/Sao_Paulo).
 */
export function getTomorrowDateBrazil(): { iso: string; br: string } {
  const now = new Date();
  // Formata a data de hoje em America/Sao_Paulo como YYYY-MM-DD
  const todayBrIso = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

  const [y, m, d] = todayBrIso.split('-').map(Number);
  const tomorrowUtc = new Date(Date.UTC(y, m - 1, d + 1));
  const ty = tomorrowUtc.getUTCFullYear();
  const tm = String(tomorrowUtc.getUTCMonth() + 1).padStart(2, '0');
  const td = String(tomorrowUtc.getUTCDate()).padStart(2, '0');

  return {
    iso: `${ty}-${tm}-${td}`,
    br: `${td}/${tm}`,
  };
}

function unwrapRelation<T>(rel: T | T[] | null | undefined): T | null {
  if (!rel) return null;
  return Array.isArray(rel) ? (rel[0] ?? null) : rel;
}

/**
 * Monta título e corpo conciso da notificação agrupando manejos por fazenda.
 */
export function buildTomorrowAlertMessage(
  events: TomorrowEventRow[],
  tomorrowBr: string
): { title: string; body: string } {
  const byFarm = new Map<string, string[]>();

  for (const ev of events) {
    const farmObj = unwrapRelation(ev.farms);
    const lotObj = unwrapRelation(ev.iatf_lots);
    const farmName = farmObj?.name?.trim() || 'Fazenda';
    const step = (ev.step_code || ev.title || 'Manejo').toUpperCase();
    const lotLabel = lotObj?.code ? `${step} (${lotObj.code})` : step;

    const list = byFarm.get(farmName) || [];
    if (!list.includes(lotLabel)) {
      list.push(lotLabel);
    }
    byFarm.set(farmName, list);
  }

  const farmSummaries: string[] = [];
  for (const [farmName, items] of byFarm.entries()) {
    const preview = items.slice(0, 3).join(', ');
    const extra = items.length > 3 ? ` +${items.length - 3}` : '';
    farmSummaries.push(`${farmName}: ${preview}${extra}`);
  }

  const totalCount = events.length;
  const title = `Manejos de Amanhã (${tomorrowBr}) — ${totalCount} ${totalCount === 1 ? 'manejo' : 'manejos'}`;
  const body = `Amanhã você tem manejo em ${farmSummaries.join(' • ')}`;

  return { title, body };
}

export { webpush };
