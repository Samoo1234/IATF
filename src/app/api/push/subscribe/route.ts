import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

async function getAuthenticatedUserAndOrg() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { error: NextResponse.json({ success: false, error: 'Não autenticado.' }, { status: 401 }) };
  }

  const { data: membership, error: memberError } = await supabase
    .from('organization_members')
    .select('organization_id, status')
    .eq('user_id', user.id)
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();

  if (memberError || !membership) {
    return { error: NextResponse.json({ success: false, error: 'Organização ativa não encontrada.' }, { status: 403 }) };
  }

  return { supabase, user, organizationId: membership.organization_id as string };
}

export async function POST(request: Request) {
  const auth = await getAuthenticatedUserAndOrg();
  if ('error' in auth && auth.error) return auth.error;

  let body: {
    subscription?: {
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
    };
    deviceLabel?: string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'JSON inválido.' }, { status: 400 });
  }

  const endpoint = body.subscription?.endpoint?.trim();
  const p256dh = body.subscription?.keys?.p256dh?.trim();
  const authKey = body.subscription?.keys?.auth?.trim();

  if (!endpoint || !p256dh || !authKey) {
    return NextResponse.json(
      { success: false, error: 'Assinatura push inválida ou incompleta.' },
      { status: 400 }
    );
  }

  const { error } = await auth.supabase.from('push_subscriptions').upsert(
    {
      user_id: auth.user.id,
      organization_id: auth.organizationId,
      endpoint,
      p256dh,
      auth: authKey,
      device_label: body.deviceLabel?.slice(0, 120) || 'Dispositivo PWA',
      notify_enabled: true,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'endpoint' }
  );

  if (error) {
    console.error('push_subscriptions upsert error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}

export async function DELETE(request: Request) {
  const auth = await getAuthenticatedUserAndOrg();
  if ('error' in auth && auth.error) return auth.error;

  let endpoint: string | undefined;
  try {
    const body = (await request.json()) as { endpoint?: string };
    endpoint = body.endpoint?.trim();
  } catch {
    // Se não vier body, desativa todas as assinaturas do usuário
  }

  let query = auth.supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', auth.user.id);

  if (endpoint) {
    query = query.eq('endpoint', endpoint);
  }

  const { error } = await query;
  if (error) {
    console.error('push_subscriptions delete error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
