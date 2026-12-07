/**
 * Vercel function: /api/copilot — the browser's only route to the AI agent. The API key stays in the
 * project's environment variables (ALARA_API_KEY, ALARA_AGENT_URL) and is never returned. With
 * COPILOT_FIGURES_VIA_MCP=true the figures are written to the Figures store (KV_REST_API_URL,
 * KV_REST_API_TOKEN) and the agent reads them through /api/mcp. When PolyX sign-in is on, the caller
 * must be signed in with a role that grants copilot:read (server/polyx.ts). One log line per request
 * (server/copilot-route.ts).
 */
import { readAgentEnv } from '../server/agent.js';
import { serveCopilot } from '../server/copilot-route.js';
import { pickHeaders, readPolyxEnv, toResponse } from '../server/polyx.js';

declare const process: { env: Record<string, string | undefined> };

async function serve(request: Request) {
  const { refused, result } = await serveCopilot(readAgentEnv(process.env), readPolyxEnv(process.env), request.method, pickHeaders(request.headers), () => request.json().catch(() => null));
  return refused ? toResponse(result) : Response.json(result.json, { status: result.status, headers: { 'cache-control': 'no-store' } });
}

export const GET = serve;
export const POST = serve;
