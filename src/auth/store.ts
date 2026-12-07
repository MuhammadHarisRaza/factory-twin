/**
 * Who is signed in (PolyX), and what they may do. The server decides the mode (server/polyx.ts):
 *   required       → the app shows only the login screen until someone signs in
 *   optional       → the app is open; people who sign in get their PolyX permissions
 *   disabled       → no sign-in (local development, or the emergency switch)
 *   misconfigured  → locked
 * Hiding a workspace or disabling a button here is a convenience for the person, not the security
 * boundary: everything shown is simulated in the browser. The server checks what it serves
 * (/api/copilot).
 */
import { create } from 'zustand';
import type { Authz } from '../../server/polyx';
import { apiFetch, getJson } from './api';
import type { Access, ModuleId } from './modules';

export type AuthMode = 'required' | 'optional' | 'disabled' | 'misconfigured';

export type PolyxPublicConfig = { mode: AuthMode; authBaseUrl?: string; clientId?: string; redirectUri?: string };

export type AuthUser = Authz;

/**
 * - loading:   asking the server
 * - signedOut: sign-in required and nobody signed in (login screen)
 * - signedIn:  someone is signed in; their permissions apply
 * - open:      nobody signed in and the app is open (disabled or optional mode): everything allowed
 * - locked:    sign-in is misconfigured on the server
 * - error:     the server could not be reached
 */
export type AuthStatus = 'loading' | 'signedOut' | 'signedIn' | 'open' | 'locked' | 'error';

type AuthState = {
  status: AuthStatus;
  mode: AuthMode | null;
  config: PolyxPublicConfig | null;
  user: AuthUser | null;
  /** The login dialog, in optional mode (the header's Sign in button). */
  loginOpen: boolean;
  /** A note shown on the login screen (e.g. "Your session ended"). */
  notice: string | null;
  load: () => Promise<void>;
  setLoginOpen: (open: boolean) => void;
  /** The session ended (refresh failed): back to the login screen, or to the open app in optional mode. */
  expire: (notice?: string) => void;
  signOut: () => Promise<void>;
};

const nobody = (mode: AuthMode | null): AuthStatus => (mode === 'required' ? 'signedOut' : mode === 'misconfigured' ? 'locked' : 'open');

let loading: Promise<void> | null = null;

export const useAuth = create<AuthState>((set, get) => ({
  status: 'loading',
  mode: null,
  config: null,
  user: null,
  loginOpen: false,
  notice: null,

  load: () => {
    loading ??= (async () => {
      try {
        const config = await getJson<PolyxPublicConfig>('/api/polyx/config');
        if (!config || !config.mode) {
          set({ status: 'error' });
          return;
        }
        if (config.mode === 'disabled' || config.mode === 'misconfigured') {
          set({ status: nobody(config.mode), mode: config.mode, config, user: null });
          return;
        }
        // A failed /api/polyx/me (503, network error, unreadable body) is not "nobody signed in":
        // it shows the retry screen, so nothing is granted on a failure (GC-005 T3, GC-009 T4).
        const r = await apiFetch('/api/polyx/me', { cache: 'no-store' });
        // 401: the session is over (apiFetch already tried a refresh) — that is nobody signed in.
        const me = r.status === 401 ? { user: null } : r.ok ? ((await r.json().catch(() => null)) as { user?: AuthUser | null } | null) : null;
        if (!me || !('user' in me)) {
          set({ status: 'error', mode: config.mode, config, user: null });
          return;
        }
        const user = me.user ?? null;
        set({ mode: config.mode, config, user, status: user ? 'signedIn' : nobody(config.mode), loginOpen: false });
      } catch {
        set({ status: 'error' });
      } finally {
        loading = null;
      }
    })();
    return loading;
  },

  setLoginOpen: (loginOpen) => set({ loginOpen, notice: null }),

  expire: (notice) => {
    if (!get().user) return;
    set({ user: null, status: nobody(get().mode), notice: notice ?? 'Your session ended. Please sign in again.' });
  },

  signOut: async () => {
    try {
      await fetch('/api/polyx/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin' });
    } catch {
      /* the cookies are cleared server-side when it is reachable; the app signs out either way */
    }
    set({ user: null, status: nobody(get().mode), notice: null, loginOpen: false });
  },
}));

/** May the current person do `access` on `module`? */
export function canOf(s: Pick<AuthState, 'status' | 'user'>, module: ModuleId, access: Access): boolean {
  // 'loading': AuthGate renders none of the app until the state is known, so only components
  // rendered outside the gate (unit tests) see it; they keep today's behaviour.
  if (s.status === 'open' || s.status === 'loading') return true;
  const u = s.user;
  if (!u) return false;
  return u.admin || u.modules[module]?.[access] === true;
}

export const useCan = (module: ModuleId, access: Access = 'read') => useAuth((s) => canOf(s, module, access));

export const can = (module: ModuleId, access: Access = 'read') => canOf(useAuth.getState(), module, access);
