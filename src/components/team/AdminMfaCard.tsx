'use client';

import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, KeyRound, RefreshCw, AlertTriangle, CheckCircle2, Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

export default function AdminMfaCard() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [currentLevel, setCurrentLevel] = useState<string>('aal1');
  const [nextLevel, setNextLevel] = useState<string>('aal1');
  const [verifiedFactorId, setVerifiedFactorId] = useState<string | null>(null);

  const [enrollingFactorId, setEnrollingFactorId] = useState<string | null>(null);
  const [qrCodeSvg, setQrCodeSvg] = useState<string | null>(null);
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const supabase = createClient();
      const [{ data: aalData }, { data: factorsData }] = await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
      ]);
      setCurrentLevel(aalData?.currentLevel || 'aal1');
      setNextLevel(aalData?.nextLevel || 'aal1');
      const verified = (factorsData?.totp || []).find((f) => f.status === 'verified');
      setVerifiedFactorId(verified?.id || null);
    } catch {
      setFeedback({ type: 'error', text: 'Não foi possível verificar o estado do segundo fator.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleStartEnroll = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = createClient();
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: `IATF Admin ${new Date().toISOString().slice(0, 10)}`,
      });
      if (error || !data) {
        setFeedback({
          type: 'error',
          text: error?.message || 'Autenticação em dois fatores não está habilitada neste ambiente.',
        });
        return;
      }
      setEnrollingFactorId(data.id);
      setQrCodeSvg(data.totp.qr_code || null);
      setTotpSecret(data.totp.secret || null);
      setVerifyCode('');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmEnroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollingFactorId || verifyCode.length !== 6) return;
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = createClient();
      const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({ factorId: enrollingFactorId });
      if (chErr || !ch) {
        setFeedback({ type: 'error', text: 'Falha ao iniciar confirmação do código.' });
        return;
      }
      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId: enrollingFactorId,
        challengeId: ch.id,
        code: verifyCode,
      });
      if (verErr) {
        setFeedback({ type: 'error', text: 'Código inválido ou expirado. Confira o aplicativo autenticador.' });
        return;
      }
      setEnrollingFactorId(null);
      setQrCodeSvg(null);
      setTotpSecret(null);
      setVerifyCode('');
      setFeedback({ type: 'success', text: 'Segundo fator (TOTP) ativado com sucesso. Próximos logins exigirão o código.' });
      await loadStatus();
    } finally {
      setBusy(false);
    }
  };

  const handleUnenroll = async () => {
    if (!verifiedFactorId) return;
    if (!window.confirm('Deseja desativar o segundo fator (TOTP) desta conta administrativa?')) return;
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.mfa.unenroll({ factorId: verifiedFactorId });
      if (error) {
        setFeedback({ type: 'error', text: error.message || 'Confirme o segundo fator antes de remover.' });
        return;
      }
      setFeedback({ type: 'success', text: 'Segundo fator removido. Recomenda-se reativar em seguida.' });
      await loadStatus();
    } finally {
      setBusy(false);
    }
  };

  const qrDataUrl = qrCodeSvg
    ? qrCodeSvg.startsWith('data:')
      ? qrCodeSvg
      : `data:image/svg+xml;utf8,${encodeURIComponent(qrCodeSvg)}`
    : null;

  return (
    <div className="glass-card p-5 rounded-2xl border border-slate-800 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2 flex-wrap">
              Verificação em Duas Etapas (Autenticador)
              {!loading && (
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                    currentLevel === 'aal2'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : nextLevel === 'aal2'
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      : 'bg-slate-800 text-slate-300 border-slate-700'
                  }`}
                >
                  {currentLevel === 'aal2'
                    ? 'Ativo nesta sessão'
                    : nextLevel === 'aal2'
                    ? 'Pendente de confirmação'
                    : 'Não ativado'}
                </span>
              )}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Protege ações administrativas exigindo um código de 6 dígitos do aplicativo autenticador (Google/Microsoft Authenticator, Authy).
            </p>
          </div>
        </div>

        {!loading && !verifiedFactorId && !enrollingFactorId && (
          <button
            type="button"
            onClick={() => void handleStartEnroll()}
            disabled={busy}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-slate-950 text-xs font-bold flex items-center gap-2 cursor-pointer shrink-0 disabled:opacity-50"
          >
            {busy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
            <span>Ativar Verificação</span>
          </button>
        )}

        {!loading && verifiedFactorId && (
          <button
            type="button"
            onClick={() => void handleUnenroll()}
            disabled={busy}
            className="px-3 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Desativar</span>
          </button>
        )}
      </div>

      {feedback && (
        <div
          role="alert"
          className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {enrollingFactorId && (
        <form onSubmit={handleConfirmEnroll} className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3 text-xs">
          <p className="text-slate-300 font-semibold">
            1. Escaneie o QR Code no aplicativo autenticador (ou copie o código manual abaixo):
          </p>
          <div className="flex flex-col sm:flex-row items-center gap-4">
            {qrDataUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={qrDataUrl}
                alt="QR Code para aplicativo autenticador"
                className="w-36 h-36 rounded-lg bg-white p-2 border border-slate-700 shrink-0"
              />
            )}
            <div className="space-y-2 flex-1 min-w-0">
              {totpSecret && (
                <div>
                  <span className="text-[10px] text-slate-400 uppercase block mb-1">Chave manual (guarde em local seguro)</span>
                  <code className="block p-2 rounded-lg bg-slate-900 border border-slate-800 text-emerald-300 font-mono text-[11px] break-all select-all">
                    {totpSecret}
                  </code>
                </div>
              )}
              <label htmlFor="enroll-mfa-code" className="block text-[11px] text-slate-300 font-semibold">
                2. Digite o código de 6 dígitos para confirmar:
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="enroll-mfa-code"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="w-36 bg-slate-900 border border-slate-700 text-white text-center font-mono tracking-[0.25em] px-3 py-2 rounded-lg focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="submit"
                  disabled={busy || verifyCode.length !== 6}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold cursor-pointer disabled:opacity-50"
                >
                  Confirmar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEnrollingFactorId(null);
                    setQrCodeSvg(null);
                    setTotpSecret(null);
                    setVerifyCode('');
                  }}
                  className="px-3 py-2 rounded-lg text-slate-400 hover:text-white cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800/80 text-[11px] text-slate-400 leading-relaxed">
        <strong className="text-slate-200">Recuperação em caso de perda do celular:</strong> nunca compartilhe senhas. Solicite ao proprietário do projeto no painel administrativo (Authentication → Users → selecionar usuário → MFA Factors) que remova o fator antigo; no próximo acesso, cadastre um novo aplicativo autenticador.
      </div>
    </div>
  );
}
