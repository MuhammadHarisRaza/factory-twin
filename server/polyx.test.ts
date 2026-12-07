import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import polyxSource from './polyx.ts?raw';
import copilotFunctionSource from '../api/copilot.ts?raw';
import polyxFunctionSource from '../api/polyx/[action].ts?raw';
import {
  _clearPolyxCache,
  EXCHANGE_TIMEOUT_MS,
  guardCopilot,
  guardRoute,
  INTROSPECT_TIMEOUT_MS,
  handlePolyxRequest,
  normalizeModulePermissions,
  parseCookies,
  polyxMode,
  readPolyxEnv,
  requireUser,
  sameOrigin,
  type PolyxEnv,
  type PolyxRequest,
} from './polyx';

const BASE = 'https://polyx.example/poly-x/poly-auth/v1';
const env: PolyxEnv = { baseUrl: BASE, clientId: 'pk_live_abc', redirectUri: 'https://app.example/api/polyx/callback', adminRole: 'Super Admin', onVercel: true };
const HOST = { host: 'app.example', origin: 'https://app.example' };
const VERIFIER = 'v'.repeat(43);

/** A JWT-shaped token whose exp is `inSeconds` from now (only the payload matters here). */
const jwt = (inSeconds: number, id = 'a') => `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + inSeconds, id })).replace(/=+$/, '')}.s`;

const req = (action: string, method: string, headers: PolyxRequest['headers'] = HOST, body: unknown = null): PolyxRequest => ({ action, method, headers, body });

type Call = { url: string; init: RequestInit };
let calls: Call[];
const mockFetch = (handler: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
};
const bodyOf = (c: Call) => JSON.parse(String(c.init.body)) as Record<string, unknown>;
const headerOf = (c: Call, n: string) => (c.init.headers as Record<string, string>)[n];

const introspection = (modulePermissions: unknown, name = 'Operator') =>
  Response.json({ active: true, code: 'AUTHZ_CONTEXT_OK', userId: 'u1', tenantId: 'ws1', permissions: { name, modulePermissions } }, { headers: { etag: '"e1"' } });

beforeEach(() => _clearPolyxCache());
afterEach(() => vi.unstubAllGlobals());

describe('mode', () => {
  it('reads the settings from the environment', () => {
    expect(readPolyxEnv({ POLY_AUTH_BASE_URL: BASE, POLYX_CLIENT_ID: 'pk', POLYX_REDIRECT_URI: 'r', POLY_ROLE_PLATFORM_ADMIN: 'Super Admin', VERCEL: '1' })).toEqual({
      baseUrl: BASE,
      clientId: 'pk',
      redirectUri: 'r',
      adminRole: 'Super Admin',
      authRequired: undefined,
      onVercel: true,
    });
  });

  it('requires sign-in by default, and fails closed on Vercel when a setting is missing', () => {
    expect(polyxMode(env)).toBe('required');
    expect(polyxMode({ ...env, authRequired: 'true' })).toBe('required');
    expect(polyxMode({ ...env, authRequired: 'optional' })).toBe('optional');
    expect(polyxMode({ ...env, authRequired: 'false' })).toBe('disabled');
    expect(polyxMode({ ...env, clientId: undefined })).toBe('misconfigured');
    expect(polyxMode({ ...env, clientId: ' ', authRequired: 'optional' })).toBe('misconfigured');
    // Local development without PolyX settings: no sign-in, as before.
    expect(polyxMode({ onVercel: false })).toBe('disabled');
    expect(polyxMode({ onVercel: true, authRequired: 'false' })).toBe('disabled');
  });

  it('gives the browser only public settings', async () => {
    const r = await handlePolyxRequest(env, req('config', 'GET'));
    expect(r.json).toEqual({ mode: 'required', authBaseUrl: BASE, clientId: 'pk_live_abc', redirectUri: env.redirectUri });
    expect((await handlePolyxRequest({ onVercel: true }, req('config', 'GET'))).json).toEqual({ mode: 'misconfigured' });
  });
});

describe('cookies and origin', () => {
  it('parses a cookie header', () => {
    expect(parseCookies('a=1; polyx_access=x%3Dy; b=')).toEqual({ a: '1', polyx_access: 'x=y', b: '' });
    expect(parseCookies(undefined)).toEqual({});
  });

  it('refuses cross-site POSTs', () => {
    expect(sameOrigin({ host: 'app.example', origin: 'https://app.example' })).toBe(true);
    expect(sameOrigin({ host: 'app.example', origin: 'https://evil.example' })).toBe(false);
    expect(sameOrigin({ host: 'internal', 'x-forwarded-host': 'app.example', origin: 'https://app.example' })).toBe(true);
    expect(sameOrigin({ host: 'app.example' })).toBe(true);
  });
});

