# Poly-X integration (as built)

This document describes how the factory twin signs people in and checks what they may do through Poly-X, as it is built in this repository. It covers FR-01 to FR-09 of the client's RFP (GC-001 to GC-003), with the file that implements each requirement. Secrets are named by their variable name only, never by value.

## 1. Requirements and the files that implement them

| FR | Requirement (RFP) | Implemented in | How |
|---|---|---|---|
| FR-01 | Users, roles and module permissions come from Poly-X | `server/polyx.ts` (`requireUser`, `normalizeModulePermissions`), `src/auth/store.ts` | Every check asks Poly-X `POST /auth/authz/introspect` with the access token. The answer gives the user, the role (`permissions.name`) and the module permissions (`permissions.modulePermissions`). The browser learns them from `GET /api/polyx/me`. |
| FR-02 | No user accounts or credentials of its own | `src/auth/login.ts`, `server/polyx.ts` | The sign-in form sends the email and password straight to Poly-X (`/idp/authorize`). The app has no user table and no password store. The server keeps only the Poly-X tokens, in the person's own cookies. |
| FR-03 | Sign-in through Poly-X Unified Login with PKCE | `src/auth/pkce.ts`, `src/auth/login.ts`, `server/polyx.ts` (`callback`, `exchangeCode`, `handoffIn`) | The browser makes the PKCE verifier and S256 challenge. Poly-X returns a one-time code. `/api/polyx/callback` swaps it at `/idp/token` with the verifier. The Alara OS handoff makes its own PKCE on the server. |
| FR-04 | Session tokens in httpOnly cookies | `server/polyx.ts` (`cookie`, `tokenCookies`, `clearCookies`) | The cookies are `polyx_access`, `polyx_refresh` and `polyx_user`, each set as `HttpOnly; SameSite=Lax; Path=/api` (plus `Secure` on https). No token reaches browser script. |
| FR-05 | Every `/api` route is checked against Poly-X before it serves | `server/polyx.ts` (`guardRoute`, `guardCopilot`), `api/copilot.ts`, `api/polyx/[action].ts` | `/api/copilot` runs the Poly-X guard first (copilot read). `/api/mcp` is called by Agent Builder, not by a person, so it is refused without the static secret header instead (TAD-008). The `/api/polyx/*` routes are the sign-in routes themselves, and only `me` returns user data (see section 3). |
| FR-06 | Read permission for overview, twin, production, quality, fleet, events, compliance, copilot, scenarios and settings | `src/auth/modules.ts` (`ModuleId`, `WORKSPACE_MODULE`), `src/auth/store.ts` (`canOf`, `useCan`), `src/App.tsx` | Each workspace opens only with its module's read permission. A person with none of them sees the No access screen. |
| FR-07 | Write permission for each module where the app can change something | `src/auth/modules.ts` (`WRITE_LABEL`), `src/auth/CanWrite.tsx`, `server/polyx.ts` (`allows`) | Controls that change something (events, compliance, scenarios, settings and production assumptions) are disabled without write. |
| FR-08 | Poly-X defines no delete permission for any module | `server/polyx.ts` (`normalizeModulePermissions`) | Each module is reduced to `{ read, write }`. If a Poly-X answer ever carries create, update or delete, it counts as write; no separate delete permission exists. |
| FR-09 | The Super Admin role has full access to all modules | `server/polyx.ts` (`isAdminRole`, `allows`), `src/auth/store.ts` (`canOf`) | A role named in `POLY_ROLE_PLATFORM_ADMIN` (comma-separated, for example `Super Admin`) passes every check on the server and in the browser. |

**Gaps:** none. All nine requirements name a file that exists. If a future review finds one without a file, it is raised as a scope change request and is not marked as implemented.

## 2. Modes (`POLYX_AUTH_REQUIRED`)

| Value | Mode | Behaviour |
|---|---|---|
| unset or `true` | required | Only the sign-in form shows until someone signs in. **Production must use this** (see section 7). |
| `optional` | optional | The app is open; people who sign in get their Poly-X permissions. For trials only. |
| `false` | disabled | No sign-in. For local development or the emergency switch only. |
| any value, with a setting missing on Vercel | misconfigured | Everything is locked: `/api/polyx/me` answers 503 `POLYX_MISCONFIGURED`, and `/api/copilot` answers 503. The app fails closed. |

## 3. Routes

