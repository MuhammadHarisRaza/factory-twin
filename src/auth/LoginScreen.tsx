/**
 * Sign-in through PolyX Unified Login. The steps follow PolyX's answers (src/auth/login.ts):
 *   email + password → (workspace) → (two-step code, or two-step setup with recovery codes) → signed in,
 * with a set-password step for a first sign-in with a temporary password. Accounts, passwords, two-step
 * factors and roles live in PolyX only.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Copy, LoaderCircle, LogIn, X } from 'lucide-react';
import {
  completeLogin,
  confirmEnrolment,
  loginMessage,
  prepareLogin,
  selectWorkspaceAfterCode,
  setPassword as setPolyxPassword,
  startEnrolment,
  submitCredentials,
  verifyCode,
  type LoginAnswer,
  type Workspace,
} from './login';
import { useAuth } from './store';
import './auth.css';

type Step = 'credentials' | 'workspace' | 'code' | 'enrol' | 'recovery' | 'setPassword' | 'locked';

type Authorized = Extract<LoginAnswer, { kind: 'authorized' }>;

export function LoginScreen({ onCancel }: { onCancel?: () => void }) {
  const notice = useAuth((s) => s.notice);
  const [step, setStep] = useState<Step>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [tenantId, setTenantId] = useState('');
  const [selectionId, setSelectionId] = useState<string | null>(null);
  const [challengeId, setChallengeId] = useState('');
  const [enrol, setEnrol] = useState<{ id: string; secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<{ codes: string[]; then: Authorized } | null>(null);
  const [saved, setSaved] = useState(false);
  const [userId, setUserId] = useState('');
  const [ticket, setTicket] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  // Fresh one-time values for this attempt (StrictMode runs effects twice).
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void prepareLogin();
  }, []);

  const restart = async (message: string | null) => {
    setError(message);
    setCode('');
    setSelectionId(null);
    setEnrol(null);
    setStep('credentials');
    await prepareLogin();
  };

  const finish = async (answer: Authorized) => {
    try {
      await completeLogin(answer);
    } catch (e) {
      await restart(loginMessage(e as { code?: unknown }));
    }
  };

  const handle = async (answer: LoginAnswer, recoveryCodes: string[] = []) => {
    switch (answer.kind) {
      case 'authorized':
        // Recovery codes issued during sign-in are shown once, before anything navigates away.
        if (recoveryCodes.length) {
          setRecovery({ codes: recoveryCodes, then: answer });
          setSaved(false);
          setStep('recovery');
          return;
        }
        return finish(answer);
      case 'select_workspace':
        if (!answer.workspaces.length) return restart('PolyX asked for a workspace but listed none. Contact your PolyX administrator.');
        setWorkspaces(answer.workspaces);
        setTenantId(answer.workspaces[0].id);
        setSelectionId(answer.selectionId);
        setStep('workspace');
        return;
      case 'verification_required':
        setChallengeId(answer.challengeId);
        setCode('');
        setStep('code');
        return;
      case 'enrolment_required': {
        const r = await startEnrolment(answer.enrolmentId);
        if (!r.ok) return restart(loginMessage(r.answer.kind === 'error' ? r.answer : 'SIGN_IN_FAILED'));
        setEnrol({ id: answer.enrolmentId, secret: r.secret, uri: r.otpauthUri });
        setCode('');
        setStep('enrol');
        return;
      }
      case 'set_password':
        setUserId(answer.userId);
        setTicket(answer.ticket);
        setStep('setPassword');
        return;
      case 'wrong_code':
        // Deliberately vague (PolyX does not say whether the code was wrong or the challenge expired).
        setError('That code did not work. Check it and try again.');
        return;
      case 'locked_out':
        setStep('locked');
        return;
      case 'error':
        return restart(loginMessage(answer));
    }
  };

  const run = async (fn: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const onCredentials = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+$/.test(email.trim())) return setError('Enter your email address.');
    if (!password) return setError('Enter your password.');
    void run(async () => handle(await submitCredentials({ email: email.trim(), password })));
  };

  const onWorkspace = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => handle(selectionId ? await selectWorkspaceAfterCode(selectionId, tenantId) : await submitCredentials({ email: email.trim(), password, tenantId })));
  };

  const onCode = (e: FormEvent) => {
    e.preventDefault();
    // Not filtered to digits: recovery codes are letters and a dash (e.g. ACDEF-GHJKM).
    if (!code.trim()) return setError('Enter the code.');
    void run(async () => handle(await verifyCode(challengeId, code.trim())));
  };

  const onEnrol = (e: FormEvent) => {
    e.preventDefault();
    if (!enrol) return;
    if (!code.trim()) return setError('Enter the code from your authenticator app.');
    void run(async () => {
      const r = await confirmEnrolment(enrol.id, code.trim());
      await handle(r.answer, r.recoveryCodes);
    });
  };

  const onRecoveryDone = () => {
    if (!recovery) return;
    void run(() => finish(recovery.then));
  };

  const onSetPassword = (e: FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) return setError('Use at least 8 characters.');
    if (newPassword !== confirm) return setError('The passwords do not match.');
    void run(async () => {
      const r = await setPolyxPassword({ userId, password: newPassword, ticket });
      if (!r.ok) {
        setError(r.message ?? 'The password could not be set.');
        return;
      }
      setPassword(newPassword);
      await prepareLogin();
      await handle(await submitCredentials({ email: email.trim(), password: newPassword }));
    });
  };

  const back = () => void restart(null);

  return (
    <div className="auth-card" role="dialog" aria-labelledby="auth-title" aria-modal={onCancel ? true : undefined}>
      {onCancel && (
        <button type="button" className="btn ghost sm icon auth-close" onClick={onCancel} aria-label="Close">
          <X size={14} />
        </button>
      )}
      <div className="auth-brand">
        <div className="mark">wAI</div>
        <div>
          <b>wAI Manufacturing Digital Twin</b>
          <small>Sign in with your PolyX account</small>
        </div>
      </div>
      <h2 id="auth-title" className="sr-only">
        Sign in
      </h2>
      {notice && !error && step === 'credentials' && (
        <div className="auth-msg" role="status">
          {notice}
        </div>
      )}
      {error && (
        <div className="auth-msg error" role="alert">
          {error}
        </div>
      )}

      {step === 'credentials' && (
        <form onSubmit={onCredentials} className="auth-form">
          <label className="field">
            Email
            <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          </label>
          <label className="field">
            Password
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <SubmitButton busy={busy} label="Sign in" />
        </form>
      )}

      {step === 'workspace' && (
        <form onSubmit={onWorkspace} className="auth-form">
          <p className="auth-text">Your account belongs to more than one workspace. Choose the one to sign in to.</p>
          <label className="field">
            Workspace
            <select className="select input" value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          <SubmitButton busy={busy} label="Continue" />
          <BackLink onClick={back} />
        </form>
      )}

      {step === 'code' && (
        <form onSubmit={onCode} className="auth-form">
          <p className="auth-text">Enter the code from your authenticator app. Lost your phone? Enter one of your recovery codes instead.</p>
          <label className="field">
            Code
            <input className="input" autoComplete="one-time-code" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
          </label>
          <SubmitButton busy={busy} label="Verify" />
          <BackLink onClick={back} />
        </form>
      )}

      {step === 'enrol' && enrol && (
        <form onSubmit={onEnrol} className="auth-form">
          <p className="auth-text">Your organization requires two-step verification. Add this account to an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…):</p>
          <div className="auth-secret">
            <small>Setup key (enter it in the app)</small>
            <code>{enrol.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
            <span className="auth-secret-acts">
              <button type="button" className="btn ghost sm" onClick={() => void navigator.clipboard?.writeText(enrol.secret)}>
                <Copy size={12} aria-hidden /> Copy key
              </button>
              <a className="btn ghost sm" href={enrol.uri}>
                Open in authenticator app
              </a>
            </span>
          </div>
          <p className="auth-text">This key is shown only once. Then enter the 6-digit code the app shows.</p>
          <label className="field">
            Code
            <input className="input" autoComplete="one-time-code" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <SubmitButton busy={busy} label="Confirm and sign in" />
          <BackLink onClick={back} />
        </form>
      )}

      {step === 'recovery' && recovery && (
        <div className="auth-form">
          <p className="auth-text">
            <b>Save your recovery codes now.</b> Each one signs you in once if you lose your phone. PolyX will not show them again.
          </p>
          <pre className="auth-codes">{recovery.codes.join('\n')}</pre>
          <button type="button" className="btn ghost sm" onClick={() => void navigator.clipboard?.writeText(recovery.codes.join('\n'))}>
            <Copy size={12} aria-hidden /> Copy codes
          </button>
          <label className="auth-check">
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have saved these codes
          </label>
          <button type="button" className="btn primary auth-submit" disabled={!saved || busy} onClick={onRecoveryDone}>
            {busy ? <LoaderCircle className="spin" size={14} aria-hidden /> : <LogIn size={14} aria-hidden />}
            Continue
          </button>
        </div>
      )}

      {step === 'locked' && (
        <div className="auth-form">
          <p className="auth-text">Too many attempts. Wait a few minutes, then sign in again.</p>
          <BackLink onClick={back} />
        </div>
      )}

      {step === 'setPassword' && (
        <form onSubmit={onSetPassword} className="auth-form">
          <p className="auth-text">This is your first sign-in. Choose a new password.</p>
          <label className="field">
            New password
            <input className="input" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoFocus />
          </label>
          <label className="field">
            Confirm password
            <input className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <SubmitButton busy={busy} label="Set password and sign in" />
          <BackLink onClick={back} />
        </form>
      )}

      <p className="auth-foot">Accounts and access are managed in PolyX. Ask your PolyX administrator if you cannot sign in.</p>
    </div>
  );
}

function SubmitButton({ busy, label }: { busy: boolean; label: string }) {
  return (
    <button type="submit" className="btn primary auth-submit" disabled={busy}>
      {busy ? <LoaderCircle className="spin" size={14} aria-hidden /> : <LogIn size={14} aria-hidden />}
      {busy ? 'Please wait…' : label}
    </button>
  );
}

function BackLink({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn ghost sm auth-back" onClick={onClick}>
      Back to sign in
    </button>
  );
}
