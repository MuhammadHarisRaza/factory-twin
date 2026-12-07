import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _clearPolyxCache,
  guardCopilot,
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

  it('fails closed when PolyX is unreachable (one retry)', async () => {
    mockFetch(() => {
      throw new Error('down');
    });
    expect(await requireUser(env, `polyx_access=${jwt(600)}`)).toMatchObject({ ok: false, result: { status: 503 } });
    expect(calls).toHaveLength(2);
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
