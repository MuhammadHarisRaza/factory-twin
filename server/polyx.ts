/**
 * PolyX sign-in and permissions on the server side (no framework, no Node types).
 *
 * Runs in the Vercel function api/polyx/[action].ts in production and in the Vite dev server's
 * middleware locally (vite.config.ts), the same way server/agent.ts serves the copilot. PolyX holds
 * every account, role and module permission; this module only:
 *   - swaps the one-time sign-in code for tokens            POST /api/polyx/callback
 *   - keeps the tokens in httpOnly cookies, never readable by page scripts
 *   - rotates them                                         POST /api/polyx/refresh
 *   - ends the session                                     POST /api/polyx/logout
 *   - says who is signed in and what they may do           GET  /api/polyx/me
 *   - gives the browser the public sign-in settings        GET  /api/polyx/config
 *   - signs in a presenter opening the app from Alara OS    GET  /api/polyx/handoff-in?ticket=…
 *   - guards /api/copilot (guardCopilot)
 *
 * PolyX endpoints (relative to POLY_AUTH_BASE_URL, which ends in /v1):
 *   POST /idp/token               { code, code_verifier, client_id, redirect_uri } → { data: { accessToken, refreshToken, user } }
 *   POST /auth/refresh-token      { refreshToken } → { accessToken, refreshToken } (top level). Single use: never retried.
 *   POST /auth/authz/introspect   Bearer access token → { active, userId, tenantId, permissions: { name, modulePermissions } }
 *   POST /idp/handoff/redeem      { ticket, client_id, redirect_uri, state, code_challenge, code_challenge_method }
 *                                 → the same answer as /idp/authorize ({ status: 'authorized', code, state }).
 *                                 The ticket is single use: never retried.
 *   POST /auth/logout             Bearer access token: revokes this session. (/idp/logout works only from the
 *                                 browser, with PolyX's own cookie; server-to-server it answers 200 and revokes nothing.)
 * Paths as in PolyX's SDK (@poly-x/core 0.19) and the wAI LMS (src/api/services/polyx.client.js).
 */

// ── Configuration ─────────────────────────────────────────────────────────────────────────────

export type PolyxEnv = {
  /** POLY_AUTH_BASE_URL, e.g. https://polyx.dev.waiindustries.org/poly-x/poly-auth/v1 */
  baseUrl?: string;
  /** POLYX_CLIENT_ID, the publishable key (pk_…). */
  clientId?: string;
  /** POLYX_REDIRECT_URI, exactly as registered in the PolyX app. */
  redirectUri?: string;
  /** POLY_ROLE_PLATFORM_ADMIN: the full-access role name(s), comma-separated. */
  adminRole?: string;
  /** POLYX_AUTH_REQUIRED: 'false' | 'optional' | 'true' (unset = 'true'). */
  authRequired?: string;
  /** Running on Vercel (the VERCEL variable is set): a missing setting then locks the app instead of opening it. */
  onVercel?: boolean;
};

/**
 * - required:       sign-in needed for the app and the copilot.
 * - optional:       the app stays open; people who sign in get their PolyX permissions (production trial).
 * - disabled:       no sign-in at all (local development, or the explicit emergency switch).
 * - misconfigured:  on Vercel with a setting missing: everything is locked (fails closed).
 */
export type PolyxMode = 'required' | 'optional' | 'disabled' | 'misconfigured';

export function readPolyxEnv(e: Record<string, string | undefined>): PolyxEnv {
  return {
    baseUrl: e.POLY_AUTH_BASE_URL,
    clientId: e.POLYX_CLIENT_ID,
    redirectUri: e.POLYX_REDIRECT_URI,
    adminRole: e.POLY_ROLE_PLATFORM_ADMIN,
    authRequired: e.POLYX_AUTH_REQUIRED,
    onVercel: !!e.VERCEL,
  };
}

const configured = (env: PolyxEnv) => !!(env.baseUrl?.trim() && env.clientId?.trim() && env.redirectUri?.trim());

