import { NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import {
  configureWebPush,
  getTomorrowDateBrazil,
  buildTomorrowAlertMessage,
  webpush,
  type TomorrowEventRow,
} from '@/lib/pushServer';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization');

  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ success: false, error: 'Não autorizado.' }, { status: 401 });
  }

  const vapid = configureWebPush();
  if (!vapid.ok) {
    return NextResponse.json({ success: false, error: vapid.error }, { status: 503 });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return NextResponse.json(
      { success: false, error: 'SUPABASE_SERVICE_ROLE_KEY ou NEXT_PUBLIC_SUPABASE_URL ausente.' },
      { status: 503 }
    );
  }

  const admin = createAdminClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const tomorrow = getTomorrowDateBrazil();

  const { data: rawEvents, error: eventsError } = await admin
    .from('management_events')
    .select('id, organization_id, farm_id, step_code, title, planned_date, status, farms(name), iatf_lots(code, name)')
    .eq('planned_date', tomorrow.iso)
    .neq('status', 'completed');

  if (eventsError) {
    console.error('Cron agenda-alerts events error:', eventsError);
    return NextResponse.json({ success: false, error: eventsError.message }, { status: 500 });
  }

  const events = (rawEvents || []) as unknown as TomorrowEventRow[];
  if (events.length === 0) {
    return NextResponse.json({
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
  const { data: subs, error: subsError } = await admin
    .from('push_subscriptions')
    .select('id, organization_id, endpoint, p256dh, auth, last_notified_date')
    .in('organization_id', orgIds)
    .eq('notify_enabled', true);

  if (subsError) {
    console.error('Cron agenda-alerts subs error:', subsError);
    return NextResponse.json({ success: false, error: subsError.message }, { status: 500 });
  }

  let notificationsSent = 0;
  const notifiedIds: string[] = [];
  const expiredIds: string[] = [];
  const notifiedOrgs = new Set<string>();

  for (const sub of subs || []) {
    if (sub.last_notified_date === tomorrow.iso) {
      continue;
    }

    const orgEvents = eventsByOrg.get(sub.organization_id) || [];
    if (orgEvents.length === 0) continue;

    const { title, body } = buildTomorrowAlertMessage(orgEvents, tomorrow.br);

    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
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

  if (notifiedIds.length > 0) {
    await admin
      .from('push_subscriptions')
      .update({ last_notified_date: tomorrow.iso, updated_at: new Date().toISOString() })
      .in('id', notifiedIds);
  }

  if (expiredIds.length > 0) {
    await admin.from('push_subscriptions').delete().in('id', expiredIds);
  }

  return NextResponse.json({
    success: true,
    tomorrow: tomorrow.iso,
    eventsTotal: events.length,
    organizationsNotified: notifiedOrgs.size,
    notificationsSent,
    expiredCleaned: expiredIds.length,
  });
}