describe('callback', () => {
  it('swaps the code for tokens and keeps them in httpOnly cookies', async () => {
    mockFetch(() => Response.json({ message: 'Token issued', data: { accessToken: 'AT', refreshToken: 'RT', user: { email: 'demo@example.com', firstName: 'Demo', lastName: 'User' } } }));
    const r = await handlePolyxRequest(env, req('callback', 'POST', HOST, { code: 'c1', code_verifier: VERIFIER }));
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.json)).not.toContain('AT');
    expect(calls[0].url).toBe(`${BASE}/idp/token`);
    expect(bodyOf(calls[0])).toEqual({ code: 'c1', code_verifier: VERIFIER, client_id: 'pk_live_abc', redirect_uri: env.redirectUri });
    const [access, refresh, user] = r.setCookies!;
    expect(access).toBe('polyx_access=AT; Path=/api; HttpOnly; SameSite=Lax; Secure');
    expect(refresh).toBe('polyx_refresh=RT; Path=/api; HttpOnly; SameSite=Lax; Secure');
    expect(decodeURIComponent(user)).toContain('{"name":"Demo User","email":"demo@example.com"}');
  });

  it('sends the code once and passes PolyX error codes through', async () => {
    mockFetch(() => Response.json({ code: 'INVALID_GRANT', message: 'Code expired' }, { status: 400 }));
    const r = await handlePolyxRequest(env, req('callback', 'POST', HOST, { code: 'c1', code_verifier: VERIFIER }));
    expect(r).toMatchObject({ status: 400, json: { code: 'INVALID_GRANT' } });
    expect(r.setCookies).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('rejects bad input, foreign origins and network failures without setting cookies', async () => {
    mockFetch(() => {
      throw new Error('down');
    });
    expect((await handlePolyxRequest(env, req('callback', 'POST', HOST, { code: 'c1' }))).status).toBe(400);
    expect((await handlePolyxRequest(env, req('callback', 'POST', { host: 'app.example', origin: 'https://evil.example' }, { code: 'c1', code_verifier: VERIFIER }))).status).toBe(403);
    const down = await handlePolyxRequest(env, req('callback', 'POST', HOST, { code: 'c1', code_verifier: VERIFIER }));
    expect(down).toMatchObject({ status: 503, json: { code: 'AUTHZ_UPSTREAM_UNAVAILABLE' } });
    expect(calls).toHaveLength(1); // a sign-in code is never retried
  });

  it('is off when sign-in is disabled, and locked when misconfigured', async () => {
    expect((await handlePolyxRequest({ ...env, authRequired: 'false' }, req('callback', 'POST', HOST, { code: 'c', code_verifier: VERIFIER }))).status).toBe(404);
    expect((await handlePolyxRequest({ onVercel: true }, req('callback', 'POST', HOST, { code: 'c', code_verifier: VERIFIER }))).status).toBe(503);
  });

  it('sends a GET on the redirect URI to the app', async () => {
    expect(await handlePolyxRequest(env, req('callback', 'GET'))).toEqual({ status: 302, location: '/' });
  });

  it('omits Secure on plain http (local development)', async () => {
    mockFetch(() => Response.json({ data: { accessToken: 'AT', refreshToken: 'RT' } }));
    const r = await handlePolyxRequest({ ...env, onVercel: false }, req('callback', 'POST', { host: 'localhost:5173', origin: 'http://localhost:5173' }, { code: 'c', code_verifier: VERIFIER }));
    expect(r.setCookies![0]).toBe('polyx_access=AT; Path=/api; HttpOnly; SameSite=Lax');
  });
});

describe('refresh', () => {
  const withRefresh = { ...HOST, cookie: 'polyx_refresh=RT1' };

  it('sends the refresh token in the body once and sets the new tokens', async () => {
    mockFetch(() => Response.json({ accessToken: 'AT2', refreshToken: 'RT2' }));
    const r = await handlePolyxRequest(env, req('refresh', 'POST', withRefresh));
    expect(r.status).toBe(200);
    expect(calls[0].url).toBe(`${BASE}/auth/refresh-token`);
    expect(bodyOf(calls[0])).toEqual({ refreshToken: 'RT1' });
    expect(headerOf(calls[0], 'authorization')).toBeUndefined();
    expect(r.setCookies).toEqual(['polyx_access=AT2; Path=/api; HttpOnly; SameSite=Lax; Secure', 'polyx_refresh=RT2; Path=/api; HttpOnly; SameSite=Lax; Secure']);
  });

  it('keeps the old refresh token when PolyX leaves it out, and accepts tokens inside data', async () => {
    mockFetch(() => Response.json({ data: { accessToken: 'AT2' } }));
    const r = await handlePolyxRequest(env, req('refresh', 'POST', withRefresh));
    expect(r.setCookies![1]).toContain('polyx_refresh=RT1;');
  });

  it('asks to sign in again and clears the cookies when the refresh fails', async () => {
    mockFetch(() => Response.json({ code: 'REFRESH_TOKEN_REUSE' }, { status: 401 }));
    const r = await handlePolyxRequest(env, req('refresh', 'POST', withRefresh));
    expect(r).toMatchObject({ status: 401, json: { code: 'REFRESH_TOKEN_REUSE', shouldRelogin: true } });
    expect(r.setCookies!.every((c) => c.includes('Max-Age=0'))).toBe(true);
    expect(calls).toHaveLength(1); // never retried
    expect((await handlePolyxRequest(env, req('refresh', 'POST', HOST))).status).toBe(401);
  });

  it('keeps the cookies when PolyX is unreachable', async () => {
    mockFetch(() => new Response('', { status: 502 }));
    const r = await handlePolyxRequest(env, req('refresh', 'POST', withRefresh));
    expect(r.status).toBe(503);
    expect(r.setCookies).toBeUndefined();
    expect(calls).toHaveLength(1);
  });
});

