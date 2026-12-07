/**
 * GC-005: the No access screen. A person whose Poly-X role grants none of the modules sees it, with
 * one heading and a sign-out control and no module navigation; sign out calls POST /api/polyx/logout.
 * /api/polyx/me answering 503 shows the retry screen instead, and user null the sign-in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.hoisted(() => {
  const g = globalThis as unknown as { window?: unknown };
  g.window ??= { addEventListener() {}, removeEventListener() {}, innerWidth: 1920, innerHeight: 1080, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
});
import { NoAccess, NO_ACCESS_TITLE } from '../NoAccess';
import { canOf, useAuth, type AuthUser } from '../store';
import { WORKSPACE_MODULE } from '../modules';
import { WORKSPACES } from '../../app/store';

const user = (over: Partial<AuthUser> = {}): AuthUser => ({ userId: 'u1', name: 'Nomodule Presenter', email: null, role: 'Viewer', admin: false, workspaceId: 'ws1', modules: {}, ...over });
const render = () => {
  Object.assign(useAuth.getInitialState(), useAuth.getState());
  return renderToStaticMarkup(<NoAccess />);
};
const readable = (u: AuthUser) => WORKSPACES.filter((w) => canOf({ status: 'signedIn', user: u }, WORKSPACE_MODULE[w.id], 'read'));

function stubPolyx(me: { status: number; body?: unknown }) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET' });
    if (url === '/api/polyx/config') return Response.json({ mode: 'required', authBaseUrl: 'https://polyx.example', clientId: 'pk', redirectUri: 'https://app.example/api/polyx/callback' });
    if (url === '/api/polyx/me') return Response.json(me.body ?? {}, { status: me.status });
    if (url === '/api/polyx/logout') return Response.json({ ok: true });
    throw new Error(`unexpected ${url}`);
  }));
  return calls;
}
const load = async () => {
  useAuth.setState({ status: 'loading', user: null, mode: null, config: null });
  await useAuth.getState().load();
};

afterEach(() => vi.unstubAllGlobals());

describe('GC-005: No access screen', () => {
  it('renders one h1 heading, the explanation and a labelled sign-out button, with no module navigation (T1, T5)', () => {
    useAuth.setState({ status: 'signedIn', user: user() });
    const html = render();
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain(NO_ACCESS_TITLE);
    expect(html).toContain('does not include any part of the Factory Twin');
    expect(html).toMatch(/<button type="button"[^>]*>.*Sign out<\/button>/);
    expect(html).not.toMatch(/<nav|class="sidebar/);
  });

  it('is chosen for a user with 0 module permissions, and not for a user with 1 (T2, TC-006)', async () => {
    stubPolyx({ status: 200, body: { mode: 'required', user: user() } });
    await load();
    expect(useAuth.getState().status).toBe('signedIn');
    expect(readable(useAuth.getState().user!)).toHaveLength(0); // App renders <NoAccess /> when nothing is readable
    expect(readable(user({ modules: { production: { read: true, write: false } } })).map((w) => w.id)).toEqual(['production']);
  });

  it('me with user null leads to the sign-in, and me 503 to the retry screen, never the No access screen (T3)', async () => {
    stubPolyx({ status: 200, body: { mode: 'required', user: null } });
    await load();
    expect(useAuth.getState().status).toBe('signedOut');
    stubPolyx({ status: 503, body: { mode: 'misconfigured', user: null, code: 'POLYX_MISCONFIGURED' } });
    await load();
    expect(useAuth.getState().status).toBe('error');
  });

  it('sign out calls POST /api/polyx/logout and returns to the sign-in (T4, TC-006)', async () => {
    const calls = stubPolyx({ status: 200, body: { mode: 'required', user: user() } });
    await load();
    await useAuth.getState().signOut();
    expect(calls.filter((c) => c.url === '/api/polyx/logout')).toEqual([{ url: '/api/polyx/logout', method: 'POST' }]);
    expect(useAuth.getState()).toMatchObject({ status: 'signedOut', user: null });
  });
});
