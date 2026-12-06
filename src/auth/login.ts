/**
 * PolyX Unified Login from the Factory Twin's login screen. The calls and answers follow PolyX's own
 * SDK (@poly-x/core 0.19 AuthClient), relative to POLY_AUTH_BASE_URL (which ends in /v1):
 *
 *   POST /idp/authorize                       email + password (+ tenantId) → authorized (code) |
 *                                             select_tenant | verification_required (challengeId) |
 *                                             enrolment_required (enrolmentId) | 403 set-password | error
 *   POST /idp/authorize/mfa                   { challengeId, code } → authorized | select_tenant (selectionId) |
 *                                             locked out (429 / MFA_LOCKED_OUT) | wrong code
 *   POST /idp/authorize/select-tenant         { selectionId, tenantId }: the workspace, after the code was proven
 *   POST /idp/authorize/enrol                 { enrolmentId } → { data: { secret, otpauthUri } } (shown once)
 *   POST /idp/authorize/enrol/confirm         { enrolmentId, code } → outcome + recoveryCodes (shown once)
 *   PATCH /auth/set-password                  first sign-in with a temporary password
 *
 * Then /api/polyx/callback swaps the one-time code (+ the PKCE verifier) for httpOnly cookies.
 * There is no silent sign-in: PolyX keeps one signed-in person per browser, so a silent check would
 * let whoever last signed in to any wAI app straight in.
 */
import { createPkce, type Pkce } from './pkce';
import { useAuth } from './store';

const PENDING_KEY = 'polyx.pendingLogin';

const readPending = (): Pkce | null => {
  try {
    return JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as Pkce | null;
  } catch {
    return null;
  }
};

const settings = () => {
  const c = useAuth.getState().config;
  if (!c?.authBaseUrl || !c.clientId || !c.redirectUri) throw new Error('PolyX sign-in is not configured.');
  return { base: c.authBaseUrl, clientId: c.clientId, redirectUri: c.redirectUri };
};

type Raw = { status: number; body: Record<string, unknown> };

