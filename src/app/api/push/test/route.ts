import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  configureWebPush,
  getTomorrowDateBrazil,
  buildTomorrowAlertMessage,
  webpush,
  type TomorrowEventRow,
} from '@/lib/pushServer';

export async function POST() {
  const vapid = configureWebPush();
  if (!vapid.ok) {
    return NextResponse.json({ success: false, error: vapid.error }, { status: 503 });
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ success: false, error: 'Não autenticado.' }, { status: 401 });
  }

  const { data: subs, error: subsError } = await supabase
    .from('push_subscriptions')
    .select('id, organization_id, endpoint, p256dh, auth')
    .eq('user_id', user.id)
    .eq('notify_enabled', true);

  if (subsError) {
    return NextResponse.json({ success: false, error: subsError.message }, { status: 500 });
  }

  if (!subs || subs.length === 0) {
    return NextResponse.json(
      { success: false, error: 'Nenhum dispositivo inscrito. Ative os alertas primeiro.' },
      { status: 400 }
    );
  }

  const orgId = subs[0].organization_id as string;
  const tomorrow = getTomorrowDateBrazil();

  const { data: tomorrowEvents } = await supabase
    .from('management_events')
    .select('id, organization_id, farm_id, step_code, title, planned_date, status, farms(name), iatf_lots(code, name)')
    .eq('organization_id', orgId)
    .eq('planned_date', tomorrow.iso)
    .neq('status', 'completed');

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
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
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
    return NextResponse.json(
      { success: false, error: 'Não foi possível entregar a notificação. Tente desativar e ativar novamente.' },
      { status: 500 }
    );
  }

  return NextResponse.json({ success: true, sent, eventsFound: events.length });
}
