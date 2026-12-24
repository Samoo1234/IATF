import { createClient as createAdminClient } from '@supabase/supabase-js';
import {
  configureWebPush,
  getTomorrowDateBrazil,
  buildTomorrowAlertMessage,
  webpush,
  type TomorrowEventRow,
} from '@/lib/pushServer';
import { jsonNoStore, timingSafeSecretEqual, validatePushEndpoint } from '@/lib/apiSecurity';

export const dynamic = 'force-dynamic';

let cronInFlight = false;

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';

  if (!timingSafeSecretEqual(bearerToken, cronSecret)) {
    return jsonNoStore({ success: false, error: 'Não autorizado.' }, { status: 401 });
  }

  if (cronInFlight) {
    return jsonNoStore({ success: false, error: 'Execução anterior ainda em andamento.' }, { status: 409 });
  }

  const vapid = configureWebPush();
  if (!vapid.ok) {
    return jsonNoStore({ success: false, error: 'Serviço de push indisponível.' }, { status: 503 });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonNoStore({ success: false, error: 'Configuração de servidor ausente.' }, { status: 503 });
  }

  cronInFlight = true;
  try {
    const admin = createAdminClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const tomorrow = getTomorrowDateBrazil();
    const pageSize = 500;

    // Paginação completa de eventos pendentes de amanhã (status único: exclui concluido/completed/cancelado)
    const events: TomorrowEventRow[] = [];
    for (let from = 0; ; from += pageSize) {
      const { data: rawEvents, error: eventsError } = await admin
        .from('management_events')
        .select('id, organization_id, farm_id, step_code, title, planned_date, status, farms(name), iatf_lots(code, name)')
        .eq('planned_date', tomorrow.iso)
        .not('status', 'in', '(completed,concluido,cancelado)')
        .range(from, from + pageSize - 1);

      if (eventsError) {
        console.error('Cron agenda-alerts events error:', eventsError);
        return jsonNoStore({ success: false, error: 'Erro ao consultar eventos da agenda.' }, { status: 500 });
      }
      const chunk = (rawEvents || []) as unknown as TomorrowEventRow[];
      events.push(...chunk);
      if (chunk.length < pageSize) break;
    }

    if (events.length === 0) {
      return jsonNoStore({
        success: true,
        tomorrow: tomorrow.iso,
        organizationsNotified: 0,
        notificationsSent: 0,
      });
    }

    const eventsByOrg = new Map<string, TomorrowEventRow[]>();
    for (const ev of events) {
      if (!ev.organization_id) continue;
      const list = eventsByOrg.get(ev.organization_id) || [];
      list.push(ev);
      eventsByOrg.set(ev.organization_id, list);
    }

    const orgIds = Array.from(eventsByOrg.keys());

    // Carrega membros ativos para nunca enviar push a usuário inativado
    const activeMemberKeys = new Set<string>();
    for (let from = 0; ; from += pageSize) {
      const { data: members, error: memErr } = await admin
        .from('organization_members')
        .select('organization_id, user_id')
        .in('organization_id', orgIds)
        .eq('status', 'active')
        .range(from, from + pageSize - 1);
      if (memErr) {
        console.error('Cron agenda-alerts members error:', memErr);
        return jsonNoStore({ success: false, error: 'Erro ao validar membros ativos.' }, { status: 500 });
      }
      const chunk = members || [];
      for (const m of chunk) {
        activeMemberKeys.add(`${m.organization_id}:${m.user_id}`);
      }
      if (chunk.length < pageSize) break;
    }

    let notificationsSent = 0;
    const notifiedIds: string[] = [];
    const expiredIds: string[] = [];
    const notifiedOrgs = new Set<string>();

    for (let from = 0; ; from += pageSize) {
      const { data: subs, error: subsError } = await admin
        .from('push_subscriptions')
        .select('id, organization_id, user_id, endpoint, p256dh, auth, last_notified_date')
        .in('organization_id', orgIds)
        .eq('notify_enabled', true)
        .range(from, from + pageSize - 1);

      if (subsError) {
        console.error('Cron agenda-alerts subs error:', subsError);
        return jsonNoStore({ success: false, error: 'Erro ao consultar assinaturas.' }, { status: 500 });
      }

      const chunk = subs || [];
      for (const sub of chunk) {
        if (!activeMemberKeys.has(`${sub.organization_id}:${sub.user_id}`)) {
          expiredIds.push(sub.id);
          continue;
        }
        if (sub.last_notified_date === tomorrow.iso) {
          continue;
        }
        const endpointCheck = validatePushEndpoint(sub.endpoint);
        if (!endpointCheck.ok) {
          expiredIds.push(sub.id);
          continue;
        }

        const orgEvents = eventsByOrg.get(sub.organization_id) || [];
        if (orgEvents.length === 0) continue;

        const { title, body } = buildTomorrowAlertMessage(orgEvents, tomorrow.br);

        try {
          await webpush.sendNotification(
            {
              endpoint: endpointCheck.url,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            JSON.stringify({
              title,
              body,
              url: '/agenda',
              tag: `iatf-agenda-${tomorrow.iso}`,
            })
          );
          notificationsSent += 1;
          notifiedIds.push(sub.id);
          notifiedOrgs.add(sub.organization_id);
        } catch (err: unknown) {
          const statusCode = (err as { statusCode?: number })?.statusCode;
          if (statusCode === 404 || statusCode === 410) {
            expiredIds.push(sub.id);
          } else {
            console.error(`Cron push failed for sub ${sub.id}:`, err);
          }
        }
      }

      if (chunk.length < pageSize) break;
    }

    if (notifiedIds.length > 0) {
      await admin
        .from('push_subscriptions')
        .update({ last_notified_date: tomorrow.iso, updated_at: new Date().toISOString() })
        .in('id', notifiedIds);
    }

    if (expiredIds.length > 0) {
      await admin.from('push_subscriptions').delete().in('id', expiredIds);
    }

    return jsonNoStore({
      success: true,
      tomorrow: tomorrow.iso,
      eventsTotal: events.length,
      organizationsNotified: notifiedOrgs.size,
      notificationsSent,
      expiredCleaned: expiredIds.length,
    });
  } finally {
    cronInFlight = false;
  }
}