export function polyxMode(env: PolyxEnv): PolyxMode {
  const flag = (env.authRequired ?? '').trim().toLowerCase();
  if (flag === 'false') return 'disabled';
  if (!configured(env)) return env.onVercel ? 'misconfigured' : 'disabled';
  return flag === 'optional' ? 'optional' : 'required';
}

const base = (env: PolyxEnv) => env.baseUrl!.trim().replace(/\/+$/, '');

// ── HTTP shapes shared by both runtimes ───────────────────────────────────────────────────────

export type PolyxRequest = {
  method: string;
  /** The last path segment: config | callback | refresh | logout | me | handoff-in. */
  action: string;
  headers: RequestHeaders;
  body: unknown;
  /** Query parameters (handoff-in reads `ticket`). */
  query?: Record<string, string>;
};

export type RequestHeaders = {
  cookie?: string;
  origin?: string;
  host?: string;
  'x-forwarded-host'?: string;
  'x-forwarded-proto'?: string;
};

export type HttpResult = {
  status: number;
  json?: unknown;
  setCookies?: string[];
  /** For a redirect (status 302). */
  location?: string;
};

const HEADER_NAMES: (keyof RequestHeaders)[] = ['cookie', 'origin', 'host', 'x-forwarded-host', 'x-forwarded-proto'];

/** The request headers this module reads, from a Fetch API Headers object (Vercel functions). */
export function pickHeaders(h: { get(name: string): string | null }): RequestHeaders {
  const out: RequestHeaders = {};
  for (const n of HEADER_NAMES) {
    const v = h.get(n);
    if (v) out[n] = v;
  }
  return out;
}

/** An HttpResult as a Fetch API Response (Vercel functions). */
export function toResponse(r: HttpResult): Response {
  const headers = new Headers({ 'cache-control': 'no-store' });
  for (const c of r.setCookies ?? []) headers.append('set-cookie', c);
  if (r.location) {
    headers.set('location', r.location);
    // A redirect may leave a URL that carried a handoff ticket: never pass it on as a referrer.
    headers.set('referrer-policy', 'no-referrer');
    return new Response(null, { status: r.status, headers });
  }
  if (r.json === undefined) return new Response(null, { status: r.status, headers });
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify(r.json), { status: r.status, headers });
}

// ── Cookies ───────────────────────────────────────────────────────────────────────────────────

export const ACCESS_COOKIE = 'polyx_access';
export const REFRESH_COOKIE = 'polyx_refresh';
/** Display details from the sign-in (name, email); httpOnly like the tokens. */
export const USER_COOKIE = 'polyx_user';
const COOKIE_NAMES = [ACCESS_COOKIE, REFRESH_COOKIE, USER_COOKIE];

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    if (!name || name in out) continue;
    try {
      out[name] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* malformed value: ignored */
    }
  }
  return out;
}

/** https in production (Vercel terminates TLS and says so in x-forwarded-proto). */
const isHttps = (env: PolyxEnv, h: RequestHeaders) => env.onVercel === true || h['x-forwarded-proto']?.split(',')[0].trim() === 'https';

/**
 * Session cookies (no Max-Age), as in the LMS and Alara Plan: people stay signed in while the
 * browser is open, across tabs, and sign in again once it has been closed. Path=/api: only the
 * functions read them.
 */
function cookie(name: string, value: string, secure: boolean, clear = false): string {
  return [`${name}=${clear ? '' : encodeURIComponent(value)}`, 'Path=/api', 'HttpOnly', 'SameSite=Lax', ...(secure ? ['Secure'] : []), ...(clear ? ['Max-Age=0'] : [])].join('; ');
}

const tokenCookies = (secure: boolean, t: { accessToken: string; refreshToken: string }) => [cookie(ACCESS_COOKIE, t.accessToken, secure), cookie(REFRESH_COOKIE, t.refreshToken, secure)];