describe('logout', () => {
  it('clears the cookies and ends the PolyX session, even when PolyX fails', async () => {
    mockFetch(() => {
      throw new Error('down');
    });
    const r = await handlePolyxRequest(env, req('logout', 'POST', { ...HOST, cookie: 'polyx_access=AT' }));
    expect(r.status).toBe(200);
    expect(r.setCookies).toHaveLength(3);
    expect(calls[0].url).toBe(`${BASE}/auth/logout`);
    expect(headerOf(calls[0], 'authorization')).toBe('Bearer AT');
  });
});

describe('permissions', () => {
  it('normalizes every module permission shape', () => {
    expect(normalizeModulePermissions({ Events: { read: true, write: false }, scenarios: { create: true }, copilot: { read: true } })).toEqual({
      events: { read: true, write: false },
      scenarios: { read: true, write: true },
      copilot: { read: true, write: false },
    });
    expect(normalizeModulePermissions({ events: 2, twin: 1, fleet: 0 })).toEqual({ events: { read: true, write: true }, twin: { read: true, write: false }, fleet: { read: false, write: false } });
    expect(normalizeModulePermissions([{ moduleId: { label: 'Events', value: 'events' }, actions: ['read', 'update'] }, { moduleId: 'twin', actions: ['read'] }])).toEqual({
      events: { read: true, write: true },
      twin: { read: true, write: false },
    });
    expect(normalizeModulePermissions(null)).toEqual({});
    expect(normalizeModulePermissions([{ moduleId: 'x' }, 'junk'])).toEqual({});
  });

  it('allows a module the role grants and refuses one it does not', async () => {
    mockFetch(() => introspection({ copilot: { read: true }, events: { read: true } }));
    const token = jwt(600);
    const ok = await requireUser(env, `polyx_access=${token}`, { module: 'copilot', access: 'read' });
    expect(ok).toMatchObject({ ok: true, authz: { userId: 'u1', role: 'Operator', admin: false, workspaceId: 'ws1' } });
    expect(calls[0].url).toBe(`${BASE}/auth/authz/introspect`);
    expect(headerOf(calls[0], 'authorization')).toBe(`Bearer ${token}`);
    const no = await requireUser(env, `polyx_access=${token}`, { module: 'events', access: 'write' });
    expect(no).toMatchObject({ ok: false, result: { status: 403, json: { code: 'MODULE_ACTION_FORBIDDEN', module: 'events', access: 'write' } } });
  });

  it('lets the full-access role do everything', async () => {
    mockFetch(() => introspection({}, 'super admin'));
    expect(await requireUser(env, `polyx_access=${jwt(600)}`, { module: 'settings', access: 'write' })).toMatchObject({ ok: true, authz: { admin: true } });
  });

  it('asks PolyX at most once a minute per token, then revalidates with the ETag', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      mockFetch(() => introspection({ copilot: { read: true } }));
      const c = `polyx_access=${jwt(3600)}`;
      await requireUser(env, c);
      await requireUser(env, c);
      expect(calls).toHaveLength(1);
      vi.setSystemTime(Date.now() + 61_000);
      mockFetch(() => new Response(null, { status: 304 }));
      expect((await requireUser(env, c, { module: 'copilot', access: 'read' })).ok).toBe(true);
      expect(headerOf(calls[0], 'if-none-match')).toBe('"e1"');
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks the browser to refresh an expired token, and to sign in again otherwise', async () => {
    mockFetch(() => Response.json({ active: false, code: 'ACCESS_TOKEN_EXPIRED', shouldRelogin: false }, { status: 401 }));
    expect(await requireUser(env, `polyx_access=${jwt(-5)}`)).toMatchObject({ ok: false, result: { status: 401, json: { code: 'ACCESS_TOKEN_EXPIRED', shouldRelogin: false } } });
    mockFetch(() => Response.json({ active: false, code: 'SESSION_REVOKED' }, { status: 401 }));
    expect(await requireUser(env, `polyx_access=${jwt(600, 'b')}`)).toMatchObject({ ok: false, result: { status: 401, json: { shouldRelogin: true } } });
    expect(await requireUser(env, 'polyx_refresh=RT')).toMatchObject({ ok: false, result: { status: 401, json: { code: 'ACCESS_TOKEN_EXPIRED', shouldRelogin: false } } });
    expect(await requireUser(env, '')).toMatchObject({ ok: false, result: { status: 401, json: { code: 'TOKEN_REQUIRED', shouldRelogin: true } } });
  });

  it('fails closed when PolyX is unreachable, with exactly 1 call (no retry, TC-077)', async () => {
    mockFetch(() => {
      throw new Error('down');
    });
    expect(await requireUser(env, `polyx_access=${jwt(600)}`)).toMatchObject({ ok: false, result: { status: 503, json: { code: 'AUTHZ_UPSTREAM_UNAVAILABLE' } } });
    expect(calls).toHaveLength(1);
  });
});

