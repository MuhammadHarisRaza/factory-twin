# Release checklist

Run these before every demo and every production release. **A blocking item that fails stops the release.**

## Before merging

| # | Item | How | Blocking |
|---|---|---|---|
| 1 | Production requires sign-in: `POLYX_AUTH_REQUIRED` is unset or `true` (GC-004) | `vercel env pull --environment=production .env.production.local`, then `npm run check:predemo -- .env.production.local`. Delete the pulled file afterwards; it must never be committed. | **Yes** |
| 2 | The Poly-X settings are present (`POLY_AUTH_BASE_URL`, `POLYX_CLIENT_ID`, `POLYX_REDIRECT_URI`) | Same command as item 1 | **Yes** |
| 3 | Type check and tests pass | `npm run typecheck`, `npm test`. These include the handoff-in cases (TC-010 to TC-013) and the `/api/mcp` secret cases (TC-035). | **Yes** |
| 4 | The build succeeds | `npm run build` | **Yes** |
| 5 | No key value in the built bundle or the documents (GC-034) | After `npm run build`, run `npm run scan:keys -- --env .env.production.local`, locally and against the Vercel preview build. Exit 1 (a key found) or 2 (could not scan) means **do not merge and do not deploy**. | **Yes** |
| 6 | Release gate (GC-035): tests exit 0, 0 simulation / 3D twin files changed, every video confirmed in writing | `npm run gate:release`. Record each written video confirmation in `docs/video-confirmations.json` (file, confirmedBy, date, reference). An unconfirmed video is kept out of the release. | **Yes** |
| 7 | Release notes agree with the release (GC-037) | Review `docs/RELEASE-NOTES.md` with the project owner. Each of SCOPE-003 to SCOPE-010 is delivered or not delivered, and each status matches what is merged. | **Yes** |

## Before the demo, against the deployed address (GC-038)

| # | Item | How | Blocking |
|---|---|---|---|
| 8 | Live pre-demo check | `npm run check:predemo -- --url https://factory-twin-fs94.vercel.app`. Checks: config answers; required mode; settings complete (no `POLYX_MISCONFIGURED`, TC-080); copilot refuses without a session; MCP refuses without the secret. **For the signed-in checks** (the Poly-X check and the agent answering the prepared question), copy the Cookie header from a signed-in browser into `PREDEMO_COOKIE` for that one command. Never save or share it. | **Yes** |
| 9 | Sign-in works on the deployed URL | In a private window, the sign-in form shows. Signing in with the demo account opens the Overview. | **Yes** |
| 10 | Opening from the Alara OS card (GC-038 T6) | In Alara OS, choose Ghani under Micro Apps. The Overview opens and **0 sign-in forms** are shown (`docs/RUNBOOK.md`). | Yes, once the Alara OS card uses the handoff (GC-007) |
| 11 | No-access presenter is refused | Sign in as the presenter role with no access: the No access screen shows, with Sign out. | Yes, once the role exists in Poly-X (SCOPE-003) |

## Failure rehearsal (test environment only, never production)

| # | Item | How | Expected |
|---|---|---|---|
| 12 | Handoff failure (GC-038 T7, TC-012) | Block the Poly-X redeem endpoint, then open `/api/polyx/handoff-in?ticket=<ticket>`. Allow redeem, block `/idp/token`, and try a new ticket. | Both requests answer 302 to the sign-in form within 6 s, with 0 `Set-Cookie` headers and no retry. The automated equivalents are in `server/polyx.test.ts`. |
| 13 | Poly-X unreachable (GC-038 T8, TC-077) | Block Poly-X, then send `POST /api/copilot` with a session (and `POST /api/vision`, once it is built). | 503 `AUTHZ_UPSTREAM_UNAVAILABLE`; no data served; 0 calls to the agent; the log line shows `polyxOutcome` 503. |

A release run with `POLYX_AUTH_REQUIRED=false` or `optional` fails at item 1 (`check:predemo` exits 1), and again at item 8 against the deployed address.