/** A call to PolyX itself, with credentials so PolyX can keep its own sign-in cookie. Never throws on HTTP errors. */
async function polyxFetch(path: string, body: unknown, method: 'POST' | 'PATCH' = 'POST'): Promise<Raw> {
  try {
    const res = await fetch(`${settings().base}${path}`, { method, credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }
    return { status: res.status, body: parsed };
  } catch {
    return { status: 0, body: { code: 'POLYX_UNREACHABLE' } };
  }
}

export async function prepareLogin(): Promise<Pkce> {
  const pending = await createPkce();
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  return pending;
}

export type Workspace = { id: string; name: string };

/** PolyX's answer at any step of a sign-in, reduced to what the screen needs. */
export type LoginAnswer =
  | { kind: 'authorized'; code: string; state: string }
  /** `selectionId` is set when the code was already proven: the workspace then goes to /idp/authorize/select-tenant. */
  | { kind: 'select_workspace'; workspaces: Workspace[]; selectionId: string | null }
  | { kind: 'verification_required'; challengeId: string }
  | { kind: 'enrolment_required'; enrolmentId: string }
  | { kind: 'set_password'; userId: string; ticket: string | null }
  | { kind: 'wrong_code' }
  | { kind: 'locked_out' }
  | { kind: 'error'; code: string; message: string | null };

const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Workspaces in `select_tenant` (PolyX's SDK reads tenantId and name; other field names are accepted too). */
export function toWorkspaces(tenants: unknown): Workspace[] {
  if (!Array.isArray(tenants)) return [];
  const out: Workspace[] = [];
  for (const t of tenants as Record<string, unknown>[]) {
    const id = s(t?.tenantId) ?? s(t?.id) ?? s(t?._id) ?? s(t?.workspaceId) ?? s(t?.organizationId);
    const org = t?.organization as Record<string, unknown> | undefined;
    const name = s(t?.name) ?? s(t?.tenantName) ?? s(t?.workspaceName) ?? s(t?.organizationName) ?? s(t?.slug) ?? s(t?.organizationCode) ?? s(org?.name);
    if (id) out.push({ id, name: name ?? id });
  }
  return out;
}

const errorOf = (status: number, b: Record<string, unknown>): LoginAnswer => ({
  kind: 'error',
  code: s(b.code) ?? (status === 0 ? 'POLYX_UNREACHABLE' : status === 403 ? 'NO_ACCESS' : 'SIGN_IN_FAILED'),
  message: s(b.message),
});

/** The answer to the email + password step (also used after a workspace is chosen). */
export function readAnswer(status: number, b: Record<string, unknown>): LoginAnswer {
  if (b.status === 'authorized' && s(b.code)) return { kind: 'authorized', code: s(b.code)!, state: s(b.state) ?? '' };
  if (b.status === 'select_tenant') return { kind: 'select_workspace', workspaces: toWorkspaces(b.tenants), selectionId: s(b.selectionId) };
  if (status === 403 && b.userPasswordSet === true && s(b.userId)) return { kind: 'set_password', userId: s(b.userId)!, ticket: s(b.ticket) };
  if (b.status === 'verification_required' && s(b.challengeId)) return { kind: 'verification_required', challengeId: s(b.challengeId)! };
  if (b.status === 'enrolment_required' && s(b.enrolmentId)) return { kind: 'enrolment_required', enrolmentId: s(b.enrolmentId)! };
  return errorOf(status, b);
}

/** The answer to a two-step code (a challenge or an enrolment confirmation). */
export function readCodeAnswer(status: number, b: Record<string, unknown>): LoginAnswer {
  if (b.status === 'authorized' && s(b.code)) return { kind: 'authorized', code: s(b.code)!, state: s(b.state) ?? '' };
  if (b.status === 'select_tenant') return { kind: 'select_workspace', workspaces: toWorkspaces(b.tenants), selectionId: s(b.selectionId) };
  if (status === 429 || b.code === 'MFA_LOCKED_OUT') return { kind: 'locked_out' };
  if (status === 0) return errorOf(status, b);
  return { kind: 'wrong_code' };
}

export async function submitCredentials(input: { email: string; password: string; tenantId?: string }): Promise<LoginAnswer> {
  const pending = readPending() ?? (await prepareLogin());
  const { clientId, redirectUri } = settings();
  const { status, body } = await polyxFetch('/idp/authorize', {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state: pending.state,
    code_challenge: pending.challenge,
    code_challenge_method: 'S256',
    email: input.email,
    password: input.password,
    ...(input.tenantId ? { tenantId: input.tenantId } : {}),
  });
  return readAnswer(status, body);
}

/** Answers a two-step challenge. A recovery code is accepted wherever a generated code is. */
export async function verifyCode(challengeId: string, code: string): Promise<LoginAnswer> {
  const { status, body } = await polyxFetch('/idp/authorize/mfa', { challengeId, code });
  return readCodeAnswer(status, body);
}

/** Chooses the workspace once the code was proven (no second code for the same sign-in). */
export async function selectWorkspaceAfterCode(selectionId: string, tenantId: string): Promise<LoginAnswer> {
  const { status, body } = await polyxFetch('/idp/authorize/select-tenant', { selectionId, tenantId });
  return readAnswer(status, body);
}

/** Starts two-step enrolment for someone whose organization requires it. The secret comes back once. */
export async function startEnrolment(enrolmentId: string): Promise<{ ok: true; secret: string; otpauthUri: string } | { ok: false; answer: LoginAnswer }> {
  const { status, body } = await polyxFetch('/idp/authorize/enrol', { enrolmentId });
  const data = body.data as Record<string, unknown> | undefined;
  if (status === 200 && s(data?.secret) && s(data?.otpauthUri)) return { ok: true, secret: s(data!.secret)!, otpauthUri: s(data!.otpauthUri)! };
  return { ok: false, answer: errorOf(status, body) };
}

/** Confirms the new factor and finishes the sign-in; the recovery codes are returned once, here only. */
export async function confirmEnrolment(enrolmentId: string, code: string): Promise<{ answer: LoginAnswer; recoveryCodes: string[] }> {
  const { status, body } = await polyxFetch('/idp/authorize/enrol/confirm', { enrolmentId, code });
  const codes = Array.isArray(body.recoveryCodes) ? body.recoveryCodes.filter((c): c is string => typeof c === 'string') : [];
  return { answer: readCodeAnswer(status, body), recoveryCodes: codes };
}

/**
 * First sign-in: replaces the temporary password an administrator set in PolyX. PolyX's SDK uses
 * PATCH /auth/set-password; the wAI LMS uses POST /user/:id/set-password, which is tried when the
 * first is not there (404 / 405).
 */
export async function setPassword(input: { userId: string; password: string; ticket: string | null }): Promise<{ ok: boolean; message: string | null }> {
  const ticket = input.ticket ? { ticket: input.ticket } : {};
  let r = await polyxFetch('/auth/set-password', { userId: input.userId, newPassword: input.password, confirmPassword: input.password, ...ticket }, 'PATCH');
  if (r.status === 404 || r.status === 405) {
    r = await polyxFetch(`/user/${encodeURIComponent(input.userId)}/set-password`, { password: input.password, confirmPassword: input.password, ...ticket });
  }
  return { ok: r.status >= 200 && r.status < 300, message: s(r.body.message) };
}

/** Hands the code to /api/polyx/callback (which sets the cookies), then loads who signed in. */
export async function completeLogin(answer: { code: string; state: string }): Promise<void> {
  const pending = readPending();
  // PolyX echoes the state on every sign-in answer; an answer naming a different attempt is refused.
  // (The code is also bound to this tab's PKCE verifier, which never leaves the tab until now.)
  if (!pending || (answer.state && pending.state !== answer.state)) throw { code: 'STATE_MISMATCH' };
  sessionStorage.removeItem(PENDING_KEY);
  let r: Response;
  try {
    r = await fetch('/api/polyx/callback', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: answer.code, code_verifier: pending.verifier }) });
  } catch {
    throw { code: 'POLYX_UNREACHABLE' };
  }
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as { code?: unknown; error?: unknown } | null;
    throw { code: s(j?.code) ?? 'SIGN_IN_FAILED', message: s(j?.error) };
  }
  await useAuth.getState().load();
  if (useAuth.getState().status !== 'signedIn') throw { code: 'SIGN_IN_FAILED' };
}