describe('me', () => {
  it('reports the mode, and who is signed in with their name from sign-in', async () => {
    mockFetch(() => introspection({ events: { read: true } }));
    const user = encodeURIComponent(JSON.stringify({ name: 'Demo User', email: 'demo@example.com' }));
    const r = await handlePolyxRequest(env, req('me', 'GET', { ...HOST, cookie: `polyx_access=${jwt(600)}; polyx_user=${user}` }));
    expect(r).toMatchObject({ status: 200, json: { mode: 'required', user: { name: 'Demo User', email: 'demo@example.com', role: 'Operator', modules: { events: { read: true, write: false } } } } });
  });

  it('answers "nobody signed in" without calling PolyX', async () => {
    mockFetch(() => introspection({}));
    expect(await handlePolyxRequest(env, req('me', 'GET'))).toEqual({ status: 200, json: { mode: 'required', user: null } });
    expect(await handlePolyxRequest({ onVercel: false }, req('me', 'GET'))).toEqual({ status: 200, json: { mode: 'disabled', user: null } });
    expect((await handlePolyxRequest({ onVercel: true }, req('me', 'GET'))).status).toBe(503);
    expect(calls).toHaveLength(0);
  });
});

describe('copilot guard', () => {
  it('requires a signed-in person with copilot:read', async () => {
    expect(await guardCopilot(env, 'POST', HOST)).toMatchObject({ status: 401 });
    mockFetch(() => introspection({ copilot: { read: true } }));
    expect(await guardCopilot(env, 'POST', { ...HOST, cookie: `polyx_access=${jwt(600)}` })).toBeNull();
    _clearPolyxCache();
    mockFetch(() => introspection({ events: { read: true } }));
    expect(await guardCopilot(env, 'POST', { ...HOST, cookie: `polyx_access=${jwt(600)}` })).toMatchObject({ status: 403 });
  });

  it('lets visitors through in optional mode but checks signed-in people', async () => {
    const optional = { ...env, authRequired: 'optional' };
    expect(await guardCopilot(optional, 'POST', HOST)).toBeNull();
    mockFetch(() => introspection({ events: { read: true } }));
    expect(await guardCopilot(optional, 'POST', { ...HOST, cookie: `polyx_access=${jwt(600)}` })).toMatchObject({ status: 403 });
  });

  it('is open when disabled, locked when misconfigured, and refuses cross-site POSTs', async () => {
    expect(await guardCopilot({ onVercel: false }, 'POST', HOST)).toBeNull();
    expect(await guardCopilot({ onVercel: true }, 'GET', HOST)).toMatchObject({ status: 503 });
    expect(await guardCopilot({ onVercel: false }, 'POST', { host: 'app.example', origin: 'https://evil.example' })).toMatchObject({ status: 403 });
  });
});

// ── GC-006 / GC-008: opening from Alara OS (handoff-in) ─────────────────────────────────────────

