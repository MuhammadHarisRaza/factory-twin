/** The header's account control: who is signed in and Sign out, or Sign in while the app is open (optional mode). */
import { useEffect, useRef, useState } from 'react';
import { LogIn, LogOut, UserRound } from 'lucide-react';
import { useAuth } from './store';
import './auth.css';

export function UserMenu() {
  const status = useAuth((s) => s.status);
  const mode = useAuth((s) => s.mode);
  const user = useAuth((s) => s.user);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  if (status === 'open' && mode === 'optional')
    return (
      <button className="btn" onClick={() => useAuth.getState().setLoginOpen(true)} title="Sign in with your PolyX account">
        <LogIn size={14} />
        <span className="btn-label">Sign in</span>
      </button>
    );
  if (status !== 'signedIn' || !user) return null;

  const label = user.name ?? user.email ?? 'Signed in';
  return (
    <div className="auth-menu" ref={ref}>
      <button className="btn ghost" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" title={`${label}${user.role ? ` · ${user.role}` : ''}`}>
        <UserRound size={14} />
        <span className="btn-label auth-name">{label}</span>
      </button>
      {open && (
        <div className="auth-pop" role="menu">
          <div className="auth-who">
            <b>{label}</b>
            {user.email && user.email !== label && <small>{user.email}</small>}
            {user.role && <small>Role: {user.role}</small>}
          </div>
          <button
            className="btn ghost sm auth-out"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void useAuth.getState().signOut();
            }}
          >
            <LogOut size={14} />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