const clearCookies = (secure: boolean) => COOKIE_NAMES.map((n) => cookie(n, '', secure, true));

// ── Request checks ────────────────────────────────────────────────────────────────────────────

/**
 * Cross-site request check for POSTs. Browsers send Origin on every cross-origin POST, so a
 * present Origin must be this site. A request without one comes from a non-browser client, which
 * cannot ride on a visitor's cookies, so it is let through (it still needs a valid session).
 */
export function sameOrigin(h: RequestHeaders): boolean {
  if (!h.origin) return true;
  const host = (h['x-forwarded-host'] ?? h.host ?? '').split(',')[0].trim().toLowerCase();
  try {
    return !!host && new URL(h.origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

const FORBIDDEN_ORIGIN: HttpResult = { status: 403, json: { ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Cross-site request refused.' } };

// ── Calls to PolyX ────────────────────────────────────────────────────────────────────────────

type PolyxAnswer = { status: number; data: Record<string, unknown> | null; etag: string | null };

class PolyxUnavailable extends Error {}

const TIMEOUT_MS = 8000;
/** The permission check (introspection) gets 3 s and is not retried (GC-001 T2). */
export const INTROSPECT_TIMEOUT_MS = 3000;
/** The code exchange at /idp/token gets 5 s and is never retried: the code is single use (GC-002 T2). */
export const EXCHANGE_TIMEOUT_MS = 5000;

/**
 * One call to PolyX. 4xx answers are returned (they say something about this person); a network
 * failure, timeout or 5xx throws PolyxUnavailable. No call is retried: introspection must answer within
 * 3 s (GC-001), and a sign-in code, handoff ticket or refresh token is single use and never sent twice.
 */
async function polyxCall(env: PolyxEnv, path: string, opts: { body?: unknown; bearer?: string; etag?: string; timeoutMs?: number } = {}): Promise<PolyxAnswer> {
  const attempts = 1;
  let last: unknown = null;
  for (let i = 0; i < attempts; i += 1) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? TIMEOUT_MS);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
      if (opts.etag) headers['if-none-match'] = opts.etag;
      const res = await fetch(`${base(env)}${path}`, { method: 'POST', headers, body: JSON.stringify(opts.body ?? {}), signal: ctl.signal });
      if (res.status >= 500) throw new Error(`PolyX answered ${res.status}`);
      const text = res.status === 304 ? '' : await res.text();
      let data: Record<string, unknown> | null = null;
      try {
        data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        data = null;
      }
      return { status: res.status, data, etag: res.headers.get('etag') };
    } catch (e) {
      last = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new PolyxUnavailable(String(last));
}

const UNAVAILABLE: HttpResult = { status: 503, json: { ok: false, code: 'AUTHZ_UPSTREAM_UNAVAILABLE', error: 'The sign-in service is unavailable. Try again shortly.' } };

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Tokens from a PolyX answer: /idp/token nests them in `data`, /auth/refresh-token does not (accept both). */
function tokensOf(data: Record<string, unknown> | null): { accessToken: string | null; refreshToken: string | null; user: Record<string, unknown> | null } {
  const inner = obj(data?.data);
  return {
    accessToken: str(data?.accessToken) ?? str(inner?.accessToken),
    refreshToken: str(data?.refreshToken) ?? str(inner?.refreshToken),
    user: obj(inner?.user) ?? obj(data?.user),
  };
}

// ── Permissions ───────────────────────────────────────────────────────────────────────────────

export type Access = { read: boolean; write: boolean };
export type ModuleAccess = Record<string, Access>;

/** Who is signed in and what they may do. Sent to the browser by /api/polyx/me. */
export type Authz = {
  userId: string;
  name: string | null;
  email: string | null;
  /** The PolyX role (permission) name, e.g. "Super Admin". */
  role: string | null;
  /** The role is POLY_ROLE_PLATFORM_ADMIN: every check passes. */
  admin: boolean;
  workspaceId: string | null;
  modules: ModuleAccess;
};

const WRITE_ACTIONS = new Set(['write', 'create', 'update', 'delete']);

function fromGrant(grant: unknown): Access | null {
  if (typeof grant === 'number') return { read: grant >= 1, write: grant >= 2 };
  const g = obj(grant);
  if (!g) return null;
  const has = (k: string) => g[k] === true || g[k.toUpperCase()] === true;
  const write = has('write') || has('create') || has('update') || has('delete');
  return { read: write || has('read'), write };
}

/**
 * PolyX has sent module permissions in several shapes over its versions: the map
 * ({ events: { read, write } } or { events: { create, read, update } }), numeric levels
 * ({ events: 2 }) and an array ([{ moduleId: { value }, actions: [...] }]). Every shape becomes
 * { <module>: { read, write } }, where create, update and delete all count as write. Anything
 * malformed means "no permission", never an error. (Same rules as the LMS's polyxPermissions.js.)
 */
export function normalizeModulePermissions(raw: unknown): ModuleAccess {
  const out: ModuleAccess = {};
  const put = (name: unknown, access: Access | null) => {
    if (typeof name !== 'string' || !name.trim() || !access) return;
    const key = name.trim().toLowerCase();
    const prev = out[key] ?? { read: false, write: false };
    out[key] = { read: prev.read || access.read, write: prev.write || access.write };
  };
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const e = obj(entry);
      if (!e || !Array.isArray(e.actions)) continue;
      const m = e.moduleId;
      const name = typeof m === 'string' ? m : (str(obj(m)?.value) ?? str(e.module));
      const actions = e.actions.map((a) => String(a).toLowerCase());
      const write = actions.some((a) => WRITE_ACTIONS.has(a));
      put(name, { read: write || actions.includes('read'), write });
    }
  } else {
    const map = obj(raw);
    if (map) for (const [name, grant] of Object.entries(map)) put(name, fromGrant(grant));
  }
  return out;
}

const adminRoles = (env: PolyxEnv) =>
  (env.adminRole ?? '')
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);

export const isAdminRole = (env: PolyxEnv, role: string | null) => !!role && adminRoles(env).includes(role.trim().toLowerCase());

export type Need = { module: string; access: 'read' | 'write' };

export const allows = (a: Authz, need: Need) => a.admin || a.modules[need.module.toLowerCase()]?.[need.access] === true;

// ── Introspection (60-second cache per token) ─────────────────────────────────────────────────

type CacheEntry = { authz: Omit<Authz, 'name' | 'email'>; etag: string | null; checkedAt: number };

/** Token hash → answer. Per function instance (serverless instances do not share it; that is fine). */
const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 500;

export const _clearPolyxCache = () => cache.clear();

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Seconds until a JWT's exp, read without verifying (PolyX verifies it); null when it carries none. */
function secondsLeft(jwt: string): number | null {
  try {
    const part = jwt.split('.')[1];
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp - Math.floor(Date.now() / 1000) : null;
  } catch {
    return null;
  }
}

type Check = { ok: true; authz: Authz } | { ok: false; result: HttpResult };

const relogin = (status: number, code: string, shouldRelogin: boolean): HttpResult => ({
  status,
  json: { ok: false, code, shouldRelogin, error: status === 403 ? 'Your PolyX account does not have access.' : shouldRelogin ? 'Please sign in again.' : 'The session needs refreshing.' },
});

/** Display details saved at sign-in (the polyx_user cookie). */
function userDetails(cookies: Record<string, string>): { name: string | null; email: string | null } {
  try {
    const u = JSON.parse(cookies[USER_COOKIE] ?? '{}') as { name?: unknown; email?: unknown };
    return { name: str(u.name), email: str(u.email) };
  } catch {
    return { name: null, email: null };
  }
}

/**
 * Who owns the access cookie, and may they do `need`? Asks PolyX at most once a minute per token
 * (then revalidates with the ETag). Fails closed: PolyX unreachable → 503.
 * - no access cookie but a refresh cookie → 401 ACCESS_TOKEN_EXPIRED (the browser refreshes)
 * - ACCESS_TOKEN_EXPIRED from PolyX → 401, shouldRelogin false (the browser refreshes)
 * - any other rejection → 401, shouldRelogin true (sign in again)
 * - signed in but not allowed → 403 MODULE_ACTION_FORBIDDEN
 */
export async function requireUser(env: PolyxEnv, cookieHeader: string | undefined, need?: Need): Promise<Check> {
  const cookies = parseCookies(cookieHeader);
  const token = cookies[ACCESS_COOKIE];
  if (!token) {
    return { ok: false, result: cookies[REFRESH_COOKIE] ? relogin(401, 'ACCESS_TOKEN_EXPIRED', false) : relogin(401, 'TOKEN_REQUIRED', true) };
  }
  const key = await sha256(token);
  const left = secondsLeft(token);
  const expired = left !== null && left <= 0;
  let hit = expired ? undefined : cache.get(key);
  if (expired) cache.delete(key);

  if (!hit || Date.now() - hit.checkedAt >= CACHE_TTL_MS) {
    let res: PolyxAnswer;
    try {
      res = await polyxCall(env, '/auth/authz/introspect', { bearer: token, etag: hit?.etag ?? undefined, timeoutMs: INTROSPECT_TIMEOUT_MS });
    } catch {
      return { ok: false, result: UNAVAILABLE };
    }
    if (res.status === 304 && hit) {
      hit.checkedAt = Date.now();
    } else if (res.status === 200 && res.data?.active === true) {
      const d = res.data;
      const perms = obj(d.permissions);
      const role = str(perms?.name);
      hit = {
        authz: {
          userId: str(d.userId) ?? str(d.sub) ?? '',
          role,
          admin: isAdminRole(env, role),
          workspaceId: str(d.tenantId) ?? str(d.organizationId),
          modules: normalizeModulePermissions(perms?.modulePermissions),
        },
        etag: res.etag,
        checkedAt: Date.now(),
      };
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(key, hit);
    } else {
      cache.delete(key);
      const code = str(res.data?.code) ?? 'UNAUTHORIZED';
      if (res.status === 403) return { ok: false, result: relogin(403, code, false) };
      const should = typeof res.data?.shouldRelogin === 'boolean' ? res.data.shouldRelogin : code !== 'ACCESS_TOKEN_EXPIRED';
      return { ok: false, result: relogin(401, code, should) };
    }
  }

  const authz: Authz = { ...hit.authz, ...userDetails(cookies) };
  if (need && !allows(authz, need)) {
    return { ok: false, result: { status: 403, json: { ok: false, code: 'MODULE_ACTION_FORBIDDEN', error: 'Your PolyX role does not allow this.', module: need.module, access: need.access } } };
  }
  return { ok: true, authz };
}

const hasSession = (cookieHeader: string | undefined) => {
  const c = parseCookies(cookieHeader);
  return !!(c[ACCESS_COOKIE] || c[REFRESH_COOKIE]);
};

// ── Routes ────────────────────────────────────────────────────────────────────────────────────

/** The display name from the /idp/token user record (PolyX does not document its name fields). */
function displayName(u: Record<string, unknown> | null): string | null {
  if (!u) return null;
  const full = str(u.name) ?? str(u.fullName) ?? str(u.displayName);
  if (full) return full;
  const parts = [str(u.firstName), str(u.lastName)].filter(Boolean);
  return parts.length ? parts.join(' ') : null;
}

/**
 * Swaps a one-time sign-in code for tokens and sets the session cookies. Shared by the sign-in form
 * (callback) and the Alara OS handoff (handoffIn). No cookie is set on any failure.
 */
async function exchangeCode(env: PolyxEnv, code: string, verifier: string, secure: boolean, timeoutMs = EXCHANGE_TIMEOUT_MS): Promise<HttpResult> {
  let res: PolyxAnswer;
  try {
    res = await polyxCall(env, '/idp/token', { body: { code, code_verifier: verifier, client_id: env.clientId!.trim(), redirect_uri: env.redirectUri!.trim() }, timeoutMs });
  } catch {
    return UNAVAILABLE;
  }
  const t = tokensOf(res.data);
  if (res.status !== 200 || !t.accessToken || !t.refreshToken) {
    return { status: res.status >= 400 ? res.status : 400, json: { ok: false, code: str(res.data?.code) ?? 'INVALID_GRANT', error: str(res.data?.message) ?? 'The sign-in could not be completed.' } };
  }
  const user = JSON.stringify({ name: displayName(t.user)?.slice(0, 120) ?? null, email: str(t.user?.email)?.slice(0, 200) ?? null });
  return { status: 200, json: { ok: true }, setCookies: [...tokenCookies(secure, { accessToken: t.accessToken, refreshToken: t.refreshToken }), cookie(USER_COOKIE, user, secure)] };
}

async function callback(env: PolyxEnv, req: PolyxRequest, secure: boolean): Promise<HttpResult> {
  const b = obj(req.body);
  const code = str(b?.code);
  const verifier = str(b?.code_verifier);
  if (!code || !verifier || code.length > 2048 || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
    return { status: 400, json: { ok: false, code: 'INVALID_REQUEST', error: 'code and code_verifier are required.' } };
  }
  return exchangeCode(env, code, verifier, secure);
}

// ── Opening from Alara OS (the PolyX workspace handoff) ────────────────────────────────────────

const base64Url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const randomString = (byteLength: number) => base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));