describe('handoff-in (opening from Alara OS)', () => {
  const TICKET = 'tkt_9f8e7d6c5b4a3f2e1d0c';
  const handoff = (query: Record<string, string> = { ticket: TICKET }, e: PolyxEnv = env) =>
    handlePolyxRequest(e, { action: 'handoff-in', method: 'GET', headers: { host: 'app.example' }, body: null, query });
  const authorized = (init: RequestInit, extra: Record<string, unknown> = {}) =>
    Response.json({ status: 'authorized', code: 'CODE1', state: bodyOf({ url: '', init }).state, ...extra });
  const tokenIssued = () => Response.json({ data: { accessToken: 'AT', refreshToken: 'RT', user: { email: 'presenter@example.com', name: 'Presenter' } } });
  const toSignIn = { status: 302, location: '/' };
  let logs: string[];
  beforeEach(() => {
    logs = [];
    vi.spyOn(console, 'info').mockImplementation((line: unknown) => void logs.push(String(line)));
  });
  afterEach(() => vi.restoreAllMocks());

  it('redeems a valid ticket, swaps the code with PKCE and signs the presenter in (TC-010)', async () => {
    mockFetch((url, init) => (url.endsWith('/idp/handoff/redeem') ? authorized(init) : tokenIssued()));
    const r = await handoff();
    expect(r).toMatchObject({ status: 302, location: '/' });
    expect(r.setCookies).toHaveLength(3);
    for (const c of r.setCookies!) expect(c).toMatch(/HttpOnly; SameSite=Lax; Secure/);

    expect(calls.map((c) => c.url)).toEqual([`${BASE}/idp/handoff/redeem`, `${BASE}/idp/token`]);
    const redeem = bodyOf(calls[0]);
    expect(redeem).toMatchObject({ ticket: TICKET, client_id: 'pk_live_abc', redirect_uri: env.redirectUri, code_challenge_method: 'S256' });
    expect(redeem.state).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    // The verifier sent to /idp/token is the one whose S256 challenge went to the redeem call.
    const token = bodyOf(calls[1]);
    expect(token).toMatchObject({ code: 'CODE1', client_id: 'pk_live_abc', redirect_uri: env.redirectUri });
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token.code_verifier)));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(redeem.code_challenge).toBe(challenge);
  });

  it('accepts the authorize answer nested in data', async () => {
    mockFetch((url, init) => (url.endsWith('/idp/handoff/redeem') ? Response.json({ data: { status: 'authorized', code: 'CODE1', state: bodyOf({ url, init }).state } }) : tokenIssued()));
    expect((await handoff()).setCookies).toHaveLength(3);
  });

  it('sends the presenter to the sign-in form, with no cookie and no PolyX call, when the ticket is missing or malformed (TC-011)', async () => {
    mockFetch(() => tokenIssued());
    for (const query of [{}, { ticket: '' }, { ticket: 'a b<script>' }, { ticket: 'x'.repeat(600) }] as Record<string, string>[]) {
      const r = await handoff(query);
      expect(r).toEqual(toSignIn);
    }
    expect(calls).toHaveLength(0);
  });

  it('sends the presenter to the sign-in form with no cookie when PolyX refuses the ticket (expired, reused or refused) (TC-011)', async () => {
    for (const refusal of [
      Response.json({ code: 'HANDOFF_TICKET_EXPIRED' }, { status: 400 }),
      Response.json({ code: 'HANDOFF_TICKET_USED' }, { status: 410 }),
      Response.json({ code: 'FORBIDDEN' }, { status: 403 }),
    ]) {
      mockFetch(() => refusal);
      expect(await handoff()).toEqual(toSignIn);
      expect(calls).toHaveLength(1); // redeem only: never retried, no token exchange
    }
  });

  it('does not sign in when PolyX asks for another step (workspace choice or two-step code)', async () => {
    for (const step of [{ status: 'select_tenant', tenants: [] }, { status: 'verification_required', challengeId: 'c1' }]) {
      mockFetch(() => Response.json(step));
      expect(await handoff()).toEqual(toSignIn);
    }
  });

  it('refuses an answer whose state is not the one it sent', async () => {
    mockFetch((url) => (url.endsWith('/idp/handoff/redeem') ? Response.json({ status: 'authorized', code: 'CODE1', state: 'someone-else' }) : tokenIssued()));
    expect(await handoff()).toEqual(toSignIn);
    expect(calls).toHaveLength(1);
  });

  it('sends the presenter to the sign-in form with no cookie when PolyX is unreachable at redeem or at the token exchange (TC-012)', async () => {
    mockFetch(() => new Response('', { status: 502 }));
    expect(await handoff()).toEqual(toSignIn);
    expect(calls).toHaveLength(1);

    mockFetch((url, init) => (url.endsWith('/idp/handoff/redeem') ? authorized(init) : new Response('', { status: 503 })));
    expect(await handoff()).toEqual(toSignIn);
    expect(calls).toHaveLength(2); // the code is single use: the exchange is not retried
  });

  it('gives up after 5 s when PolyX does not answer (TC-012)', async () => {
    vi.useFakeTimers();
    try {
      mockFetch((_url, init) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))));
      let done = false;
      const pending = handoff().finally(() => (done = true));
      await vi.waitFor(() => expect(calls).toHaveLength(1)); // the redeem call has started (after the PKCE digest)
      await vi.advanceTimersByTimeAsync(4800); // waitFor itself may have moved the clock by one 50 ms step
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(300);
      expect(await pending).toEqual(toSignIn);
      expect(calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sets no cookie when the token exchange fails', async () => {
    mockFetch((url, init) => (url.endsWith('/idp/handoff/redeem') ? authorized(init) : Response.json({ code: 'INVALID_GRANT' }, { status: 400 })));
    expect(await handoff()).toEqual(toSignIn);
  });

  it('never signs anyone in when sign-in is disabled or misconfigured', async () => {
    mockFetch(() => tokenIssued());
    expect(await handoff({ ticket: TICKET }, { ...env, authRequired: 'false' })).toEqual(toSignIn);
    expect(await handoff({ ticket: TICKET }, { onVercel: true })).toEqual(toSignIn);
    expect(calls).toHaveLength(0);
  });

  it('answers only GET', async () => {
    mockFetch(() => tokenIssued());
    const r = await handlePolyxRequest(env, { action: 'handoff-in', method: 'POST', headers: HOST, body: null, query: { ticket: TICKET } });
    expect(r.status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('logs one line per opening with the outcome, never the ticket or a token (TC-013)', async () => {
    mockFetch((url, init) => (url.endsWith('/idp/handoff/redeem') ? authorized(init) : tokenIssued()));
    await handoff({ ticket: 'TICKET-LOG-1-abcdef' });
    mockFetch(() => Response.json({ code: 'HANDOFF_TICKET_USED' }, { status: 410 }));
    await handoff({ ticket: 'TICKET-LOG-1-abcdef' });
    expect(logs).toHaveLength(2);
    expect(logs.map((l) => JSON.parse(l).outcome)).toEqual(['signed_in', 'refused']);
    for (const l of logs) {
      expect(l).not.toMatch(/TICKET-LOG-1|ticket=|CODE1|"AT"|"RT"/);
      expect(JSON.parse(l)).toMatchObject({ route: '/api/polyx/handoff-in', requestId: expect.any(String), durationMs: expect.any(Number) });
    }
  });

  it('marks every redirect no-referrer, so the ticket cannot leak as a referrer (TC-013)', async () => {
    const { toResponse } = await import('./polyx');
    const res = toResponse({ status: 302, location: '/', setCookies: ['a=1'] });
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('location')).toBe('/');
  });
});

