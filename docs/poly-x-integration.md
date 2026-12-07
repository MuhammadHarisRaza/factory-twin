# Poly-X integration (as built)

This document describes how the factory twin signs people in and checks what they may do through Poly-X, as built in this repository (GC-032).
- It covers FR-01 to FR-09 of the client's RFP and names the file that implements each requirement.
- Each section names its files; every named file exists, and a test checks this (`scripts/as-built-docs.test.ts`, TC-001).
- Secrets are named by variable name only, never by value.

## 1. Requirements and the files that implement them

| FR | Requirement (RFP) | Implemented in | How |
|---|---|---|---|
| FR-01 | Users, roles and module permissions come from Poly-X | `server/polyx.ts`, `src/auth/store.ts` | Each check asks Poly-X (`/auth/authz/introspect`). The browser reads the result from `GET /api/polyx/me`. See section 4. |
| FR-02 | No user accounts or credentials of its own | `src/auth/login.ts`, `server/polyx.ts` | The sign-in form sends the email and password straight to Poly-X. The app keeps no user table, password or signing secret. See section 4. |
| FR-03 | Sign-in through Poly-X Unified Login using PKCE | `src/auth/pkce.ts`, `src/auth/login.ts`, `server/polyx.ts` | See section 2. |
| FR-04 | Session tokens in httpOnly cookies | `server/polyx.ts` | See section 3. |
| FR-05 | Every `/api` route is checked against Poly-X before it serves | `server/polyx.ts`, `api/copilot.ts`, `api/polyx/[action].ts`, `api/mcp.ts` | See section 5. |
| FR-06 | Read permission for overview, twin, production, quality, fleet, events, compliance, copilot, scenarios and settings | `src/auth/modules.ts`, `src/auth/store.ts`, `src/App.tsx` | Each workspace opens only with its module's read permission. With none, the No access screen shows (`src/auth/NoAccess.tsx`). |
| FR-07 | Write permission for each module where the app can change something | `src/auth/modules.ts`, `src/auth/CanWrite.tsx`, `server/polyx.ts` | Controls that change something are disabled without write: events, compliance, scenarios, settings and the production assumptions. |
| FR-08 | Poly-X defines no delete permission for any module | `server/polyx.ts` | `normalizeModulePermissions` reduces each module to `{ read, write }`. If a Poly-X answer carries create, update or delete, it counts as write. |
| FR-09 | The Super Admin role has full access to all modules | `server/polyx.ts`, `src/auth/store.ts` | A role named in `POLY_ROLE_PLATFORM_ADMIN` (for example `Super Admin`) passes every check (`isAdminRole`, `canOf`). |

**Gaps:** none. If a review finds a requirement with no implementing file, it is recorded here as a **scope change request**, without an implemented marker.

## 2. Unified Login with PKCE

**Files:** `src/auth/pkce.ts`, `src/auth/login.ts`, `src/auth/LoginScreen.tsx`, `server/polyx.ts`

**Signing in with the form:**
1. The browser makes a PKCE verifier and its S256 challenge (`src/auth/pkce.ts`).
2. The form sends the email and password to Poly-X `/idp/authorize`, with the challenge (`src/auth/login.ts`). Two-step codes go to `/idp/authorize/mfa`, and a workspace choice is handled the same way.
3. Poly-X answers with a one-time code.
4. The browser posts the code and the verifier to `POST /api/polyx/callback`.
5. The server swaps them at Poly-X `/idp/token` (`exchangeCode`, section 3).

**Opening from Alara OS:** Alara OS opens `GET /api/polyx/handoff-in?ticket=…` with a one-time Poly-X ticket. The server makes its own PKCE pair inside the request, redeems the ticket at `/idp/handoff/redeem`, and swaps the code with the same `exchangeCode` (`docs/RUNBOOK.md`).

## 3. httpOnly session cookies

**File:** `server/polyx.ts` (`exchangeCode`, `cookie`, `tokenCookies`, `clearCookies`, `refresh`, `logout`)

**`exchangeCode` is the only code that calls `/idp/token`:**
- It gets 5 s and is never retried, because the code is single use.
- On success it sets 3 cookies: `polyx_access`, `polyx_refresh` and `polyx_user`.
- Each cookie is `HttpOnly; SameSite=Lax; Path=/api`, plus `Secure` on https.
- No token reaches browser script.
- On any failure no cookie is set.
- No log line carries the code, the verifier or a token.

**`POST /api/polyx/refresh`** swaps the refresh cookie for new tokens. It is never retried, because a refresh token is single use. The browser shares one refresh call between its tabs (`src/auth/api.ts`).

**`POST /api/polyx/logout`** ends the Poly-X session and clears the cookies, whatever Poly-X answers.

## 4. Users, roles and module permissions read from Poly-X

**Files:** `server/polyx.ts` (`requireUser`, `normalizeModulePermissions`, `isAdminRole`), `src/auth/store.ts`, `src/auth/modules.ts`

**How the server checks a token:** it calls Poly-X `POST /auth/authz/introspect` with the access token. The answer gives:
- the user id;
- the organization (`tenantId`);
- the role (`permissions.name`);
- the module permissions (`permissions.modulePermissions`).

**Limits on the check:**
- It gets 3 s and is never retried.
- A token is checked with Poly-X at most once a minute, then revalidated with the ETag.
- The cache key is a SHA-256 of the token.

