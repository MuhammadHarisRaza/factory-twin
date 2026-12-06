import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, refreshSession } from '../api';
import { readAnswer, readCodeAnswer, toWorkspaces, verifyCode } from '../login';
import { challengeFor, createPkce } from '../pkce';
import { canOf, useAuth, type AuthUser } from '../store';

const user = (over: Partial<AuthUser> = {}): AuthUser => ({ userId: 'u1', name: 'Demo', email: 'demo@example.com', role: 'Operator', admin: false, workspaceId: 'ws1', modules: {}, ...over });

describe('PKCE', () => {
  it('derives the S256 challenge: BASE64URL(SHA-256(verifier)), no padding', async () => {
    // Expected value computed independently with Node's crypto: createHash('sha256').update(v).digest('base64url').
    expect(await challengeFor('dBjftJeZ4CVP-mJ92K1OVx2NrJbrVvqUu2mGR2PvcMk')).toBe('cVillcpJJmkFXcWy39geEPk7QY5KoZSXxSNoJS3-q70');
  });

  it('makes a fresh 43-character verifier and state each time', async () => {
    const a = await createPkce();
    const b = await createPkce();
    expect(a.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.state).not.toBe(b.state);
    expect(a.challenge).toBe(await challengeFor(a.verifier));
  });
});

