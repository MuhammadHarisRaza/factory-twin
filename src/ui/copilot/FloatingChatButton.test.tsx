/**
 * GC-011: the floating chat button. TC-015 shown with copilot read, TC-016 hidden without it,
 * TC-017 hidden when /api/polyx/me fails, TC-018 one definition, TC-019/TC-020 the button and the
 * header's Ask open the same single chat. /api/polyx/me is stubbed; nothing reaches PolyX.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.hoisted(() => {
  const g = globalThis as unknown as { window?: unknown };
  g.window ??= {
    addEventListener() {},
    removeEventListener() {},
    innerWidth: 1920,
    innerHeight: 1080,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
});

import { CopilotDrawer } from '../../app/CopilotDrawer';
import { useApp } from '../../app/store';
import { useAuth, type AuthUser } from '../../auth/store';
import { useCopilot } from './store';
import { FLOATING_CHAT_LABEL, FloatingChatButton, openChat } from './FloatingChatButton';

const user = (over: Partial<AuthUser> = {}): AuthUser => ({ userId: 'u1', name: 'Presenter', email: null, role: 'Operator', admin: false, workspaceId: 'ws1', modules: {}, ...over });
const SUPER_ADMIN = user({ role: 'Super Admin', admin: true });
const PRODUCTION_ONLY = user({ modules: { production: { read: true, write: false } } });

const sync = () => {
  Object.assign(useApp.getInitialState(), useApp.getState());
  Object.assign(useAuth.getInitialState(), useAuth.getState());
  Object.assign(useCopilot.getInitialState(), useCopilot.getState());
};
const render = (el: React.ReactElement) => {
  sync();
  return renderToStaticMarkup(el);
};
const buttons = (html: string) => (html.match(/class="fab-chat"/g) ?? []).length;

/** Loads the sign-in state with /api/polyx/config and /api/polyx/me stubbed (TC helper, GC-011 T1). */
async function signInAs(me: { status: number; body?: unknown } | 'network-error', mode = 'optional') {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    if (url === '/api/polyx/config') return Response.json({ mode, authBaseUrl: 'https://polyx.example', clientId: 'pk', redirectUri: 'https://app.example/api/polyx/callback' });
    if (url === '/api/polyx/me') {
      if (me === 'network-error') throw new TypeError('Failed to fetch');
      return Response.json(me.body ?? {}, { status: me.status });
    }
    throw new Error(`unexpected request ${url}`);
  }));
  useAuth.setState({ status: 'loading', user: null, mode: null, config: null });
  await useAuth.getState().load();
  expect(calls.every((u) => u.startsWith('/api/'))).toBe(true); // nothing goes to PolyX itself
}

beforeEach(() => useApp.setState({ copilotOpen: false, copilotPrompt: null }));
afterEach(() => vi.unstubAllGlobals());

describe('floating chat button (GC-009, GC-011)', () => {
  it('TC-015: a Super Admin sees exactly 1 button with an accessible name', async () => {
    await signInAs({ status: 200, body: { mode: 'optional', user: SUPER_ADMIN } });
    const html = render(<FloatingChatButton />);
    expect(buttons(html)).toBe(1);
    expect(html).toContain(`aria-label="${FLOATING_CHAT_LABEL}"`);
    expect(html).toContain('type="button"');
  });

  it('a person whose role grants copilot read sees it too', async () => {
    await signInAs({ status: 200, body: { mode: 'required', user: user({ modules: { copilot: { read: true, write: false } } }) } }, 'required');
    expect(buttons(render(<FloatingChatButton />))).toBe(1);
  });

  it('TC-016: production:read only and no copilot permission gives 0 buttons', async () => {
    await signInAs({ status: 200, body: { mode: 'optional', user: PRODUCTION_ONLY } });
    expect(buttons(render(<FloatingChatButton />))).toBe(0);
  });

  it('TC-017: /api/polyx/me answering 503, or a network error, gives 0 buttons and no thrown error', async () => {
    for (const me of [{ status: 503, body: { code: 'AUTHZ_UPSTREAM_UNAVAILABLE' } }, 'network-error' as const, { status: 200, body: 'not json' }]) {
      await expect(signInAs(me)).resolves.toBeUndefined();
      expect(useAuth.getState().status).toBe('error'); // the app shows "Try again", not an open app
      expect(buttons(render(<FloatingChatButton />))).toBe(0);
    }
  });

  it('no session in required mode gives 0 buttons', async () => {
    await signInAs({ status: 200, body: { mode: 'required', user: null } }, 'required');
    expect(useAuth.getState().status).toBe('signedOut');
    expect(buttons(render(<FloatingChatButton />))).toBe(0);
  });

  it('TC-019: selecting the button opens the chat with 1 question input, and hides the button while open', async () => {
    await signInAs({ status: 200, body: { mode: 'optional', user: SUPER_ADMIN } });
    openChat();
    expect(useApp.getState().copilotOpen).toBe(true);
    const drawer = render(<CopilotDrawer />);
    expect((drawer.match(/role="dialog"/g) ?? []).length).toBe(1);
    expect((drawer.match(/<input/g) ?? []).length).toBe(1);
    expect(buttons(render(<FloatingChatButton />))).toBe(0);
  });

  it('TC-020: the button and the header Ask use the same open state and the same single chat', async () => {
    await signInAs({ status: 200, body: { mode: 'optional', user: SUPER_ADMIN } });
    openChat();
    const fromButton = useApp.getState().copilotOpen;
    const chatFromButton = render(<CopilotDrawer />);
    useApp.getState().closeCopilot();
    expect(useApp.getState().copilotOpen).toBe(false);
    // The header's Ask button calls the same openChat (checked in the source below).
    openChat();
    expect(useApp.getState().copilotOpen).toBe(fromButton);
    expect(render(<CopilotDrawer />)).toBe(chatFromButton);
  });
});

describe('one definition (TC-018)', () => {
  const sources = import.meta.glob(['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
  const DEFINITION = /(?:function|const|class)\s+FloatingChatButton\b/;

  it('defines FloatingChatButton exactly once, and every file that renders it imports it', () => {
    const defining = Object.keys(sources).filter((f) => DEFINITION.test(sources[f]));
    expect(defining).toEqual(['/src/ui/copilot/FloatingChatButton.tsx']);
    const rendering = Object.keys(sources).filter((f) => f !== defining[0] && /<FloatingChatButton\b/.test(sources[f]));
    expect(rendering).toEqual(['/src/App.tsx']);
    for (const f of rendering) expect(sources[f]).toMatch(/import \{[^}]*\bFloatingChatButton\b[^}]*\} from '\.\/ui\/copilot\/FloatingChatButton'/);
  });

  it('the header Ask button opens the chat with the same action as the floating button', () => {
    const shell = sources['/src/app/Shell.tsx'];
    expect(shell).toMatch(/import \{ openChat \} from '\.\.\/ui\/copilot\/FloatingChatButton'/);
    expect(shell).toMatch(/onClick=\{openChat\}[^>]*>\s*<MessageSquareText[\s\S]{0,80}>Ask</);
  });
});