**What the app does not store:** no user record, no password and no token-signing secret. The only session data is the Poly-X tokens in the person's own httpOnly cookies, plus a display name and email in `polyx_user`.

## 5. Check of each /api route

| Route | Handler file | Check it runs | Outcomes |
|---|---|---|---|
| `GET /api/polyx/config` | `api/polyx/[action].ts` | None (public settings) | 200 |
| `GET /api/polyx/me` | `api/polyx/[action].ts` | Introspection when a session cookie is present | 200 `{ mode, user }` (user null without a session); 401 when the session has ended; 503 `POLYX_MISCONFIGURED` |
| `POST /api/polyx/callback` | `api/polyx/[action].ts` | Origin | 200 with cookies; 400 `INVALID_REQUEST`; Poly-X code (for example `INVALID_GRANT`); 403 `FORBIDDEN_ORIGIN`; 503 |
| `POST /api/polyx/refresh` | `api/polyx/[action].ts` | Origin, refresh cookie | 200; 401 `REFRESH_TOKEN_REQUIRED` or `INVALID_REFRESH_TOKEN` (cookies cleared); 403; 503 (cookies kept) |
| `POST /api/polyx/logout` | `api/polyx/[action].ts` | Origin | 200 (cookies cleared); 403 |
| `GET /api/polyx/handoff-in` | `api/polyx/[action].ts` | Poly-X ticket redeem | 302 to the app with cookies, or to the sign-in form with none |
| `GET`/`POST /api/copilot` | `api/copilot.ts` | Poly-X guard: authentication and module permission (copilot read) | 200; 401; 403 `MODULE_ACTION_FORBIDDEN` or `FORBIDDEN_ORIGIN`; 502; 503; 504 (`docs/MCP.md`) |
| `POST /api/mcp` | `api/mcp.ts` | Static secret header `x-alara-mcp-secret` (constant-time) | 200; 401 `MCP_SECRET_INVALID`; 503 `MCP_NOT_CONFIGURED` |
| `POST /api/vision` | Not built yet (GC-029) | Poly-X guard: production read | To be documented when built |

**Notes on the routes:**
- `/api/mcp` is called by Agent Builder, not by a person, so it is protected by the secret instead of a Poly-X session (TAD-008).
- **Organization check:** no route compares an organization-id header with the session's organization. That waits for the client's written decision (TC-075, open question).

**The guard, `guardRoute(env, { module, access }, method, headers)`:** every data route runs it first. On success it returns `{ userId, organizationId, permissions }`. Otherwise:

| Situation | Answer |
|---|---|
| Cross-site POST (an Origin that is not the app's own) | 403 `FORBIDDEN_ORIGIN`, before any Poly-X call |
| No session | 401 `TOKEN_REQUIRED`, `shouldRelogin: true` |
| Access token expired | 401 `ACCESS_TOKEN_EXPIRED`, `shouldRelogin: false`. The browser refreshes once and retries. |
| Token revoked or session ended | 401 with the Poly-X code (for example `SESSION_EXPIRED`), `shouldRelogin: true` |
| Signed in without the module permission | 403 `MODULE_ACTION_FORBIDDEN`, with `module` and `access` |
| Poly-X unreachable, 5xx, or no answer within 3 s | 503 `AUTHZ_UPSTREAM_UNAVAILABLE` |
| Settings missing on Vercel | 503 `POLYX_MISCONFIGURED` |

## 6. Modes (`POLYX_AUTH_REQUIRED`)

| Value | Mode | Behaviour |
|---|---|---|
| unset or `true` | required | Only the sign-in form shows until someone signs in. **Production must use this** (section 8). |
| `optional` | optional | The app is open; people who sign in get their Poly-X permissions. For trials only. |
| `false` | disabled | No sign-in. For local development or the emergency switch only. |
| any value, with a setting missing on Vercel | misconfigured | Everything is locked; the app fails closed. |

## 7. Settings (per Vercel environment, names only)

| Variable | Meaning |
|---|---|
| `POLY_AUTH_BASE_URL` | The Poly-X auth base URL |
| `POLYX_CLIENT_ID` | The app's publishable client id |
| `POLYX_REDIRECT_URI` | `https://factory-twin-fs94.vercel.app/api/polyx/callback`, exactly as registered in Poly-X |
| `POLY_ROLE_PLATFORM_ADMIN` | The full-access role name(s), for example `Super Admin` |
| `POLYX_AUTH_REQUIRED` | Unset or `true` in production |

## 8. Production rule and pre-demo check (GC-004)

Production must run in required mode. `npm run check:predemo` fails before a demo when:
- `POLYX_AUTH_REQUIRED` is `false` or `optional`, or
- a Poly-X setting is missing.

It is item 1 of `docs/RELEASE-CHECKLIST.md`.

## 9. Browser side

- **`src/auth/store.ts`:** loads the sign-in state. A failed `GET /api/polyx/me` (5xx or network error) shows the "Try again" screen and grants nothing.
- **`src/auth/AuthGate.tsx`:** shows the sign-in form, the retry screen or the locked screen until the state is known.
- **`src/auth/NoAccess.tsx`:** the No access screen, with a heading and a Sign out button.
- **Hiding a workspace in the browser is a convenience, not the security boundary.** The server checks what it serves.
