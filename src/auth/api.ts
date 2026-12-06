/**
 * Calls to this app's own /api routes with the PolyX session cookies. When the access token has
 * expired (401, shouldRelogin false), the session is refreshed once and the call is retried.
 *
 * PolyX refresh tokens are single-use, so two refreshes must never run at once: within a tab they
 * share one call, and across tabs a Web Lock lets one tab refresh while the others wait and then
 * reuse its result (the serverless functions cannot share a call between them, as the LMS backend does).
 */
import { useAuth } from './store';

const STAMP_KEY = 'polyx.refreshedAt';
const LOCK = 'polyx-refresh';

const readStamp = () => {
  try {
    return Number(localStorage.getItem(STAMP_KEY) ?? 0) || 0;
  } catch {
    return 0;
  }
};
const writeStamp = () => {
  try {
    localStorage.setItem(STAMP_KEY, String(Date.now()));
  } catch {
    /* storage unavailable: other tabs simply refresh themselves */
  }
};

type Locks = { request: <T>(name: string, fn: () => Promise<T>) => Promise<T> };
const locks = (): Locks | null => (typeof navigator !== 'undefined' && (navigator as { locks?: Locks }).locks) || null;

let inflight: Promise<boolean> | null = null;

/**
 * Refreshes the session. `since` is when the failing call started: if another tab refreshed after
 * that, its new cookies are already in place and nothing is sent.
 */
export function refreshSession(since: number): Promise<boolean> {
  inflight ??= (async () => {
    const run = async () => {
      if (readStamp() > since) return true;
      const r = await fetch('/api/polyx/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin' });
      if (r.ok) writeStamp();
      return r.ok;
    };
    try {
      const l = locks();
      return await (l ? l.request(LOCK, run) : run());
    } catch {
      return false;
    }
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

type Rejection = { code?: unknown; shouldRelogin?: unknown };

/** fetch() for this app's /api routes: same-origin cookies, one refresh-and-retry on an expired token. */
export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const started = Date.now();
  const opts: RequestInit = { ...init, credentials: 'same-origin' };
  const res = await fetch(input, opts);
  if (res.status !== 401) return res;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as Rejection | null;
  if (body?.shouldRelogin === false && (await refreshSession(started))) return fetch(input, opts);
  // The session is over (or the refresh failed): the app goes back to its signed-out state.
  useAuth.getState().expire();
  return res;
}

/** GET a JSON body; null on a non-2xx answer. Throws when the server cannot be reached. */
export async function getJson<T>(url: string, opts: { auth?: boolean } = {}): Promise<T | null> {
  const r = await (opts.auth ? apiFetch(url, { cache: 'no-store' }) : fetch(url, { cache: 'no-store', credentials: 'same-origin' }));
  if (!r.ok) return null;
  return (await r.json().catch(() => null)) as T | null;
}