const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'Invalid email or password.',
  NO_ACCESS: 'Your account does not have access to the Factory Twin. Ask your PolyX administrator to add you.',
  ACCOUNT_ARCHIVED: 'This account has been archived. Contact your PolyX administrator.',
  STATE_MISMATCH: 'The sign-in attempt expired. Please sign in again.',
  INVALID_GRANT: 'The sign-in attempt expired. Please sign in again.',
  PKCE_VERIFICATION_FAILED: 'The sign-in attempt expired. Please sign in again.',
  POLYX_UNREACHABLE: 'The sign-in service is unreachable. Try again shortly.',
  AUTHZ_UPSTREAM_UNAVAILABLE: 'The sign-in service is unavailable. Try again shortly.',
  INVALID_CLIENT: 'Sign-in is misconfigured (unknown client). Contact support.',
  REDIRECT_URI_NOT_ALLOWED: 'Sign-in is misconfigured (redirect URI). Contact support.',
  POLYX_MISCONFIGURED: 'Sign-in is misconfigured on the server. Contact support.',
};

export const loginMessage = (e: { code?: unknown; message?: unknown } | string): string => {
  const code = typeof e === 'string' ? e : s(e?.code);
  const message = typeof e === 'string' ? null : s(e?.message);
  return (code && MESSAGES[code]) || message || 'Sign-in failed. Please try again.';
};