/** PKCE verifier, its S256 challenge and a state, made and used inside one request: nothing is stored. */
async function serverPkce(): Promise<{ verifier: string; challenge: string; state: string }> {
  const verifier = randomString(32);
  const challenge = base64Url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge, state: randomString(16) };
}

/** The handoff calls to PolyX each get 5 s and are never retried (the ticket and the code are single use). */
const HANDOFF_TIMEOUT_MS = 5000;

/** A ticket is an opaque string from PolyX; anything else is refused before PolyX is called. */
const TICKET_PATTERN = /^[A-Za-z0-9._~-]{8,512}$/;

/** After the handoff: the app on success, the sign-in form (the app's root without a session) otherwise. */
const APP_PATH = '/';
const SIGN_IN_PATH = '/';

export type HandoffOutcome = 'signed_in' | 'no_ticket' | 'not_enabled' | 'refused' | 'unreachable' | 'exchange_failed';

/** One log line per opening. Never the ticket, the query string, a code or a token. */
function logHandoff(outcome: HandoffOutcome, startedAt: number) {
  console.info(JSON.stringify({ route: '/api/polyx/handoff-in', requestId: crypto.randomUUID(), outcome, durationMs: Date.now() - startedAt }));
}

/**
 * GET /api/polyx/handoff-in?ticket=… — Alara OS opens this when Ghani is chosen in Micro Apps.
 * PolyX minted the ticket for this app (single use, 120 s). It is redeemed at PolyX, which answers
 * like a password sign-in with a one-time code; the code is swapped with the same exchange as the
 * sign-in form. The ticket is the proof that the opening came from Alara OS: without a valid one,
 * nobody is signed in automatically. Every failure goes to the sign-in form with no cookie set.
 */
