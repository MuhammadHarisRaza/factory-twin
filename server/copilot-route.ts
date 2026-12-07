/**
 * The /api/copilot request as both runtimes serve it (Vercel function and dev server): PolyX guard
 * first, then the agent (server/agent.ts), then exactly one log line (GC-017) with requestId, route,
 * status, polyxOutcome, durationMs and sessionIdHash.
 */
import { handleCopilotRequest, type AgentEnv } from './agent.js';
import { guardCopilot, type HttpResult, type PolyxEnv, type RequestHeaders } from './polyx.js';
import { logLine, newRequestId, sessionIdHash } from './request-log.js';

export type CopilotOutcome = { refused: boolean; result: HttpResult };

const outcomeOf = (r: HttpResult) => {
  const code = (r.json as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : `HTTP_${r.status}`;
};

export async function serveCopilot(agentEnv: AgentEnv, polyxEnv: PolyxEnv, method: string, headers: RequestHeaders, readBody: () => Promise<unknown>): Promise<CopilotOutcome> {
  const startedAt = Date.now();
  const requestId = newRequestId();
  let sessionId: string | null = null;
  let polyxOutcome = 'allowed';
  let out: CopilotOutcome;
  try {
    const refused = await guardCopilot(polyxEnv, method, headers);
    if (refused) {
      polyxOutcome = outcomeOf(refused);
      out = { refused: true, result: refused };
    } else {
      const body = method === 'POST' ? await readBody() : null;
      const sid = (body as { sessionId?: unknown } | null)?.sessionId;
      sessionId = typeof sid === 'string' ? sid : null;
      out = { refused: false, result: await handleCopilotRequest(agentEnv, method, body) };
    }
  } catch {
    out = { refused: false, result: { status: 500, json: { ok: false, status: 500, code: 'INTERNAL_ERROR', error: 'The copilot request failed.' } } };
  }
  logLine({ requestId, route: '/api/copilot', status: out.result.status, polyxOutcome, durationMs: Date.now() - startedAt, sessionIdHash: await sessionIdHash(sessionId) });
  return out;
}
