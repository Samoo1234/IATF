'use client';

import { useState, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { LayoutDashboard, Layers, CalendarDays, Package, FileText } from 'lucide-react';
import Sidebar from '@/components/Sidebar';
import Header from '@/components/Header';
import { createClient } from '@/lib/supabase/client';
import { clearTenantCache, clearFarmsCache } from '@/lib/db';
import { setOfflineDbScope, resetOfflineDbScope } from '@/lib/offline/offlineDb';
import { FarmProvider } from '@/context/FarmContext';
import { SeasonProvider } from '@/context/SeasonContext';

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [isNavigating, setIsNavigating] = useState(false);

  // Load saved collapse preference from localStorage (v2 ensures expanded default on first load)
  useEffect(() => {
    const saved = localStorage.getItem('iatf_sidebar_collapsed_v2');
    if (saved !== null) {
      setCollapsed(saved === 'true');
    }
  }, []);

  // Client-side authentication check - executado apenas no carregamento inicial da aplicação
  useEffect(() => {
    let mounted = true;

    async function verifyAuth() {
      if (pathname === '/login') {
        if (mounted) setCheckingAuth(false);
        return;
      }

      // Modo Curral: Se estiver offline, mantém a sessão do operador sem redirecionar
      const isOffline = typeof window !== 'undefined' && !navigator.onLine;
      const hasTabSession = typeof window !== 'undefined' ? sessionStorage.getItem('iatf_tab_session') : null;
      const hasOfflineSession = typeof window !== 'undefined' ? localStorage.getItem('iatf_offline_session_active') : null;

      if (isOffline && (hasTabSession || hasOfflineSession)) {
        if (mounted) setCheckingAuth(false);
        return;
      }

      const supabase = createClient();
      try {
        const { data: { session } } = await supabase.auth.getSession();

        if (!session) {
          if (!isOffline) {
            if (typeof window !== 'undefined') {
              sessionStorage.removeItem('iatf_tab_session');
              localStorage.removeItem('iatf_offline_session_active');
            }
            resetOfflineDbScope();
            await supabase.auth.signOut();
            router.push('/login');
            return;
          }
        } else if (typeof window !== 'undefined') {
          const prevUserId = localStorage.getItem('iatf_last_user_id');
          if (prevUserId && prevUserId !== session.user.id) {
            clearTenantCache();
            clearFarmsCache();
            Object.keys(localStorage)
              .filter((k) => k.startsWith('iatf_') && k !== 'iatf_theme' && k !== 'iatf_sidebar_collapsed_v2')
              .forEach((k) => localStorage.removeItem(k));
          }
          localStorage.setItem('iatf_last_user_id', session.user.id);
          const currentOrgId = localStorage.getItem('iatf_current_org_id');
          setOfflineDbScope(session.user.id, currentOrgId);
          sessionStorage.setItem('iatf_tab_session', 'active');
          localStorage.setItem('iatf_offline_session_active', 'true');
        }
      } catch (err) {
        // Se falhou por erro de rede ao checar sessão, permite prosseguir se offline
        if (isOffline && (hasTabSession || hasOfflineSession)) {
          if (mounted) setCheckingAuth(false);
          return;
        }
        console.warn('[AppShell] Erro de rede ao verificar sessão:', err);
      }

      if (mounted) setCheckingAuth(false);
    }

    verifyAuth();
    return () => {
      mounted = false;
    };
  }, [pathname, router]);

  // Sincronização de logout entre abas via BroadcastChannel
  useEffect(() => {
    if (typeof window === 'undefined' || !('BroadcastChannel' in window)) return;
    const bc = new BroadcastChannel('iatf_auth');
    bc.onmessage = (event) => {
      if (event.data?.type === 'LOGOUT') {
        sessionStorage.removeItem('iatf_tab_session');
        router.push('/login');
      }
    };
    return () => bc.close();
  }, [router]);

  // Efeito de transição rápida visual ao mudar de rota
  useEffect(() => {
    setIsNavigating(true);
    const t = setTimeout(() => setIsNavigating(false), 200);
    return () => clearTimeout(t);
  }, [pathname]);

  const handleToggleCollapse = () => {
    setCollapsed(prev => {
      const next = !prev;
      localStorage.setItem('iatf_sidebar_collapsed_v2', String(next));
      return next;
    });
  };

  // If on login page, don't show sidebar/header
  if (pathname === '/login') {
    return <>{children}</>;
  }

  // While checking auth on initial render of protected pages
  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-linear-to-tr from-emerald-600 to-teal-400 flex items-center justify-center text-slate-950 font-black text-xl shadow-xl glow-emerald animate-pulse">
            IATF
          </div>
          <p className="text-xs text-slate-400 font-medium">Validando sessão...</p>
        </div>
      </div>
    );
  }

  return (
    <FarmProvider>
      <SeasonProvider>
        <div className="min-h-screen bg-slate-950 text-slate-100 flex relative">
          {/* Top Navigation Progress Bar */}
          {isNavigating && (
            <div className="fixed top-0 left-0 right-0 z-50 h-0.75 bg-linear-to-r from-emerald-500 via-teal-400 to-emerald-300 animate-pulse shadow-sm shadow-emerald-400/50" />
          )}

          {/* Sidebar Component */}
          <Sidebar
            collapsed={collapsed}
            onToggleCollapse={handleToggleCollapse}
            mobileOpen={mobileOpen}
            onCloseMobile={() => setMobileOpen(false)}
          />

          {/* Main Content Area */}
          <div
            className={`flex-1 flex flex-col min-w-0 transition-all duration-300 ease-in-out ${
              collapsed ? 'md:ml-20' : 'md:ml-64'
            }`}
          >
            {/* Top Header */}
            <Header
              collapsed={collapsed}
              onOpenMobileMenu={() => setMobileOpen(true)}
            />

            {/* Dynamic Page Content */}
            <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-24 md:pb-8 max-w-[1600px] w-full mx-auto">
              {children}
            </main>
          </div>

          {/* Barra de navegação inferior no mobile com rótulos */}
          <nav
            aria-label="Navegação principal mobile"
            className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-slate-950/95 backdrop-blur-xl border-t border-slate-800 px-1 py-1.5 grid grid-cols-5 gap-1 print:hidden"
          >
            {[
              { href: '/', label: 'Início', icon: LayoutDashboard },
              { href: '/lots', label: 'Lotes', icon: Layers },
              { href: '/agenda', label: 'Agenda', icon: CalendarDays },
              { href: '/estoque-semen', label: 'Estoque', icon: Package },
              { href: '/reports', label: 'Relatórios', icon: FileText },
            ].map(({ href, label, icon: Icon }) => {
              const active = pathname === href || (href !== '/' && pathname.startsWith(href));
              return (
                <Link
                  key={href}
                  href={href}
                  className={`flex flex-col items-center justify-center py-1 px-0.5 rounded-xl text-[10px] font-semibold transition-colors ${
                    active
                      ? 'text-emerald-400 bg-emerald-500/10'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-4 h-4 mb-0.5 shrink-0" />
                  <span className="truncate max-w-full">{label}</span>
                </Link>
              );
            })}
          </nav>
        </div>
      </SeasonProvider>
    </FarmProvider>
  );
}