async function handoffIn(env: PolyxEnv, req: PolyxRequest, secure: boolean): Promise<HttpResult> {
  const startedAt = Date.now();
  const toSignIn = (outcome: HandoffOutcome): HttpResult => {
    logHandoff(outcome, startedAt);
    return { status: 302, location: SIGN_IN_PATH };
  };
  const mode = polyxMode(env);
  if (mode === 'disabled' || mode === 'misconfigured') return toSignIn('not_enabled');
  const ticket = req.query?.ticket ?? '';
  if (!TICKET_PATTERN.test(ticket)) return toSignIn('no_ticket');

  const pkce = await serverPkce();
  let res: PolyxAnswer;
  try {
    res = await polyxCall(env, '/idp/handoff/redeem', {
      body: { ticket, client_id: env.clientId!.trim(), redirect_uri: env.redirectUri!.trim(), state: pkce.state, code_challenge: pkce.challenge, code_challenge_method: 'S256' },
      timeoutMs: HANDOFF_TIMEOUT_MS,
    });
  } catch {
    return toSignIn('unreachable');
  }
  // The authorize answer, at the top level (as /idp/authorize sends it) or inside `data`.
  const answer = res.data && res.data.status === undefined ? obj(res.data.data) : res.data;
  const code = str(answer?.code);
  const state = str(answer?.state);
  // Anything but a direct sign-in (refused, expired, reused, or a workspace or two-step step) ends at the form.
  if (res.status !== 200 || answer?.status !== 'authorized' || !code || (state !== null && state !== pkce.state)) return toSignIn('refused');

  const exchanged = await exchangeCode(env, code, pkce.verifier, secure, HANDOFF_TIMEOUT_MS);
  if (exchanged.status !== 200 || !exchanged.setCookies?.length) return toSignIn(exchanged.status === 503 ? 'unreachable' : 'exchange_failed');
  logHandoff('signed_in', startedAt);
  return { status: 302, location: APP_PATH, setCookies: exchanged.setCookies };
}

