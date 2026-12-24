'use client';

import { useEffect, useState } from 'react';
import { Bell, BellOff, BellRing, RefreshCw, Send } from 'lucide-react';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Este dispositivo';
  const ua = navigator.userAgent;
  if (/iPad/i.test(ua)) return 'iPad';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) {
    return /Mobile/i.test(ua) ? 'Celular Android' : 'Tablet Android';
  }
  if (/Windows/i.test(ua)) return 'PC Windows';
  if (/Mac/i.test(ua)) return 'Mac';
  return 'Navegador Web';
}

interface AgendaPushAlertButtonProps {
  onFeedback?: (message: string) => void;
}

export default function AgendaPushAlertButton({ onFeedback }: AgendaPushAlertButtonProps) {
  const [supported, setSupported] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  const notify = (msg: string) => {
    if (onFeedback) onFeedback(msg);
  };

  useEffect(() => {
    let active = true;
    const checkStatus = async () => {
      if (
        typeof window === 'undefined' ||
        !('serviceWorker' in navigator) ||
        !('PushManager' in window) ||
        !('Notification' in window)
      ) {
        if (active) {
          setSupported(false);
          setLoading(false);
        }
        return;
      }

      if (active) setSupported(true);

      try {
        const reg = await navigator.serviceWorker.ready;
        const existingSub = await reg.pushManager.getSubscription();
        if (active) {
          setSubscribed(Boolean(existingSub) && Notification.permission === 'granted');
        }
      } catch (err) {
        console.warn('Erro ao verificar inscrição push:', err);
      } finally {
        if (active) setLoading(false);
      }
    };

    checkStatus();
    return () => {
      active = false;
    };
  }, []);

  const handleEnable = async () => {
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    if (!publicKey) {
      notify('Chave VAPID não configurada no servidor.');
      return;
    }

    if (!supported) {
      notify('No iPhone/iPad, adicione o app à Tela Inicial para receber notificações.');
      return;
    }

    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        notify('Permissão de notificação negada. Libere nas configurações do navegador.');
        return;
      }

      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      const res = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: sub.toJSON(),
          deviceLabel: detectDeviceLabel(),
        }),
      });
      const json = (await res.json()) as { success?: boolean; error?: string };

      if (!res.ok || !json.success) {
        notify(json.error || 'Erro ao ativar alertas neste dispositivo.');
        return;
      }

      setSubscribed(true);
      notify('Alertas ativados! Você será avisado às 18h na véspera dos manejos.');
    } catch (err) {
      console.error('Erro ao ativar Web Push:', err);
      notify('Não foi possível ativar as notificações neste dispositivo.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      const endpoint = sub?.endpoint;

      if (sub) {
        await sub.unsubscribe();
      }

      await fetch('/api/push/subscribe', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint }),
      });

      setSubscribed(false);
      notify('Alertas desativados neste dispositivo.');
    } catch (err) {
      console.error('Erro ao desativar Web Push:', err);
      notify('Erro ao desativar alertas.');
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await fetch('/api/push/test', { method: 'POST' });
      const json = (await res.json()) as { success?: boolean; error?: string; eventsFound?: number };
      if (!res.ok || !json.success) {
        notify(json.error || 'Falha ao enviar alerta de teste.');
        return;
      }
      notify(
        json.eventsFound && json.eventsFound > 0
          ? `Notificação enviada com ${json.eventsFound} manejo(s) de amanhã!`
          : 'Notificação de teste enviada para este dispositivo!'
      );
    } catch (err) {
      console.error('Erro ao testar push:', err);
      notify('Erro ao enviar notificação de teste.');
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return null;
  }

  if (!supported) {
    return (
      <button
        type="button"
        onClick={() =>
          notify('Notificações indisponíveis neste navegador. No iPhone/iPad, instale o app na Tela Inicial.')
        }
        className="flex items-center gap-1.5 bg-slate-950 hover:bg-slate-800 text-slate-400 px-3 py-1.5 rounded-xl border border-slate-800 text-xs font-semibold transition-colors cursor-pointer"
        title="Notificações push indisponíveis neste navegador"
      >
        <BellOff className="w-3.5 h-3.5" />
        <span>Alertas</span>
      </button>
    );
  }

  if (!subscribed) {
    return (
      <button
        type="button"
        disabled={busy}
        onClick={handleEnable}
        className="flex items-center gap-1.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
        title="Receber notificação no celular/tablet na véspera dos manejos"
      >
        {busy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Bell className="w-3.5 h-3.5" />}
        <span>{busy ? 'Ativando...' : 'Ativar Alertas'}</span>
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1 bg-emerald-500/10 border border-emerald-500/30 p-1 rounded-xl">
      <span className="flex items-center gap-1.5 px-2 py-0.5 text-xs font-bold text-emerald-300">
        <BellRing className="w-3.5 h-3.5 text-emerald-400" />
        Alertas Ativos
      </span>
      <button
        type="button"
        disabled={testing || busy}
        onClick={handleTest}
        title="Enviar notificação de teste agora"
        className="flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
      >
        {testing ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
        <span>Testar</span>
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={handleDisable}
        title="Desativar alertas neste dispositivo"
        className="p-1 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition-colors cursor-pointer disabled:opacity-50"
      >
        <BellOff className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
