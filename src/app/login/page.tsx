'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { Lock, Mail, ArrowRight, RefreshCw, AlertCircle, CheckCircle2, ShieldCheck } from 'lucide-react';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const err = params.get('error');
    const mfa = params.get('mfa');
    if (mfa === 'required') {
      const supabase = createClient();
      supabase.auth.mfa.listFactors().then(({ data }) => {
        const totp = (data?.totp || []).find((f) => f.status === 'verified');
        if (totp) {
          setMfaFactorId(totp.id);
          setMfaRequired(true);
          setErrorMsg('Confirme o código de 6 dígitos do aplicativo autenticador para continuar.');
        }
      }).catch(() => {});
    }
    if (err === 'inactive') {
      setErrorMsg('Sua conta está inativa nesta organização. Contate o administrador.');
      createClient().auth.signOut().catch(() => {});
    } else if (err === 'no_membership') {
      setErrorMsg('Sua conta ainda não possui vínculo ativo com nenhuma organização. Solicite convite ao administrador.');
      createClient().auth.signOut().catch(() => {});
    } else if (err === 'auth_check_failed') {
      setErrorMsg('Não foi possível validar sua permissão de acesso. Tente entrar novamente.');
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    const supabase = createClient();

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error) {
        throw new Error('Credenciais inválidas. Verifique e-mail e senha.');
      }

      const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aalData?.nextLevel === 'aal2' && aalData?.currentLevel !== 'aal2') {
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const totp = (factors?.totp || []).find((f) => f.status === 'verified');
        if (!totp) {
          throw new Error('Segundo fator obrigatório não encontrado. Contate o responsável da conta.');
        }
        setMfaFactorId(totp.id);
        setMfaRequired(true);
        setSuccessMsg('Senha confirmada. Informe o código de 6 dígitos do seu autenticador.');
        return;
      }

      if (typeof window !== 'undefined') {
        sessionStorage.setItem('iatf_tab_session', 'active');
      }
      setSuccessMsg('Acesso autorizado! Redirecionando...');
      router.push('/');
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha na autenticação. Verifique suas credenciais.';
      setErrorMsg(message);
    } finally {
      setLoading(false);
    }
  };

  const handleMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaFactorId || mfaCode.trim().length !== 6) {
      setErrorMsg('Informe os 6 dígitos gerados pelo aplicativo autenticador.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    const supabase = createClient();
    try {
      const { data: challenge, error: chErr } = await supabase.auth.mfa.challenge({ factorId: mfaFactorId });
      if (chErr || !challenge) {
        throw new Error('Não foi possível iniciar a verificação em dois fatores.');
      }
      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId: mfaFactorId,
        challengeId: challenge.id,
        code: mfaCode.trim(),
      });
      if (verErr) {
        throw new Error('Código inválido ou expirado. Confira o autenticador e tente novamente.');
      }
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('iatf_tab_session', 'active');
      }
      setSuccessMsg('Segundo fator confirmado! Redirecionando...');
      router.push('/');
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha na verificação MFA.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[80vh] flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="w-14 h-14 rounded-2xl bg-linear-to-tr from-emerald-600 to-teal-400 flex items-center justify-center text-slate-950 font-black text-2xl shadow-xl glow-emerald mx-auto mb-4">
            IATF
          </div>
          <h1 className="text-2xl font-bold text-white tracking-tight">
            Acessar Plataforma IATF Master
          </h1>
          <p className="text-sm text-slate-400">
            Acesso restrito por convite do administrador da organização
          </p>
        </div>

        <div className="glass-card p-6 sm:p-8 rounded-3xl border border-slate-800 bg-slate-900/80 shadow-2xl space-y-6">
          {errorMsg && (
            <div role="alert" className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div role="status" className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {mfaRequired ? (
            <form onSubmit={handleMfaVerify} className="space-y-4">
              <div>
                <label htmlFor="login-mfa-code" className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">
                  Código do Autenticador (6 dígitos)
                </label>
                <input
                  id="login-mfa-code"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  autoComplete="one-time-code"
                  placeholder="000000"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-full bg-slate-950 border border-slate-700 text-slate-100 text-center text-lg font-mono tracking-[0.4em] px-4 py-3 rounded-xl focus:outline-none focus:border-emerald-500 transition-all"
                />
              </div>

              <button
                type="submit"
                disabled={loading || mfaCode.length !== 6}
                className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold py-3.5 rounded-xl transition-all shadow-lg glow-emerald text-sm flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Verificando...</span>
                  </>
                ) : (
                  <>
                    <span>Confirmar Segundo Fator</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={async () => {
                  await createClient().auth.signOut().catch(() => {});
                  setMfaRequired(false);
                  setMfaFactorId(null);
                  setMfaCode('');
                  setErrorMsg(null);
                  setSuccessMsg(null);
                }}
                className="w-full text-xs text-slate-400 hover:text-white py-2 cursor-pointer"
              >
                Voltar e entrar com outra conta
              </button>
            </form>
          ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">
                E-mail Profissional
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  id="login-email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="seu.email@fazenda.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 text-slate-100 text-sm pl-10 pr-4 py-3 rounded-xl focus:outline-none focus:border-emerald-500 transition-all"
                />
              </div>
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">
                Senha de Acesso
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  id="login-password"
                  type="password"
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 text-slate-100 text-sm pl-10 pr-4 py-3 rounded-xl focus:outline-none focus:border-emerald-500 transition-all"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold py-3.5 rounded-xl transition-all shadow-lg glow-emerald text-sm flex items-center justify-center gap-2 mt-2"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Autenticando...</span>
                </>
              ) : (
                <>
                  <span>Entrar no Sistema</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>
          )}

          <div className="pt-4 border-t border-slate-800 text-center text-xs text-slate-400 flex items-start justify-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Cadastro público fechado por segurança. Novos acessos são liberados exclusivamente por convite do administrador da organização.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
