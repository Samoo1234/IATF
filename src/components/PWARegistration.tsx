'use client';

import { useEffect } from 'react';
import { syncEngine } from '@/lib/offline/syncEngine';

export default function PWARegistration() {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }

    const promptSafeActivation = async (worker: ServiceWorker) => {
      const snap = await syncEngine.getQueueSnapshot();
      const hasPending = snap.pending.length > 0 || snap.processing.length > 0;
      if (!hasPending) {
        worker.postMessage({ type: 'SKIP_WAITING' });
      } else {
        window.dispatchEvent(new CustomEvent('iatf_sw_update_deferred', { detail: { pending: snap.pending.length } }));
        console.warn('[PWA] Nova versão disponível, mas ativação adiada pois há sincronização/fila pendente.');
      }
    };

    let reloading = false;
    const handleControllerChange = () => {
      if (reloading) return;
      void syncEngine.getQueueSnapshot().then((snap) => {
        const hasPending = snap.pending.length > 0 || snap.processing.length > 0;
        if (!hasPending) {
          reloading = true;
          window.location.reload();
        }
      });
    };
    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

    const registerSW = async () => {
      try {
        const registration = await navigator.serviceWorker.register('/sw.js', {
          scope: '/'
        });
        void registration.update().catch(() => {});

        if (registration.waiting && navigator.serviceWorker.controller) {
          void promptSafeActivation(registration.waiting);
        }

        registration.addEventListener('updatefound', () => {
          const newWorker = registration.installing;
          if (newWorker) {
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                console.log('[PWA] Nova versão do IATF Master instalada. Aguardando ponto seguro.');
                void promptSafeActivation(newWorker);
              }
            });
          }
        });

        console.log('[PWA] Service Worker registrado com sucesso:', registration.scope);
      } catch (error) {
        console.warn('[PWA] Falha ao registrar Service Worker:', error);
      }
    };

    const cleanup = () => {
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
    };

    if (document.readyState === 'complete') {
      void registerSW();
      return cleanup;
    } else {
      window.addEventListener('load', registerSW);
      return () => {
        window.removeEventListener('load', registerSW);
        cleanup();
      };
    }
  }, []);

  return null;
}
