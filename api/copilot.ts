/**
 * Vercel function: /api/copilot — the browser's only route to the AI agent. The API key stays in the
 * project's environment variables (ALARA_API_KEY, ALARA_AGENT_URL) and is never returned. With
 * COPILOT_FIGURES_VIA_MCP=true the figures are written to the Figures store (KV_REST_API_URL,
 * KV_REST_API_TOKEN) and the agent reads them through /api/mcp. When PolyX
 * sign-in is on, the caller must be signed in with a role that grants copilot:read (server/polyx.ts).
 */
import { handleCopilotRequest, readAgentEnv } from '../server/agent.js';
import { guardCopilot, pickHeaders, readPolyxEnv, toResponse } from '../server/polyx.js';

declare const process: { env: Record<string, string | undefined> };

const env = () => readAgentEnv(process.env);

const reply = (r: { status: number; json: unknown }) => Response.json(r.json, { status: r.status, headers: { 'cache-control': 'no-store' } });

async function guarded(request: Request, run: () => Promise<{ status: number; json: unknown }>) {
  const refused = await guardCopilot(readPolyxEnv(process.env), request.method, pickHeaders(request.headers));
  return refused ? toResponse(refused) : reply(await run());
}

export async function GET(request: Request) {
  return guarded(request, () => handleCopilotRequest(env(), 'GET', null));
}

export async function POST(request: Request) {
  return guarded(request, async () => handleCopilotRequest(env(), 'POST', await request.json().catch(() => null)));
}
