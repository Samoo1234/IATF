import { createClient } from '@/lib/supabase/server';
import {
  configureWebPush,
  getTomorrowDateBrazil,
  buildTomorrowAlertMessage,
  webpush,
  type TomorrowEventRow,
} from '@/lib/pushServer';
import { checkRateLimit, jsonNoStore, validatePushEndpoint } from '@/lib/apiSecurity';

export async function POST() {
  const vapid = configureWebPush();
  if (!vapid.ok) {
    return jsonNoStore({ success: false, error: 'Serviço de push indisponível.' }, { status: 503 });
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return jsonNoStore({ success: false, error: 'Não autenticado.' }, { status: 401 });
  }

  const rl = checkRateLimit(`push-test:${user.id}`, 5, 60_000);
  if (!rl.allowed) {
    return jsonNoStore(
      { success: false, error: 'Aguarde antes de enviar outro alerta de teste.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const { data: membership, error: memberErr } = await supabase
    .from('organization_members')
    .select('organization_id, status')
    .eq('user_id', user.id)
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();

  if (memberErr || !membership) {
    return jsonNoStore({ success: false, error: 'Organização ativa não encontrada.' }, { status: 403 });
  }

  const orgId = membership.organization_id as string;

  const { data: subs, error: subsError } = await supabase
    .from('push_subscriptions')
    .select('id, organization_id, endpoint, p256dh, auth')
    .eq('user_id', user.id)
    .eq('organization_id', orgId)
    .eq('notify_enabled', true);

  if (subsError) {
    console.error('push test subs error:', subsError);
    return jsonNoStore({ success: false, error: 'Erro ao consultar dispositivos inscritos.' }, { status: 500 });
  }

  if (!subs || subs.length === 0) {
    return jsonNoStore(
      { success: false, error: 'Nenhum dispositivo inscrito. Ative os alertas primeiro.' },
      { status: 400 }
    );
  }

  const tomorrow = getTomorrowDateBrazil();

  const { data: tomorrowEvents } = await supabase
    .from('management_events')
    .select('id, organization_id, farm_id, step_code, title, planned_date, status, farms(name), iatf_lots(code, name)')
    .eq('organization_id', orgId)
    .eq('planned_date', tomorrow.iso)
    .not('status', 'in', '(completed,concluido,cancelado)');

  const events = (tomorrowEvents || []) as unknown as TomorrowEventRow[];
  const message =
    events.length > 0
      ? buildTomorrowAlertMessage(events, tomorrow.br)
      : {
          title: 'IATF Master — Alertas Ativos!',
          body: `Tudo certo! Nenhum manejo pendente para amanhã (${tomorrow.br}). Você será avisado na véspera sempre que houver manejos.`,
        };

  let sent = 0;
  const expiredIds: string[] = [];

  for (const sub of subs) {
    const endpointCheck = validatePushEndpoint(sub.endpoint);
    if (!endpointCheck.ok) {
      expiredIds.push(sub.id);
      continue;
    }

    try {
      await webpush.sendNotification(
        {
          endpoint: endpointCheck.url,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        JSON.stringify({
          title: message.title,
          body: message.body,
          url: '/agenda',
          tag: `iatf-agenda-test-${tomorrow.iso}`,
        })
      );
      sent += 1;
    } catch (err: unknown) {
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        expiredIds.push(sub.id);
      } else {
        console.error('Erro ao enviar push de teste:', err);
      }
    }
  }

  if (expiredIds.length > 0) {
    await supabase.from('push_subscriptions').delete().in('id', expiredIds);
  }

  if (sent === 0) {
    return jsonNoStore(
      { success: false, error: 'Não foi possível entregar a notificação.' },
      { status: 500 }
    );
  }

  return jsonNoStore({ success: true, sent, eventsFound: events.length });
}