// ── GC-001: the Poly-X guard ──────────────────────────────────────────────────────────────────────

describe('GC-001: the Poly-X guard for every data route', () => {
  const session = (token = jwt(600)) => ({ ...HOST, cookie: `polyx_access=${token}` });

  it('takes the module and action, and returns who the caller is (T1)', async () => {
    mockFetch(() => introspection({ production: { read: true, write: false }, copilot: { read: true } }));
    const g = await guardRoute(env, { module: 'production', access: 'read' }, 'POST', session());
    expect(g).toEqual({ ok: true, context: { userId: 'u1', organizationId: 'ws1', permissions: { production: { read: true, write: false }, copilot: { read: true, write: false } }, admin: false } });
    const refused = await guardRoute(env, { module: 'quality', access: 'read' }, 'POST', session());
    expect(refused).toMatchObject({ ok: false, result: { status: 403, json: { code: 'MODULE_ACTION_FORBIDDEN', module: 'quality', access: 'read' } } });
  });

  it('has no per-route copy of the guard: the functions call it, and only server/polyx.ts introspects (T1)', () => {
    expect(copilotFunctionSource + polyxFunctionSource).not.toMatch(/requireUser|authz\/introspect/);
    expect(polyxSource.match(/'\/auth\/authz\/introspect'/g)).toHaveLength(1);
    expect(polyxSource).toMatch(/export async function guardCopilot[\s\S]{0,200}guardRoute\(env, \{ module: 'copilot', access: 'read' \}/);
  });

  it('gives introspection 3 s: 2.5 s answers, 3.5 s is 503 after about 3 s, 1 call each (T2, TC-079)', async () => {
    expect(INTROSPECT_TIMEOUT_MS).toBe(3000);
    vi.useFakeTimers();
    try {
      for (const [delay, expected] of [[2500, 200], [3500, 503]] as const) {
        _clearPolyxCache();
        mockFetch((_u, init) => new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(introspection({ copilot: { read: true } })), delay);
          init.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        }));
        let settledAt = -1;
        let started = 0;
        const pending = guardCopilot(env, 'POST', session()).then((r) => ((settledAt = Date.now() - started), r));
        await vi.waitFor(() => expect(calls).toHaveLength(1), { interval: 1 }); // the call has started (after hashing the token)
        started = Date.now();
        await vi.advanceTimersByTimeAsync(4000);
        const r = await pending;
        if (expected === 200) expect(r).toBeNull();
        else {
          expect(r).toMatchObject({ status: 503, json: { code: 'AUTHZ_UPSTREAM_UNAVAILABLE' } });
          expect(settledAt).toBeGreaterThanOrEqual(2950); // about 3 s (waitFor may move the clock a step)
          expect(settledAt).toBeLessThan(3500);
        }
        expect(calls).toHaveLength(1);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers an invalid session with 401, the Poly-X code and shouldRelogin, serving nothing (T3, TC-068, TC-072, TC-073)', async () => {
    mockFetch(() => introspection({ copilot: { read: true } }));
    expect(await guardCopilot(env, 'POST', HOST)).toMatchObject({ status: 401, json: { code: 'TOKEN_REQUIRED', shouldRelogin: true } });
    expect(await guardCopilot(env, 'POST', { ...HOST, cookie: 'polyx_refresh=r1' })).toMatchObject({ status: 401, json: { code: 'ACCESS_TOKEN_EXPIRED', shouldRelogin: false } });
    expect(calls).toHaveLength(0);

    mockFetch(() => Response.json({ code: 'ACCESS_TOKEN_EXPIRED' }, { status: 401 }));
    expect(await guardCopilot(env, 'POST', session(jwt(600, 'x')))).toMatchObject({ status: 401, json: { code: 'ACCESS_TOKEN_EXPIRED', shouldRelogin: false } });

    mockFetch(() => Response.json({ code: 'SESSION_EXPIRED' }, { status: 401 }));
    expect(await guardCopilot(env, 'POST', session(jwt(600, 'revoked')))).toMatchObject({ status: 401, json: { code: 'SESSION_EXPIRED', shouldRelogin: true } });
  });

  it('answers 403 MODULE_ACTION_FORBIDDEN with module and access to a session with no module permissions (T4, TC-007)', async () => {
    mockFetch(() => introspection({}));
    expect(await guardCopilot(env, 'POST', session())).toEqual({ status: 403, json: { ok: false, code: 'MODULE_ACTION_FORBIDDEN', error: 'Your PolyX role does not allow this.', module: 'copilot', access: 'read' } });
  });

  it('refuses a cross-site POST with 403 FORBIDDEN_ORIGIN before asking Poly-X, and lets the own origin through (T5, TC-076)', async () => {
    mockFetch(() => introspection({ copilot: { read: true } }));
    expect(await guardCopilot(env, 'POST', { ...session(), origin: 'https://evil.example' })).toMatchObject({ status: 403, json: { code: 'FORBIDDEN_ORIGIN' } });
    expect(calls).toHaveLength(0);
    expect(await guardCopilot(env, 'POST', session())).toBeNull();
  });

  it('answers 503 AUTHZ_UPSTREAM_UNAVAILABLE while Poly-X is down, and 200 again once it is back (T7, TC-077, TC-078)', async () => {
    const token = jwt(600, 'recover');
    mockFetch(() => new Response('', { status: 502 }));
    expect(await guardCopilot(env, 'POST', session(token))).toMatchObject({ status: 503, json: { code: 'AUTHZ_UPSTREAM_UNAVAILABLE' } });
    mockFetch(() => introspection({ copilot: { read: true } }));
    expect(await guardCopilot(env, 'POST', session(token))).toBeNull();
  });

  it('fails closed with a Poly-X setting missing: me 503 POLYX_MISCONFIGURED with user null, copilot never 200 (T8, TC-080)', async () => {
    mockFetch(() => introspection({ copilot: { read: true } }));
    const broken: PolyxEnv = { ...env, clientId: undefined };
    expect(await handlePolyxRequest(broken, req('me', 'GET'))).toMatchObject({ status: 503, json: { code: 'POLYX_MISCONFIGURED', user: null } });
    expect(await guardCopilot(broken, 'POST', HOST)).toMatchObject({ status: 503, json: { code: 'POLYX_MISCONFIGURED' } });
    expect(calls).toHaveLength(0);
  });

  it('leaves the organization-id check out until the client decides (T6, TC-075 pending)', () => {
    expect(polyxSource).not.toMatch(/organization-id/i);
  });
});

