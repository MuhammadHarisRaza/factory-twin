/**
 * The No access screen (GC-005): shown when the signed-in person's Poly-X role grants none of the
 * Factory Twin modules. No module navigation and no module data are rendered. Sign out calls
 * POST /api/polyx/logout (useAuth.signOut), which clears the session cookies; the app then shows
 * the sign-in form (required mode) or the open app (optional mode).
 */
import { LockKeyhole, LogOut } from 'lucide-react';
import { useAuth } from './store';
import './auth.css';

export const NO_ACCESS_TITLE = 'No access';

export function NoAccess() {
  const name = useAuth((s) => s.user?.name ?? s.user?.email ?? null);
  return (
    <main className="auth-screen">
      <div className="auth-card" role="region" aria-labelledby="no-access-title">
        <h1 id="no-access-title" className="auth-title">
          <LockKeyhole size={16} aria-hidden /> {NO_ACCESS_TITLE}
        </h1>
        <p className="auth-text">
          {name ? `${name}, your` : 'Your'} PolyX role does not include any part of the Factory Twin. Ask your PolyX administrator for access.
        </p>
        <button type="button" className="btn primary auth-submit" onClick={() => void useAuth.getState().signOut()}>
          <LogOut size={14} aria-hidden />
          Sign out
        </button>
      </div>
    </main>
  );
}
