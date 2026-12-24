import { createClient as createAdminClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { checkRateLimit, jsonNoStore, parseJsonWithLimit } from '@/lib/apiSecurity';
import { evaluateAdminMfaAccess } from '@/lib/adminMfaGuard';

const ALLOWED_ROLES = new Set(['admin', 'veterinarian', 'operator', 'viewer']);

async function requireActiveAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { error: jsonNoStore({ success: false, error: 'Não autenticado.' }, { status: 401 }) };
  }

  const rl = checkRateLimit(`team:${user.id}`, 30, 60_000);
  if (!rl.allowed) {
    return {
      error: jsonNoStore(
        { success: false, error: 'Limite de requisições excedido. Tente novamente em instantes.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
      ),
    };
  }

  const { data: membership, error: memberError } = await supabase
    .from('organization_members')
    .select('id, organization_id, role, status')
    .eq('user_id', user.id)
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();

  if (memberError || !membership) {
    return { error: jsonNoStore({ success: false, error: 'Organização ativa não encontrada.' }, { status: 403 }) };
  }

  if (membership.role !== 'admin') {
    return {
      error: jsonNoStore(
        { success: false, error: 'Apenas administradores ativos podem gerenciar a equipe.' },
        { status: 403 }
      ),
    };
  }

  const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  const mfaCheck = evaluateAdminMfaAccess({
    currentLevel: aalData?.currentLevel,
    nextLevel: aalData?.nextLevel,
    enforceAlways: process.env.ENFORCE_ADMIN_MFA === 'true',
  });

  if (!mfaCheck.allowed) {
    return {
      error: jsonNoStore(
        {
          success: false,
          mfaRequired: true,
          error: mfaCheck.reason || 'Autenticação em dois fatores (MFA/aal2) obrigatória.',
        },
        { status: 403 }
      ),
    };
  }

  return { supabase, user, membership };
}

export async function POST(request: Request) {
  const auth = await requireActiveAdmin();
  if ('error' in auth && auth.error) return auth.error;

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

  if (!serviceRoleKey || !supabaseUrl) {
    return jsonNoStore(
      { success: false, error: 'Serviço administrativo indisponível no servidor.' },
      { status: 503 }
    );
  }

  const parsed = await parseJsonWithLimit<{ name?: string; email?: string; role?: string }>(request, 16_384);
  if (!parsed.ok) return parsed.response;

  const name = (parsed.data.name || '').trim();
  const email = (parsed.data.email || '').trim().toLowerCase();
  const role = (parsed.data.role || 'operator').trim();

  if (!name || name.length > 120 || !email || email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonNoStore({ success: false, error: 'Nome e e-mail válido são obrigatórios.' }, { status: 400 });
  }

  if (!ALLOWED_ROLES.has(role)) {
    return jsonNoStore({ success: false, error: 'Papel inválido.' }, { status: 400 });
  }

  const admin = createAdminClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || undefined;
  const redirectTo = appUrl ? `${appUrl.replace(/\/$/, '')}/login` : undefined;

  // Fluxo por convite: administrador nunca define nem conhece a senha do colaborador
  const { data: invited, error: inviteErr } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { name, display_name: name, skip_onboarding: true },
    ...(redirectTo ? { redirectTo } : {}),
  });

  if (inviteErr || !invited?.user) {
    const isDuplicate =
      inviteErr?.message?.toLowerCase().includes('already') ||
      inviteErr?.message?.toLowerCase().includes('registered');
    return jsonNoStore(
      {
        success: false,
        error: isDuplicate
          ? 'Já existe uma conta cadastrada com este e-mail.'
          : 'Não foi possível enviar o convite agora.',
      },
      { status: isDuplicate ? 409 : 500 }
    );
  }

  const { error: linkErr } = await admin.from('organization_members').upsert(
    {
      organization_id: auth.membership.organization_id,
      user_id: invited.user.id,
      role,
      display_name: name,
      email,
      status: 'active',
    },
    { onConflict: 'organization_id,user_id' }
  );

  if (linkErr) {
    await admin.auth.admin.deleteUser(invited.user.id).catch(() => {});
    return jsonNoStore(
      { success: false, error: 'Falha ao vincular colaborador à organização.' },
      { status: 500 }
    );
  }

  return jsonNoStore({ success: true, user_id: invited.user.id, invited: true }, { status: 201 });
}

export async function PATCH(request: Request) {
  const auth = await requireActiveAdmin();
  if ('error' in auth && auth.error) return auth.error;

  const parsed = await parseJsonWithLimit<{ memberId?: string; role?: string; status?: 'active' | 'inactive' }>(
    request,
    16_384
  );
  if (!parsed.ok) return parsed.response;

  const memberId = (parsed.data.memberId || '').trim();
  if (!memberId) {
    return jsonNoStore({ success: false, error: 'memberId é obrigatório.' }, { status: 400 });
  }

  const updatePayload: Record<string, string> = {};
  if (parsed.data.role !== undefined) {
    if (!ALLOWED_ROLES.has(parsed.data.role)) {
      return jsonNoStore({ success: false, error: 'Papel inválido.' }, { status: 400 });
    }
    updatePayload.role = parsed.data.role;
  }
  if (parsed.data.status !== undefined) {
    if (parsed.data.status !== 'active' && parsed.data.status !== 'inactive') {
      return jsonNoStore({ success: false, error: 'Status inválido.' }, { status: 400 });
    }
    updatePayload.status = parsed.data.status;
  }

  if (Object.keys(updatePayload).length === 0) {
    return jsonNoStore({ success: false, error: 'Nenhuma alteração informada.' }, { status: 400 });
  }

  // Busca membro alvo na própria organização
  const { data: targetMember } = await auth.supabase
    .from('organization_members')
    .select('id, user_id, role, status')
    .eq('id', memberId)
    .eq('organization_id', auth.membership.organization_id)
    .maybeSingle();

  if (!targetMember) {
    return jsonNoStore({ success: false, error: 'Membro não encontrado nesta organização.' }, { status: 404 });
  }

  // Impede rebaixar ou inativar o último administrador ativo (próprio ou qualquer outro)
  if (
    targetMember.role === 'admin' &&
    targetMember.status === 'active' &&
    (updatePayload.status === 'inactive' || (updatePayload.role && updatePayload.role !== 'admin'))
  ) {
    const { count } = await auth.supabase
      .from('organization_members')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', auth.membership.organization_id)
      .eq('role', 'admin')
      .eq('status', 'active');

    if ((count ?? 0) <= 1) {
      return jsonNoStore(
        { success: false, error: 'Não é possível remover ou inativar o último administrador ativo da organização.' },
        { status: 400 }
      );
    }
  }

  const { error } = await auth.supabase
    .from('organization_members')
    .update(updatePayload)
    .eq('id', memberId)
    .eq('organization_id', auth.membership.organization_id);

  if (error) {
    return jsonNoStore({ success: false, error: 'Não foi possível atualizar o membro.' }, { status: 400 });
  }

  // Ao inativar: revoga sessões globais e remove assinaturas push
  if (updatePayload.status === 'inactive') {
    await auth.supabase
      .from('push_subscriptions')
      .delete()
      .eq('user_id', targetMember.user_id)
      .eq('organization_id', auth.membership.organization_id);

    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (serviceRoleKey && supabaseUrl) {
      const admin = createAdminClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      await admin.auth.admin.signOut(targetMember.user_id, 'global').catch(() => {});
    }
  }

  return jsonNoStore({ success: true });
}