async function refresh(env: PolyxEnv, req: PolyxRequest, secure: boolean): Promise<HttpResult> {
  const old = parseCookies(req.headers.cookie)[REFRESH_COOKIE];
  if (!old) return { ...relogin(401, 'REFRESH_TOKEN_REQUIRED', true), setCookies: clearCookies(secure) };
  let res: PolyxAnswer;
  try {
    res = await polyxCall(env, '/auth/refresh-token', { body: { refreshToken: old } });
  } catch {
    // Nothing is cleared: the refresh token may still be good once PolyX is back.
    return UNAVAILABLE;
  }
  const t = tokensOf(res.data);
  if (res.status !== 200 || !t.accessToken) {
    return { ...relogin(401, str(res.data?.code) ?? 'INVALID_REFRESH_TOKEN', true), setCookies: clearCookies(secure) };
  }
  // If PolyX leaves the refresh token out, the old one stays in use.
  return { status: 200, json: { ok: true }, setCookies: tokenCookies(secure, { accessToken: t.accessToken, refreshToken: t.refreshToken ?? old }) };
}

async function logout(env: PolyxEnv, req: PolyxRequest, secure: boolean): Promise<HttpResult> {
  const token = parseCookies(req.headers.cookie)[ACCESS_COOKIE];
  if (token) {
    cache.delete(await sha256(token));
    // Best effort: the cookies are cleared whatever PolyX answers.
    await polyxCall(env, '/auth/logout', { bearer: token }).catch(() => null);
  }
  return { status: 200, json: { ok: true }, setCookies: clearCookies(secure) };
}

