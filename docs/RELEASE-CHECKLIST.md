# Release checklist

Run these before every demo and every production release. **A blocking item that fails stops the release.**

| # | Item | How | Blocking |
|---|---|---|---|
| 1 | Production requires sign-in: `POLYX_AUTH_REQUIRED` is unset or `true` (GC-004) | `vercel env pull --environment=production .env.production.local`, then `npm run check:predemo -- .env.production.local`. Delete the pulled file afterwards; it must never be committed. | **Yes** |
| 2 | The Poly-X settings are present (`POLY_AUTH_BASE_URL`, `POLYX_CLIENT_ID`, `POLYX_REDIRECT_URI`) | Same command as item 1 | **Yes** |
| 3 | Type check and tests pass | `npm run typecheck`, `npm test`. The tests include the handoff-in cases (TC-010 to TC-013) and, once merged, the `/api/mcp` secret cases (TC-035). A failure in any of them fails this item. | **Yes** |
| 4 | The build succeeds | `npm run build` | **Yes** |
| 4b | Release gate (GC-035): tests exit 0, 0 simulation / 3D twin files changed, every video confirmed in writing | `npm run gate:release`. Record each written video confirmation in `docs/video-confirmations.json` (file, confirmedBy, date, reference). An unconfirmed video is kept out of the release. | **Yes** |
| 4a | No key value in the built bundle or the documents (GC-034) | After `npm run build`, run `npm run scan:keys -- --env .env.production.local`. Run it locally and against the Vercel preview build before merging. Exit 1 (a key found) or 2 (could not scan) means **do not merge and do not deploy**. | **Yes** |
| 5 | Sign-in works on the deployed URL | In a private window, the sign-in form shows. Signing in with the demo account opens the Overview. | **Yes** |
| 6 | Opening from Alara OS works | Choose Ghani under Micro Apps. The Overview opens with no sign-in form (`docs/RUNBOOK.md`). | Yes, once the Alara OS card uses the handoff (GC-007) |

A release run with `POLYX_AUTH_REQUIRED=false` or `optional` fails at item 1 (`check:predemo` exits 1).
