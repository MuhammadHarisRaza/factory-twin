/**
 * Vercel function: /api/mcp — the read-only MCP server Agent Builder calls for the copilot figures
 * (server/mcp.ts). Needs ALARA_MCP_SECRET, KV_REST_API_URL and KV_REST_API_READ_ONLY_TOKEN.
 */
import { handleMcpRequest, readMcpEnv } from '../server/mcp.js';

declare const process: { env: Record<string, string | undefined> };

export async function POST(request: Request) {
  return handleMcpRequest(readMcpEnv(process.env), request);
}

export async function GET(request: Request) {
  return handleMcpRequest(readMcpEnv(process.env), request);
}