/** Public sign-in settings for the browser (nothing secret: the client id is a publishable key). */
export function publicConfig(env: PolyxEnv) {
  const mode = polyxMode(env);
  if (mode === 'disabled' || mode === 'misconfigured') return { mode };
  return { mode, authBaseUrl: base(env), clientId: env.clientId!.trim(), redirectUri: env.redirectUri!.trim() };
}

/** One handler for both runtimes. */
export async function handlePolyxRequest(env: PolyxEnv, req: PolyxRequest): Promise<HttpResult> {
  const mode = polyxMode(env);
  const secure = isHttps(env, req.headers);
  const { method, action } = req;

  if (action === 'config' && method === 'GET') return { status: 200, json: publicConfig(env) };

  // The registered redirect URI. The email-and-password sign-in never navigates here (PolyX answers
  // with the code as JSON), but if PolyX ever sends someone, they land on the app.
  if (action === 'callback' && method === 'GET') return { status: 302, location: '/' };

  if (action === 'me' && method === 'GET') {
    if (mode === 'disabled') return { status: 200, json: { mode, user: null } };
    if (mode === 'misconfigured') return { status: 503, json: { mode, user: null, code: 'POLYX_MISCONFIGURED' } };
    // Nobody signed in: an answer, not an error (the app shows the login screen, or stays open in 'optional').
    if (!hasSession(req.headers.cookie)) return { status: 200, json: { mode, user: null } };
    const r = await requireUser(env, req.headers.cookie);
    return r.ok ? { status: 200, json: { mode, user: r.authz } } : r.result;
  }

  // Opening from Alara OS: a top-level navigation (GET), so no Origin check; the ticket is the credential.
  if (action === 'handoff-in' && method === 'GET') return handoffIn(env, req, secure);

  if (method !== 'POST' || !['callback', 'refresh', 'logout'].includes(action)) return { status: 404, json: { ok: false, error: 'Not found' } };
  if (!sameOrigin(req.headers)) return FORBIDDEN_ORIGIN;
  // Logout works in every mode, so stale cookies can always be cleared.
  if (action === 'logout') return mode === 'disabled' || mode === 'misconfigured' ? { status: 200, json: { ok: true }, setCookies: clearCookies(secure) } : logout(env, req, secure);
  if (mode === 'disabled') return { status: 404, json: { ok: false, error: 'Sign-in is not enabled.' } };
  if (mode === 'misconfigured') return { status: 503, json: { ok: false, code: 'POLYX_MISCONFIGURED', error: 'Sign-in is misconfigured.' } };
  return action === 'callback' ? callback(env, req, secure) : refresh(env, req, secure);
}