// ── GC-002: token exchange and cookies ────────────────────────────────────────────────────────────

describe('GC-002: the token exchange and the httpOnly cookies', () => {
  const CODE = 'CODE-SECRET-123';
  const callbackBody = { code: CODE, code_verifier: VERIFIER };
  const tokens = () => Response.json({ data: { accessToken: 'ACCESS-SECRET', refreshToken: 'REFRESH-SECRET', user: { email: 'p@example.com' } } });
  let logged: string[];
  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')));
  });
  afterEach(() => vi.restoreAllMocks());

  it('has one exchange: the callback and the handoff both use exchangeCode, and nothing else calls /idp/token (T1)', () => {
    expect(polyxSource.match(/'\/idp\/token'/g)).toHaveLength(1);
    expect(polyxSource).toMatch(/async function callback[\s\S]*?return exchangeCode\(env, code, verifier, secure\)/);
    expect(polyxSource).toMatch(/async function handoffIn[\s\S]*?await exchangeCode\(env, code, pkce\.verifier, secure, HANDOFF_TIMEOUT_MS\)/);
  });

  it('sets 3 cookies, each HttpOnly, Secure and SameSite, on success (T3, T4)', async () => {
    mockFetch(() => tokens());
    const r = await handlePolyxRequest(env, req('callback', 'POST', HOST, callbackBody));
    expect(r.status).toBe(200);
    expect(r.setCookies).toHaveLength(3);
    for (const c of r.setCookies!) expect(c).toMatch(/; HttpOnly; SameSite=Lax; Secure/);
  });

  it('gives /idp/token 5 s, then answers 503 with no cookie after 1 call (T2, T4)', async () => {
    expect(EXCHANGE_TIMEOUT_MS).toBe(5000);
    vi.useFakeTimers();
    try {
      mockFetch((_u, init) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))));
      let done = false;
      const pending = handlePolyxRequest(env, req('callback', 'POST', HOST, callbackBody)).finally(() => (done = true));
      await vi.advanceTimersByTimeAsync(4900);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      const r = await pending;
      expect(r).toMatchObject({ status: 503, json: { code: 'AUTHZ_UPSTREAM_UNAVAILABLE' } });
      expect(r.setCookies).toBeUndefined();
      expect(calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes a Poly-X error through with no cookie (T4)', async () => {
    mockFetch(() => Response.json({ code: 'INVALID_GRANT', message: 'Code expired' }, { status: 400 }));
    const r = await handlePolyxRequest(env, req('callback', 'POST', HOST, callbackBody));
    expect(r).toMatchObject({ status: 400, json: { ok: false, code: 'INVALID_GRANT' } });
    expect(r.setCookies).toBeUndefined();
  });

  it('logs no code, verifier or token on success or failure (T5)', async () => {
    mockFetch(() => tokens());
    await handlePolyxRequest(env, req('callback', 'POST', HOST, callbackBody));
    mockFetch(() => Response.json({ code: 'INVALID_GRANT' }, { status: 400 }));
    await handlePolyxRequest(env, req('callback', 'POST', HOST, callbackBody));
    for (const line of logged) expect(line).not.toMatch(new RegExp(`${CODE}|${VERIFIER}|ACCESS-SECRET|REFRESH-SECRET`));
  });
});

