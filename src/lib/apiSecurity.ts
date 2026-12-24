import crypto from 'node:crypto';
import { NextResponse } from 'next/server';

const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.push.services.mozilla.com',
  '.notify.windows.com',
  '.push.apple.com',
];

const ALLOWED_PUSH_EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'wns.windows.com',
  'web.push.apple.com',
]);

const rateLimitStore = new Map<string, number[]>();

export function jsonNoStore(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ...(init?.headers || {}),
    },
  });
}

export async function parseJsonWithLimit<T>(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    return {
      ok: false,
      response: jsonNoStore({ success: false, error: 'Payload excede o limite permitido.' }, { status: 413 }),
    };
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: jsonNoStore({ success: false, error: 'Falha ao ler corpo da requisição.' }, { status: 400 }),
    };
  }

  if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
    return {
      ok: false,
      response: jsonNoStore({ success: false, error: 'Payload excede o limite permitido.' }, { status: 413 }),
    };
  }

  try {
    const data = JSON.parse(rawText) as T;
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: jsonNoStore({ success: false, error: 'JSON inválido.' }, { status: 400 }),
    };
  }
}

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const windowStart = now - windowMs;
  const recent = (rateLimitStore.get(key) || []).filter((ts) => ts > windowStart);

  if (recent.length >= maxRequests) {
    const oldest = recent[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    rateLimitStore.set(key, recent);
    return { allowed: false, retryAfterSec };
  }

  recent.push(now);
  rateLimitStore.set(key, recent);
  return { allowed: true, retryAfterSec: 0 };
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().trim();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  // IPv4 literal check
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return true; // Reject raw IPv4 push endpoints completely
  }

  // IPv6 literal check
  if (host.includes(':') || host.startsWith('[')) {
    return true;
  }

  return false;
}

export function validatePushEndpoint(rawUrl: string | null | undefined): { ok: true; url: string } | { ok: false; error: string } {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, error: 'Endpoint de push obrigatório.' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 1000) {
    return { ok: false, error: 'Endpoint de push excede o limite de tamanho.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL de push inválida.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Endpoint de push deve utilizar HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Endpoint de push não pode conter credenciais.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrBlockedHost(host)) {
    return { ok: false, error: 'Host de push não permitido.' };
  }

  const isAllowed =
    ALLOWED_PUSH_EXACT_HOSTS.has(host) ||
    ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));

  if (!isAllowed) {
    return { ok: false, error: 'Provedor de push não autorizado.' };
  }

  return { ok: true, url: parsed.toString() };
}

export function timingSafeSecretEqual(provided: string | null | undefined, expected: string | null | undefined): boolean {
  if (!provided || !expected) return false;
  const hashA = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}
