# Copilot (as built)

This document describes the copilot as built in this repository (GC-033).
- It covers FR-14, FR-15, FR-21 and FR-22 of the client's RFP and names the file that implements each requirement.
- Every named file exists, and a test checks this (`scripts/as-built-docs.test.ts`, TC-003).
- Keys and secrets are named by their variable name or label only, never by value.

## 1. Requirements and the files that implement them

| FR | Requirement (RFP) | Implemented in | How |
|---|---|---|---|
| FR-14 | The copilot is shown only to a user who holds the copilot read permission | `src/app/Shell.tsx`, `src/app/CopilotDrawer.tsx`, `src/ui/copilot/FloatingChatButton.tsx`, `src/auth/store.ts` | The header's Ask button, the drawer, the floating chat button and the Copilot workspace each check `useCan('copilot')`. See section 3. |
| FR-15 | The copilot read permission is checked on the server on every copilot call | `api/copilot.ts`, `server/copilot-route.ts`, `server/polyx.ts` | Every `GET` and `POST /api/copilot` runs the Poly-X guard for copilot read before anything else. See section 4. |
| FR-21 | The system calls the Agent Builder agent through its invoke URL, held in the `ALARA_AGENT_URL` setting | `server/agent.ts`, `api/copilot.ts` | `readAgentEnv` reads `ALARA_AGENT_URL`, and `invokeAgent` posts to it. See section 5. |
| FR-22 | The agent API key is held on the server only | `server/agent.ts`, `api/copilot.ts` | The key, `ALARA_API_KEY`, is read on the server and sent only in the `x-api-key` header to the agent. It is never returned to the browser or logged. See section 5. |

**Gaps:** none. If a review finds a requirement with no implementing file, it is recorded here as a **scope change request**, without an implemented marker.

## 2. The Ask button and the drawer

**Files:** `src/app/Shell.tsx`, `src/app/CopilotDrawer.tsx`, `src/ui/copilot/CopilotPanel.tsx`, `src/ui/copilot/store.ts`, `src/ui/copilot/FloatingChatButton.tsx`

There are three ways in, and all of them open **one** chat (`useApp.copilotOpen`):
- the header's **Ask** button on every workspace;
- the **floating chat button** in the lower-right corner;
- links on the pages, for example "Ask the copilot" next to a chart.

**How a question is answered:**
1. The chat opens in the drawer, or focuses the Copilot workspace when that is on screen.
2. Each question is answered by the rule-based copilot (`src/intel/copilot.ts`) from the simulated plant.
3. When an agent is configured on the server, the agent's answer is shown as well.

**What goes with each question:** the plant figures on screen, built by `agentContext` in `src/ui/copilot/agent.ts`:
- the headline KPI cards;
- the cards of the Production, Quality or Fleet workspace for the period picked there;
- the line status;
- the open issues.

All of them are labelled as simulated demo data.

## 3. Shown only with copilot read

**Files:** `src/auth/store.ts` (`canOf`, `useCan`), `src/app/Shell.tsx`, `src/app/CopilotDrawer.tsx`, `src/ui/copilot/FloatingChatButton.tsx`, `src/auth/modules.ts`

**The permission comes from `GET /api/polyx/me`:**
- Without copilot read, the Ask button and the floating button are not rendered, the drawer does not open, and the Copilot workspace is not offered.
- A failed `GET /api/polyx/me` grants nothing.

**Hiding the copilot in the browser is a convenience only.** The server check in section 4 is the boundary.

## 4. The server check

**Files:** `api/copilot.ts`, `server/copilot-route.ts`, `server/polyx.ts` (`guardRoute`, `guardCopilot`)

`serveCopilot` runs the Poly-X guard for copilot read on every `/api/copilot` request, before the body is read:

| Situation | Answer |
|---|---|
| No session | 401 `TOKEN_REQUIRED` |
| Token expired | 401 `ACCESS_TOKEN_EXPIRED` |
| No copilot read | 403 `MODULE_ACTION_FORBIDDEN` (`module: "copilot"`, `access: "read"`) |
| Cross-site POST | 403 `FORBIDDEN_ORIGIN` |
| Poly-X unreachable | 503 `AUTHZ_UPSTREAM_UNAVAILABLE` |

On any refusal, no request reaches the agent and no figures are written.

Each request writes one log line with `requestId`, `route`, `status`, `polyxOutcome`, `durationMs` and `sessionIdHash`. Keys, cookies, the question and the figures are never logged.

## 5. The call to the agent

**Files:** `server/agent.ts` (`readAgentEnv`, `invokeAgent`, `handleCopilotRequest`), `api/copilot.ts`

**How the call is made:**
1. The server posts `{ message, sessionId, conversationId }` to the URL in `ALARA_AGENT_URL`.
2. The agent key, `ALARA_API_KEY`, goes in the `x-api-key` header. Both settings are server-only Vercel variables, and the key is marked sensitive.
3. The browser receives `{ ok, text, conversationId, model }` and never sees the key.

**Limits on the call:**
- It gets 30 s and is never retried. A timeout answers 504.
- A failed or empty agent answer is 502.
- After 5 failures in a row, the agent is not called for 30 s (503).
- No failure carries a figure.

**Figures through MCP (flag `COPILOT_FIGURES_VIA_MCP`, off by default):**
- When the flag is on, the figures are written to the Figures store and the agent reads them through the read-only MCP server.
- If the store cannot be written, the answer is 502 with `figures: "none"`, and the agent is not called.
- Details are in `docs/MCP.md`.

## 6. Settings (per Vercel environment, names only)

| Variable | Meaning |
|---|---|
| `ALARA_AGENT_URL` | The Agent Builder invoke URL of the Ghani Factory Twin Agent |
| `ALARA_API_KEY` | The agent API key (sensitive). Named by label and last 4 characters only. |
| `COPILOT_FIGURES_VIA_MCP` | `true` turns on the MCP route for figures |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | The Figures store, written by the copilot only |

The settings for the MCP server are listed in `docs/MCP.md`.
