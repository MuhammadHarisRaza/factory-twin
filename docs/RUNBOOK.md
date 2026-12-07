# Runbook

Operational notes for the deployed factory twin. Secrets are named here by their variable name only, never by value.

## Opening from Alara OS: `GET /api/polyx/handoff-in` (GC-006)

When Ghani is chosen in Alara OS Micro Apps, Alara OS has PolyX mint a single-use ticket for this app (slug `ghani`, valid 120 seconds) and opens:

```
https://factory-twin-fs94.vercel.app/api/polyx/handoff-in?ticket=<ticket>
```

The route (`server/polyx.ts`, `handoffIn`) works as follows:
1. It makes a PKCE verifier, challenge and state inside the request. Nothing is stored.
2. It calls PolyX `POST /idp/handoff/redeem` with `{ ticket, client_id, redirect_uri, state, code_challenge, code_challenge_method: "S256" }`.
3. It swaps the returned code at `POST /idp/token`, using the same exchange as the sign-in form.
4. It sets the usual httpOnly session cookies and redirects to the app.

Each PolyX call has a 5 s timeout and is never retried, because the ticket and the code are single use. Every redirect carries `Referrer-Policy: no-referrer`.

The ticket is the proof that the opening came from Alara OS. Typing the address without a valid ticket never signs anyone in.

| Outcome (log `outcome`) | When | Redirect | Cookies |
|---|---|---|---|
| `signed_in` | Ticket redeemed and code exchanged | `/` (the app) | Session cookies set |
| `no_ticket` | No `ticket` parameter, or not an opaque ticket string | `/` (sign-in form) | None |
| `refused` | PolyX refused the ticket (expired, reused, not for this app, no access), asked for another step (workspace choice, two-step code), or the `state` did not match | `/` (sign-in form) | None |
| `unreachable` | PolyX did not answer within 5 s, or answered 5xx, at redeem or at the exchange | `/` (sign-in form) | None |
| `exchange_failed` | PolyX refused the code at `/idp/token` | `/` (sign-in form) | None |
| `not_enabled` | Sign-in is disabled (`POLYX_AUTH_REQUIRED=false`) or misconfigured | `/` | None |

**Logging:** one JSON line per opening, with `route`, `requestId`, `outcome` and `durationMs`. The ticket, the query string, the code and the tokens are never logged.

**Settings it reads** are the existing PolyX ones, per environment in Vercel:
- `POLY_AUTH_BASE_URL`
- `POLYX_CLIENT_ID`
- `POLYX_REDIRECT_URI`
- `POLYX_AUTH_REQUIRED`

The route adds no new key or secret.

**Outside this repository:**
- **PolyX side:** handoff enabled, app slug `ghani`, callback `https://factory-twin-fs94.vercel.app/api/polyx/callback` registered, and destination set to this app.
- **Alara OS side:** the Ghani Micro Apps card must use the handoff. Until it does, the card opens the plain address and shows the sign-in form when nobody is signed in.

**Checking it:** sign in to Alara OS, open Micro Apps and choose Ghani. Expected:
- the Overview opens with no sign-in form;
- the function log shows `outcome: "signed_in"`.

Opening the plain address in a private window must show the sign-in form.

## Production sign-in setting (GC-004)

`POLYX_AUTH_REQUIRED` must be unset or `true` in the **production** environment.

| Value | Effect |
|---|---|
| unset or `true` | Sign-in required. **The only allowed values in production.** |
| `optional` | Anyone with the link sees the app without signing in. Not allowed in production. |
| `false` | No sign-in at all. Not allowed in production. |

`npm run check:predemo` fails (exit 1, naming `POLYX_AUTH_REQUIRED`) for `false` or `optional`, and when a Poly-X setting is missing. A missing setting would lock the app with `POLYX_MISCONFIGURED`.

Run it before every demo with the production values. It is item 1 of `docs/RELEASE-CHECKLIST.md`. It prints variable names and verdicts only, never a value.
