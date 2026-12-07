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

If the store is not configured or cannot be written, that question falls back to the figures in the message. The presenter still gets an answer, and the function logs `figures: "message_fallback"`.

## Tools

All four tools are read-only and take no arguments. Every figure is returned exactly as shown on screen, labelled simulated.

| Tool | Returns |
|---|---|
| `get_production_counts` | The five headline KPI cards of the Overview |
| `get_line_status` | Each line stage and the state of its equipment |
| `list_orders` | A statement that the demo holds no order records (MES and ERP are not connected) |
| `list_events` | The open issues needing attention, most severe first |

When there is no conversation, no snapshot (none sent, or older than 15 minutes) or the store is down, the tool says that the figures cannot be established. It never invents them.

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

Then:
1. Check that the four tools appear.
2. Set `COPILOT_FIGURES_VIA_MCP=true` on the preview first.
3. Ask a question.
4. Check that the answer uses the on-screen figures.

The dev server (`npm run dev`) does not serve `/api/mcp`. Agent Builder must reach a deployed URL.