| Route | Session needed | Answers |
|---|---|---|
| `GET /api/polyx/config` | No | 200 with the public settings (mode, Poly-X base URL, client id, redirect URI) |
| `GET /api/polyx/me` | No | 200 `{ mode, user }`, where `user` is null when nobody is signed in. 503 `POLYX_MISCONFIGURED` when misconfigured. 401 when the session has ended. |
| `POST /api/polyx/callback` | No | 200 and sets the 3 cookies. 400 `INVALID_REQUEST` for a bad body. The Poly-X code (for example `INVALID_GRANT`) when the exchange fails. 503 when Poly-X cannot be reached. No cookie on any failure. |
| `POST /api/polyx/refresh` | Refresh cookie | 200 with new cookies. 401 `REFRESH_TOKEN_REQUIRED` (with `shouldRelogin: true` and the cookies cleared) without one. 401 `INVALID_REFRESH_TOKEN` when Poly-X refuses it. 503 when Poly-X cannot be reached (cookies kept). |
| `POST /api/polyx/logout` | No | 200 and clears the cookies, whatever Poly-X answers |
| `GET /api/polyx/handoff-in?ticket=` | No | 302 to the app with the cookies, or to the sign-in form with none (see `docs/RUNBOOK.md`) |
| `POST`/`GET /api/copilot` | Copilot read (required mode) | See section 4 |
| `POST /api/mcp` | Secret header `x-alara-mcp-secret` | 401 `MCP_SECRET_INVALID` without it (see `docs/MCP.md`) |

A cross-site `POST` (an Origin that is not the app's own) gets 403 `FORBIDDEN_ORIGIN` on every POST route.

## 4. The guard (`guardRoute`)

`guardRoute(env, { module, access }, method, headers)` runs before every data route. Today these are:
- `/api/copilot`: copilot read;
- `/api/vision`: production read, when it is built (GC-029).

On success it returns the context `{ userId, organizationId, permissions }`. Otherwise it returns the answer to send instead:

| Situation | Answer |
|---|---|
| Cross-site POST | 403 `FORBIDDEN_ORIGIN` |
| No session | 401 `TOKEN_REQUIRED`, `shouldRelogin: true` |
| Access token expired (refresh cookie present, or Poly-X says `ACCESS_TOKEN_EXPIRED`) | 401 `ACCESS_TOKEN_EXPIRED`, `shouldRelogin: false`. The browser refreshes once and retries (`src/auth/api.ts`). |
| Token revoked or session ended | 401 with the Poly-X code (for example `SESSION_EXPIRED`), `shouldRelogin: true` |
| Signed in without the module permission | 403 `MODULE_ACTION_FORBIDDEN`, with `module` and `access` |
| Poly-X unreachable, 5xx or no answer within 3 s | 503 `AUTHZ_UPSTREAM_UNAVAILABLE` |
| Settings missing on Vercel | 503 `POLYX_MISCONFIGURED` |

**Introspection:**
- It has a 3 s timeout and is never retried.
- A token is checked with Poly-X at most once a minute; after that the check is revalidated with the ETag.
- The cache key is a SHA-256 of the token, never the token itself.

**Organization id (TC-075):** the comparison of an organization-id header with the session's organization is **not built**. It waits for the client's written decision (open question). Until then, TC-075 is recorded as pending in the test record.

## 5. Token exchange and cookies (GC-002)

`exchangeCode(code, verifier)` is the only code that calls `/idp/token`. Both the sign-in callback and the Alara OS handoff use it.
- It has a 5 s timeout and is never retried, because the code is single use.
- On success it sets the 3 cookies: `HttpOnly`, `SameSite=Lax`, `Path=/api`, and `Secure` on https.
- On any failure it sets no cookie.
- No log line carries the code, the verifier or a token.

## 6. Settings (per Vercel environment, names only)

| Variable | Meaning |
|---|---|
| `POLY_AUTH_BASE_URL` | Poly-X auth base, for example `https://polyx.dev.waiindustries.org/poly-x/poly-auth/v1` |
| `POLYX_CLIENT_ID` | The app's publishable client id (`pk_…`) |
| `POLYX_REDIRECT_URI` | `https://factory-twin-fs94.vercel.app/api/polyx/callback`, exactly as registered in Poly-X |
| `POLY_ROLE_PLATFORM_ADMIN` | The full-access role name(s), for example `Super Admin` |
| `POLYX_AUTH_REQUIRED` | Unset or `true` in production (section 2) |

## 7. Production rule and pre-demo check (GC-004)

Production must run in required mode: `POLYX_AUTH_REQUIRED` unset or `true`. With `false` or `optional`, anyone with the link would see the app without signing in.

`npm run check:predemo` reads `POLYX_AUTH_REQUIRED` (plus the other settings) and fails before a demo when the value is `false` or `optional`, or when a setting is missing. Run it against the production values, for example after `vercel env pull --environment=production .env.production.local`. The release checklist (`docs/RELEASE-CHECKLIST.md`) makes it a blocking item.

## 8. Browser side

- **`src/auth/store.ts`:** loads the sign-in state from `/api/polyx/config` and `/api/polyx/me`. A failed `me` (5xx, network error) shows the "Try again" screen and grants nothing.
- **`src/auth/AuthGate.tsx`:** shows the sign-in form, the retry screen or the locked screen until the state is known.
- **`src/auth/NoAccess.tsx`:** the No access screen for a person whose role grants none of the modules. It has a heading and a Sign out button, which calls `POST /api/polyx/logout`.
- **Hiding a workspace in the browser is a convenience, not the security boundary.** The server checks what it serves.
