import { createClient } from '@/lib/supabase/server';
import { checkRateLimit, jsonNoStore, parseJsonWithLimit, validatePushEndpoint } from '@/lib/apiSecurity';

async function getAuthenticatedUserAndOrg() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { error: jsonNoStore({ success: false, error: 'Não autenticado.' }, { status: 401 }) };
  }

  const rl = checkRateLimit(`push-sub:${user.id}`, 20, 60_000);
  if (!rl.allowed) {
    return {
      error: jsonNoStore(
        { success: false, error: 'Limite de requisições excedido.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
      ),
    };
  }

  const { data: membership, error: memberError } = await supabase
    .from('organization_members')
    .select('organization_id, status')
    .eq('user_id', user.id)
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();

  if (memberError || !membership) {
    return { error: jsonNoStore({ success: false, error: 'Organização ativa não encontrada.' }, { status: 403 }) };
  }

  return { supabase, user, organizationId: membership.organization_id as string };
}

export async function POST(request: Request) {
  const auth = await getAuthenticatedUserAndOrg();
  if ('error' in auth && auth.error) return auth.error;

  const parsed = await parseJsonWithLimit<{
    subscription?: {
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
    };
    deviceLabel?: string;
  }>(request, 8_192);
  if (!parsed.ok) return parsed.response;

  const endpointCheck = validatePushEndpoint(parsed.data.subscription?.endpoint);
  if (!endpointCheck.ok) {
    return jsonNoStore({ success: false, error: endpointCheck.error }, { status: 400 });
  }

  const p256dh = (parsed.data.subscription?.keys?.p256dh || '').trim();
  const authKey = (parsed.data.subscription?.keys?.auth || '').trim();
  if (!p256dh || !authKey || p256dh.length > 300 || authKey.length > 100) {
    return jsonNoStore({ success: false, error: 'Chaves de assinatura push inválidas.' }, { status: 400 });
  }

  const { error } = await auth.supabase.from('push_subscriptions').upsert(
    {
      user_id: auth.user.id,
      organization_id: auth.organizationId,
      endpoint: endpointCheck.url,
      p256dh,
      auth: authKey,
      device_label: (parsed.data.deviceLabel || 'Dispositivo PWA').slice(0, 120),
      notify_enabled: true,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'endpoint' }
  );

  if (error) {
    console.error('push_subscriptions upsert error:', error);
    return jsonNoStore({ success: false, error: 'Não foi possível registrar a assinatura de notificações.' }, { status: 500 });
  }

  return jsonNoStore({ success: true });
}

export async function DELETE(request: Request) {
  const auth = await getAuthenticatedUserAndOrg();
  if ('error' in auth && auth.error) return auth.error;

  let endpoint: string | undefined;
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 0) {
    const parsed = await parseJsonWithLimit<{ endpoint?: string }>(request, 4_096);
    if (!parsed.ok) return parsed.response;
    endpoint = parsed.data.endpoint?.trim();
  }

  let query = auth.supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', auth.user.id)
    .eq('organization_id', auth.organizationId);

  if (endpoint) {
    query = query.eq('endpoint', endpoint);
  }

  const { error } = await query;
  if (error) {
    console.error('push_subscriptions delete error:', error);
    return jsonNoStore({ success: false, error: 'Não foi possível remover a assinatura.' }, { status: 500 });
  }

  return jsonNoStore({ success: true });
}