// ── GC-003: the sign-in routes ────────────────────────────────────────────────────────────────────

describe('GC-003: the sign-in routes', () => {
  it('config, me, callback and logout answer without a session and never with 401 (T1, TC-070)', async () => {
    mockFetch(() => Response.json({}));
    const results = await Promise.all([
      handlePolyxRequest(env, req('config', 'GET')),
      handlePolyxRequest(env, req('me', 'GET')),
      handlePolyxRequest(env, req('callback', 'POST', HOST, {})),
      handlePolyxRequest(env, req('logout', 'POST')),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 400, 200]);
    expect(results[1].json).toMatchObject({ user: null });
    expect(results[2].json).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(calls).toHaveLength(0);
  });

  it('refresh without a refresh cookie: 401 REFRESH_TOKEN_REQUIRED, shouldRelogin, cookies cleared (T2, TC-071)', async () => {
    mockFetch(() => Response.json({}));
    const r = await handlePolyxRequest(env, req('refresh', 'POST'));
    expect(r).toMatchObject({ status: 401, json: { ok: false, code: 'REFRESH_TOKEN_REQUIRED', shouldRelogin: true } });
    expect(r.setCookies).toHaveLength(3);
    for (const c of r.setCookies!) expect(c).toMatch(/Max-Age=0/);
    expect(calls).toHaveLength(0);
  });

  it('callback and refresh answer 503 after 1 call when Poly-X is down; callback sets no cookie (T4)', async () => {
    mockFetch(() => {
      throw new Error('down');
    });
    const cb = await handlePolyxRequest(env, req('callback', 'POST', HOST, { code: 'c1', code_verifier: VERIFIER }));
    expect(cb).toMatchObject({ status: 503 });
    expect(cb.setCookies).toBeUndefined();
    expect(calls).toHaveLength(1);
    mockFetch(() => {
      throw new Error('down');
    });
    expect(await handlePolyxRequest(env, req('refresh', 'POST', { ...HOST, cookie: 'polyx_refresh=r1' }))).toMatchObject({ status: 503 });
    expect(calls).toHaveLength(1);
  });
});
