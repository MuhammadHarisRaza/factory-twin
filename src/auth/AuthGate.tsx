/**
 * Wraps the app: nothing of it (not even the 3D scene) loads until the sign-in state is known, and
 * in required mode until someone has signed in with PolyX.
 */
import { useEffect, type ReactNode } from 'react';
import { LoaderCircle, LockKeyhole, RefreshCw } from 'lucide-react';
import { LoginScreen } from './LoginScreen';
import { useAuth } from './store';
import './auth.css';

export function AuthGate({ children }: { children: ReactNode }) {
  const status = useAuth((s) => s.status);
  const loginOpen = useAuth((s) => s.loginOpen);
  const load = useAuth((s) => s.load);
  useEffect(() => {
    void load();
  }, [load]);

  if (status === 'loading')
    return (
      <div className="auth-screen" role="status">
        <LoaderCircle className="spin" size={18} aria-hidden />
        <span className="auth-text">Checking sign-in…</span>
      </div>
    );
  if (status === 'error')
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <p className="auth-text">The sign-in service could not be reached.</p>
          <button type="button" className="btn primary auth-submit" onClick={() => void load()}>
            <RefreshCw size={14} aria-hidden />
            Try again
          </button>
        </div>
      </div>
    );
  if (status === 'locked')
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <p className="auth-text">
            <LockKeyhole size={14} aria-hidden /> Sign-in is misconfigured on the server, so the app is locked. Contact support.
          </p>
        </div>
      </div>
    );
  if (status === 'signedOut')
    return (
      <div className="auth-screen">
        <LoginScreen />
      </div>
    );
  return (
    <>
      {children}
      {loginOpen && status === 'open' && (
        <div className="auth-screen overlay">
          <LoginScreen onCancel={() => useAuth.getState().setLoginOpen(false)} />
        </div>
      )}
    </>
  );
}
