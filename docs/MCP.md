# Copilot figures through MCP

How the AI agent reads the plant figures the presenter sees. Secrets are named here by their variable name only, never by value.

## How it works

There are two routes, and the flag `COPILOT_FIGURES_VIA_MCP` chooses between them.

**Flag off (the default):** the copilot works as it does today.
1. For each question, the browser builds the figures text (`agentContext`, `src/ui/copilot/agent.ts`).
2. `/api/copilot` puts the figures inside the message to the agent.

**Flag on (`COPILOT_FIGURES_VIA_MCP=true`):**
1. `/api/copilot` checks PolyX as before.
2. It writes the figures to the Figures store (Upstash Redis) under `figures:<sessionId>`, kept for 15 minutes (`server/figures-write.ts`).
3. It asks the agent the question, without the figures, together with the same `sessionId`.
4. The agent calls the twin's MCP server, `POST /api/mcp` (`server/mcp.ts`). Agent Builder sends:
   - the secret header `x-alara-mcp-secret`;
   - the conversation header `x-session-id`.
5. The MCP server reads the snapshot with the store's read-only token and returns the part that was asked for.

If the store is not configured or cannot be written (one retry), the question stops: `/api/copilot` answers **502** `FIGURES_STORE_UNAVAILABLE` with `figures: "none"`, and the agent is not called. The agent never answers without the figures.

## Tools

All four tools are read-only and take no arguments. Every figure is returned exactly as shown on screen, labelled simulated.

| Tool | Returns |
|---|---|
| `get_production_counts` | The five headline KPI cards of the Overview |
| `get_line_status` | Each line stage and the state of its equipment |
| `list_orders` | A statement that the demo holds no order records (MES and ERP are not connected) |
| `list_events` | The open issues needing attention, most severe first |

When there is no conversation, no snapshot (none sent, or older than 15 minutes) or the store is down, the tool answers HTTP 200 with an MCP tool error (`isError: true`), saying that the figures cannot be established, and carries 0 figures. It never invents them.

This is how the MCP standard reports a tool failure, and the MCP package does it this way. The tickets ask for a JSON-RPC error object; the effect is the same (an error and 0 figures).

## Copilot answers

| Status | Code | When |
|---|---|---|
| 200 | — | `{ ok, text, conversationId, model }` |
| 502 | `FIGURES_STORE_UNAVAILABLE` | Flag on and the figures could not be saved. The agent was not called. `figures: "none"` |
| 502 | `AGENT_FAILED` / `AGENT_UNREACHABLE` | The agent answered non-2xx or empty, or could not be reached |
| 503 | `AGENT_CIRCUIT_OPEN` | The agent failed 5 times in a row. It is not called for 30 s |
| 503 | `AGENT_NOT_CONFIGURED` | `ALARA_AGENT_URL` or `ALARA_API_KEY` is missing |
| 504 | `AGENT_TIMEOUT` | No answer within 30 s. Never retried |

## Logs

- **`/api/copilot`:** one line per request, with these fields:
  - `requestId`;
  - `route`;
  - `status`;
  - `polyxOutcome` (`allowed`, or the guard's code such as `MODULE_ACTION_FORBIDDEN`);
  - `durationMs`;
  - `sessionIdHash`.
- **`/api/mcp`:** one line per tool call, with these fields:
  - `route`;
  - `tool`;
  - `status` (`ok`, `no_session`, `no_figures` or `store_unavailable`);
  - `resultSize`;
  - `durationMs`;
  - `sessionIdHash`.

`sessionIdHash` is the first 16 hex characters of SHA-256 of the conversation id. To find the MCP reads of one question, search the MCP log for the copilot line's `sessionIdHash`.

Logs never carry a key, secret, token, cookie, question text or figure.

## Settings (Vercel → Settings → Environment Variables)

| Variable | Used by | Notes |
|---|---|---|
| `KV_REST_API_URL` | Copilot, MCP | Added by the Upstash integration |
| `KV_REST_API_TOKEN` | Copilot only | Read and write; never used by `/api/mcp` |
| `KV_REST_API_READ_ONLY_TOKEN` | MCP only | Read only |
| `ALARA_MCP_SECRET` | MCP | New. A long random value. The same value is entered as the `x-alara-mcp-secret` header in Agent Builder |
| `COPILOT_FIGURES_VIA_MCP` | Copilot | `true` turns the MCP route on. Leave it unset until Agent Builder is connected |

`KV_URL` and `REDIS_URL` are also added by the integration. The twin does not use them.

## Answers from `/api/mcp` before MCP

| Status | Code | When |
|---|---|---|
| 401 | `MCP_SECRET_INVALID` | The secret header is missing or wrong (compared in constant time) |
| 503 | `MCP_NOT_CONFIGURED` | `ALARA_MCP_SECRET` or the read-only store settings are missing |
| 405 | `INVALID_REQUEST` | A method other than POST |

## Connecting Agent Builder

In the Ghani Factory Twin Agent, open MCP → add a server:
- **URL:** `https://factory-twin-fs94.vercel.app/api/mcp`
- **Transport:** Streamable HTTP
- **Header:** `x-alara-mcp-secret` set to the `ALARA_MCP_SECRET` value
- **Header:** `x-session-id`, mapped from the agent call's `sessionId`

## Turning the flag on and off

- **On:** set `COPILOT_FIGURES_VIA_MCP=true` for the environment, then redeploy.
  - **Check:** a question writes `figures:<sessionId>`.
  - **Check:** the MCP log shows the tool reads with the same `sessionIdHash`.
- **Off (rollback):** remove the variable or set it to `false`, then redeploy. No code change is needed.
  - **Check:** the next question puts the figures in the message.
  - **Check:** no `figures:` key is written.

Then:
1. Check that the four tools appear.
2. Set `COPILOT_FIGURES_VIA_MCP=true` on the preview first.
3. Ask a question.
4. Check that the answer uses the on-screen figures.

The dev server (`npm run dev`) does not serve `/api/mcp`. Agent Builder must reach a deployed URL.