describe('PolyX sign-in answers', () => {
  it('reads every answer to the email and password step (shapes as in PolyX\'s SDK)', () => {
    expect(readAnswer(200, { status: 'authorized', code: 'c1', state: 's1', redirectUri: 'x' })).toEqual({ kind: 'authorized', code: 'c1', state: 's1' });
    expect(readAnswer(200, { status: 'select_tenant', state: 's1', tenants: [{ tenantId: 't1', name: 'Ghani' }] })).toEqual({ kind: 'select_workspace', workspaces: [{ id: 't1', name: 'Ghani' }], selectionId: null });
    expect(readAnswer(200, { status: 'verification_required', challengeId: 'ch1', factorTypes: ['totp'] })).toEqual({ kind: 'verification_required', challengeId: 'ch1' });
    expect(readAnswer(200, { status: 'enrolment_required', enrolmentId: 'en1' })).toEqual({ kind: 'enrolment_required', enrolmentId: 'en1' });
    expect(readAnswer(403, { userPasswordSet: true, userId: 'u1', ticket: 'tk' })).toEqual({ kind: 'set_password', userId: 'u1', ticket: 'tk' });
    expect(readAnswer(403, { code: 'NO_ACCESS' })).toMatchObject({ kind: 'error', code: 'NO_ACCESS' });
    expect(readAnswer(403, {})).toMatchObject({ kind: 'error', code: 'NO_ACCESS' });
    expect(readAnswer(401, { code: 'INVALID_CREDENTIALS' })).toEqual({ kind: 'error', code: 'INVALID_CREDENTIALS', message: null });
    expect(readAnswer(0, {})).toMatchObject({ kind: 'error', code: 'POLYX_UNREACHABLE' });
  });

  it('reads the answers to a two-step code', () => {
    expect(readCodeAnswer(200, { status: 'authorized', code: 'c2', state: '' })).toEqual({ kind: 'authorized', code: 'c2', state: '' });
    expect(readCodeAnswer(200, { status: 'select_tenant', tenants: [{ tenantId: 't1' }], selectionId: 'sel1' })).toEqual({ kind: 'select_workspace', workspaces: [{ id: 't1', name: 't1' }], selectionId: 'sel1' });
    expect(readCodeAnswer(429, {})).toEqual({ kind: 'locked_out' });
    expect(readCodeAnswer(401, { code: 'MFA_LOCKED_OUT' })).toEqual({ kind: 'locked_out' });
    expect(readCodeAnswer(401, { code: 'INVALID_MFA_CODE' })).toEqual({ kind: 'wrong_code' });
  });

  it('sends the two-step code to /idp/authorize/mfa with the challenge id, never the email or password', async () => {
    useAuth.setState({ config: { mode: 'required', authBaseUrl: 'https://polyx.example/v1', clientId: 'pk', redirectUri: 'https://app/api/polyx/callback' } });
    const fetchMock = vi.fn(async () => Response.json({ status: 'authorized', code: 'c3', state: 's' }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await verifyCode('ch1', 'ACDEF-GHJKM')).toEqual({ kind: 'authorized', code: 'c3', state: 's' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://polyx.example/v1/idp/authorize/mfa');
    expect(JSON.parse(String(init.body))).toEqual({ challengeId: 'ch1', code: 'ACDEF-GHJKM' });
    expect(init.credentials).toBe('include');
    vi.unstubAllGlobals();
  });

  it('accepts the workspace field names PolyX uses, and drops entries without an id', () => {
    expect(toWorkspaces([{ _id: 'a', organizationName: 'A' }, { id: 'b' }, { name: 'no id' }, null])).toEqual([
      { id: 'a', name: 'A' },
      { id: 'b', name: 'b' },
    ]);
    expect(toWorkspaces('x')).toEqual([]);
  });
});

describe('permissions in the browser', () => {
  it('opens everything when sign-in is off, and nothing to a signed-out person', () => {
    expect(canOf({ status: 'open', user: null }, 'settings', 'write')).toBe(true);
    expect(canOf({ status: 'signedOut', user: null }, 'overview', 'read')).toBe(false);
    expect(canOf({ status: 'locked', user: null }, 'overview', 'read')).toBe(false);
  });

  it("follows the signed-in person's modules; the full-access role passes everything", () => {
    const s = { status: 'signedIn' as const, user: user({ modules: { events: { read: true, write: false } } }) };
    expect(canOf(s, 'events', 'read')).toBe(true);
    expect(canOf(s, 'events', 'write')).toBe(false);
    expect(canOf(s, 'copilot', 'read')).toBe(false);
    expect(canOf({ status: 'signedIn', user: user({ admin: true }) }, 'settings', 'write')).toBe(true);
  });
});

describe('session refresh', () => {
  type Handler = (url: string, init?: RequestInit) => Response;
  let calls: string[];
  const mockFetch = (h: Handler) => {
    calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(url);
        return h(url, init);
      }),
    );
  };

  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage?.clear?.();
    useAuth.setState({ status: 'signedIn', mode: 'required', user: user(), notice: null });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('refreshes once and retries a call whose access token expired', async () => {
    let first = true;
    mockFetch((url) => {
      if (url === '/api/polyx/refresh') return Response.json({ ok: true });
      if (first) {
        first = false;
        return Response.json({ code: 'ACCESS_TOKEN_EXPIRED', shouldRelogin: false }, { status: 401 });
      }
      return Response.json({ ok: true, text: 'hi' });
    });
    const r = await apiFetch('/api/copilot', { method: 'POST', body: '{}' });
    expect(r.status).toBe(200);
    expect(calls).toEqual(['/api/copilot', '/api/polyx/refresh', '/api/copilot']);
  });

  it('shares one refresh between calls that fail together (refresh tokens are single-use)', async () => {
    mockFetch((url) => (url === '/api/polyx/refresh' ? Response.json({ ok: true }) : Response.json({}, { status: 200 })));
    const since = Date.now() - 1000;
    await Promise.all([refreshSession(since), refreshSession(since), refreshSession(since)]);
    expect(calls.filter((u) => u === '/api/polyx/refresh')).toHaveLength(1);
  });

  it('signs the app out when the session is over', async () => {
    mockFetch(() => Response.json({ code: 'SESSION_REVOKED', shouldRelogin: true }, { status: 401 }));
    const r = await apiFetch('/api/copilot');
    expect(r.status).toBe(401);
    expect(calls).toEqual(['/api/copilot']);
    expect(useAuth.getState()).toMatchObject({ status: 'signedOut', user: null });
  });
});