// ── The copilot guard ─────────────────────────────────────────────────────────────────────────

/** What a data route learns about the caller when the guard lets the request through. */
export type GuardContext = { userId: string; organizationId: string | null; permissions: ModuleAccess; admin: boolean } | null;

export type GuardOutcome = { ok: true; context: GuardContext } | { ok: false; result: HttpResult };

/**
 * The Poly-X guard for every /api data route (GC-001). `need` is the module and action the route
 * serves: copilot read for /api/copilot, production read for /api/vision.
 * - required:  a signed-in person whose role grants `need`; the context says who it is
 * - optional:  visitors without a session pass with no context (the app is open); signed-in people are checked
 * - disabled:  everyone passes with no context
 * - misconfigured: nobody passes (503 POLYX_MISCONFIGURED)
 * A cross-site POST is refused first (403 FORBIDDEN_ORIGIN).
 */
export async function guardRoute(env: PolyxEnv, need: Need, method: string, headers: RequestHeaders): Promise<GuardOutcome> {
  if (method === 'POST' && !sameOrigin(headers)) return { ok: false, result: FORBIDDEN_ORIGIN };
  const mode = polyxMode(env);
  if (mode === 'disabled') return { ok: true, context: null };
  if (mode === 'misconfigured') return { ok: false, result: { status: 503, json: { ok: false, code: 'POLYX_MISCONFIGURED', error: 'Sign-in is misconfigured.' } } };
  if (mode === 'optional' && !hasSession(headers.cookie)) return { ok: true, context: null };
  const r = await requireUser(env, headers.cookie, need);
  if (!r.ok) return { ok: false, result: r.result };
  return { ok: true, context: { userId: r.authz.userId, organizationId: r.authz.workspaceId, permissions: r.authz.modules, admin: r.authz.admin } };
}

/** The guard of /api/copilot: copilot read. Returns the response to send instead, or null to go ahead. */
export async function guardCopilot(env: PolyxEnv, method: string, headers: RequestHeaders): Promise<HttpResult | null> {
  const g = await guardRoute(env, { module: 'copilot', access: 'read' }, method, headers);
  return g.ok ? null : g.result;
}
