import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Bypass para arquivos públicos essenciais do PWA (Service Worker, Manifest e Ícones)
  if (
    pathname === '/manifest.json' ||
    pathname === '/sw.js' ||
    pathname.startsWith('/icons/') ||
    pathname === '/favicon.ico'
  ) {
    return NextResponse.next();
  }

  // Rotas de API fazem sua própria autenticação/autorização retornando JSON 401/403
  if (pathname.startsWith('/api/')) {
    return NextResponse.next();
  }

  const isLoginPage = pathname === '/login' || pathname.startsWith('/login/');
  const isAuthCallback = pathname.startsWith('/auth');

  const allCookies = request.cookies.getAll();
  const hasAuthCookie = allCookies.some(
    (c) => c.name.startsWith('sb-') && c.name.includes('-auth-token')
  );

  // Se não tem cookie do Supabase e tenta acessar rota protegida, redireciona instantaneamente
  if (!hasAuthCookie && !isLoginPage && !isAuthCallback) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  // Se está na tela de login sem cookie, deixa passar imediatamente
  if (!hasAuthCookie && isLoginPage) {
    return NextResponse.next();
  }

  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co',
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-anon-key',
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(
          cookiesToSet: Array<{
            name: string;
            value: string;
            options?: Parameters<typeof supabaseResponse.cookies.set>[2];
          }>
        ) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) => {
            const isDeleting =
              options?.maxAge === 0 ||
              (options?.maxAge !== undefined && options.maxAge <= 0) ||
              !value;
            supabaseResponse.cookies.set(name, value, {
              ...options,
              ...(isDeleting ? { maxAge: 0 } : { maxAge: undefined }),
            });
          });
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Redirecionar usuário não autenticado para /login
  if (!user && !isLoginPage && !isAuthCallback) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    const redirectResponse = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      redirectResponse.cookies.set(cookie.name, cookie.value, cookie);
    });
    return redirectResponse;
  }

  // Verificação server-side de membership ativa e RBAC (fail-closed em TODAS as rotas de negócio)
  if (user && !isLoginPage && !isAuthCallback) {
    try {
      const { data: memberships, error: membershipErr } = await supabase
        .from('organization_members')
        .select('role, status')
        .eq('user_id', user.id)
        .order('created_at', { ascending: true });

      if (membershipErr) {
        const url = request.nextUrl.clone();
        url.pathname = '/login';
        url.searchParams.set('error', 'auth_check_failed');
        return NextResponse.redirect(url);
      }

      const activeMember = (memberships || []).find((m) => m.status === 'active');
      const hasAnyMembership = (memberships || []).length > 0;

      if (!activeMember) {
        const url = request.nextUrl.clone();
        url.pathname = '/login';
        url.searchParams.set('error', hasAnyMembership ? 'inactive' : 'no_membership');
        return NextResponse.redirect(url);
      }

      if (pathname.startsWith('/team') && activeMember.role !== 'admin') {
        const url = request.nextUrl.clone();
        url.pathname = '/';
        url.searchParams.set('error', 'forbidden');
        return NextResponse.redirect(url);
      }

      // Admin com MFA TOTP configurado precisa concluir segundo fator (aal2)
      if (activeMember.role === 'admin') {
        const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aalData?.nextLevel === 'aal2' && aalData?.currentLevel !== 'aal2') {
          const url = request.nextUrl.clone();
          url.pathname = '/login';
          url.searchParams.set('mfa', 'required');
          return NextResponse.redirect(url);
        }
      }
    } catch {
      const url = request.nextUrl.clone();
      url.pathname = '/login';
      url.searchParams.set('error', 'auth_check_failed');
      return NextResponse.redirect(url);
    }
  }

  // Redirecionar usuário já autenticado tentando acessar /login para a página inicial
  const loginErrorParam = request.nextUrl.searchParams.get('error');
  const mfaParam = request.nextUrl.searchParams.get('mfa');
  if (
    user &&
    isLoginPage &&
    mfaParam !== 'required' &&
    !['inactive', 'no_membership', 'auth_check_failed'].includes(loginErrorParam || '')
  ) {
    const url = request.nextUrl.clone();
    url.pathname = '/';
    const redirectResponse = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      redirectResponse.cookies.set(cookie.name, cookie.value, cookie);
    });
    return redirectResponse;
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public asset extensions
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|csv|docx?|xlsx?|zip|webmanifest)$).*)',
  ],
};
