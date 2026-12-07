# Release notes

**Release:** branch `gc-032-038-docs-release`, not yet merged or deployed.
**Status of these notes:** draft, to be reviewed with the project owner before the release (GC-037 T4).

**Status rule:** each capability is either **delivered** or **not delivered**.
- **Delivered** means the change that delivers it is in this release, and nothing outside the repository is still needed.
- When part of a capability is built but something outside the repository is still missing (a Poly-X role, an Alara OS listing, an Agent Builder setting, a written decision), it is **not delivered**, and the note says what is missing.

| Scope | Capability | Status | Delivered change / what is missing |
|---|---|---|---|
| SCOPE-003 | Presenter role with no access | not delivered | **Built in the app:** a signed-in user with no module permission sees the No access screen, and the server answers 403 `MODULE_ACTION_FORBIDDEN` (d1610ec, `src/auth/NoAccess.tsx`). **Missing:** the presenter role still has to be configured in Poly-X, then shown in the demo. |
| SCOPE-004 | Alara OS Micro Apps listing, opening without a second sign-in | not delivered | **Built in the app:** `GET /api/polyx/handoff-in` redeems a Poly-X handoff ticket and signs the user in (9bdee12, GC-006/GC-008). **Missing:** the Ghani card in Alara OS Micro Apps (GC-007, Alara OS team), then a live check after deployment. |
| SCOPE-005 | Floating copilot chat button | delivered | 52da8c7 (GC-009 to GC-011): `src/ui/copilot/FloatingChatButton.tsx`. It opens the same chat as the header's Ask, which stays. It shows only with copilot read, and the server still refuses a copilot call without it. |
| SCOPE-006 | Copilot answers from the application's own data | not delivered | **Built in the app:** the figures sent with each question equal the cards on screen and follow the period picked (f27afb1, GC-013). Line status and open issues are included too (fec67d5). **Missing:** the agent setup in Agent Builder (GC-025 to GC-028), and the five prepared questions correct in 3 attempts each, recorded in the acceptance test 3 form (GC-036). The demo holds no orders, so order questions are answered with "the data does not hold this" (open question for the client). |
| SCOPE-007 | Read-only MCP server over the application's data | not delivered | **Built in the app:** `POST /api/mcp` with 4 read-only tools over the Figures store (fec67d5, 26f64f4, `docs/MCP.md`). It is off by default (`COPILOT_FIGURES_VIA_MCP`). **Missing:** connecting the server to the agent in Agent Builder and turning the flag on, so the browser snapshot is replaced. |
| SCOPE-008 | Code node in the Agent Builder agent that computes every figure | not delivered | Built in Agent Builder, not in this repository. **Missing:** the code node, and the check that 100% of figures come from it. |
| SCOPE-009 | Agent running on the wAI-hosted language model | not delivered | **Set up in Alara OS:** a new agent, "Ghani Ceramics Digital Twin Agent", runs on the self-hosted Qwen3-8B (provider Model Repo, AI Studio key …qGaQ) and is published as an API. **Missing:** the agent's instructions and tools still need to be tuned and tested; then the app needs pointing at it (`ALARA_AGENT_URL`, `ALARA_API_KEY` on Vercel), followed by a check in the live app. |
| SCOPE-010 | Vision analysis of the four process videos | not delivered | **Missing:** `POST /api/vision` is not built yet (GC-029 to GC-031). It needs the vision key, and the project owner's written OK for each video (`docs/video-confirmations.json`, 0 of 7 confirmed). |

## Also in this release (supporting work, no SCOPE status)

| Change | Commit |
|---|---|
| Poly-X guard on every data route: 3 s introspection with no retry; one 5 s token exchange with no retry | d1610ec |
| A failed `GET /api/polyx/me` shows "Try again" and grants nothing | aace514, bde49d0 |
| Copilot failures with clear codes (502, 503, 504) and a circuit breaker; one log line per request with no secrets | 26f64f4 |
| As-built documents: `docs/poly-x-integration.md` and `docs/copilot-as-built.md` (SCOPE-001, SCOPE-002) | 6ad386c |
| Key scan of the built bundle and the documents (`npm run scan:keys`) | 112228c |
| Release gate (`npm run gate:release`), plus a fix to 3 date tests so `vitest run` exits 0 | 79d7ce5, c30ecba |

**Not changed:** the simulation and the 3D twin. The release gate shows 0 files changed under `src/sim`, `src/scene` and `src/twin`.
