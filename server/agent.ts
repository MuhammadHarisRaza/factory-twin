/**
 * Server-side call to the configured AI agent endpoint (the copilot's language model).
 *
 * Runs only on the server — the Vercel function api/copilot.ts in production, the Vite dev server's
 * middleware locally (vite.config.ts). The API key is read from the server environment
 * (ALARA_API_KEY, ALARA_AGENT_URL) and is never sent to the browser. The browser posts the question
 * and a snapshot of the simulated plant figures; this module forwards them and returns the agent's
 * answer text only.
 */

import type { StoreEnv } from './figures.js';
import { storeWritable, writeSnapshot } from './figures-write.js';

export type AgentEnv = {
  url?: string;
  apiKey?: string;
  /** COPILOT_FIGURES_VIA_MCP=true: the figures go to the Figures store and the agent reads them through /api/mcp (GC-014). */
  figuresViaMcp?: boolean;
  /** The Figures store, written only when figuresViaMcp is on. */
  store?: StoreEnv;
};

/** Reads the agent settings from the server environment (Vercel function and dev server alike). */
export function readAgentEnv(e: Record<string, string | undefined>): AgentEnv {
  return {
    url: e.ALARA_AGENT_URL,
    apiKey: e.ALARA_API_KEY,
    figuresViaMcp: e.COPILOT_FIGURES_VIA_MCP?.trim().toLowerCase() === 'true',
    store: { url: e.KV_REST_API_URL, token: e.KV_REST_API_TOKEN },
  };
}

export type AgentRequest = {
  question: string;
  /** Simulated plant figures and context the answer may use (built in the browser). */
  context: string;
  sessionId: string;
  conversationId?: string | null;
};

export type AgentResult =
  | { ok: true; text: string; conversationId: string | null; model: string | null }
  | { ok: false; status: number; error: string; code: string };

const MAX_QUESTION = 2000;
const MAX_CONTEXT = 12000;
/** The agent gets 30 s and is not retried (GC-015 T4). */
export const AGENT_TIMEOUT_MS = 30_000;
/** After 5 consecutive failures the agent is not called for 30 s (GC-015 T6). */
export const CIRCUIT_FAILURES = 5;
export const CIRCUIT_OPEN_MS = 30_000;

export const agentConfigured = (env: AgentEnv) => !!(env.url && env.apiKey);

/**
 * The message sent to the agent when it reads the figures through MCP: the figures are not in the
 * message; the agent calls the twin's read tools, which return the snapshot of this conversation.
 */
export function agentMessageViaMcp(question: string) {
  return [
    'You are the copilot of a digital-twin demo of a representative ceramic tile plant.',
    'For the current state of the plant, call the factory twin tools (get_production_counts, get_line_status, list_orders, list_events). They return SIMULATED demo figures exactly as shown to the presenter: say so when you use them, and never present them as measurements from the real plant.',
    'Use your own documents for questions about equipment, suppliers, manuals or contracts.',
    'If neither the tools nor your documents establish something, say that it cannot be established. Answer concisely in plain language.',
    '',
    `Question: ${question.slice(0, MAX_QUESTION)}`,
  ].join('\n');
}

/** The message sent to the agent: how to treat the demo figures, then the figures, then the question. */
export function agentMessage(question: string, context: string) {
  return [
    'You are the copilot of a digital-twin demo of a representative ceramic tile plant.',
    'The plant figures below are SIMULATED demo data, not live plant data: say so when you use them, and never present them as measurements from the real plant.',
    'Use the figures for questions about the current state of the plant; use your own documents for questions about equipment, suppliers, manuals or contracts.',
    'If neither the figures nor your documents establish something, say that it cannot be established. Answer concisely in plain language.',
    '',
    '--- Simulated plant figures (demo) ---',
    context.slice(0, MAX_CONTEXT),
    '--- End of figures ---',
    '',
    `Question: ${question.slice(0, MAX_QUESTION)}`,
  ].join('\n');
}

/** Validates a request body from the browser (anything unexpected is rejected, not forwarded). */
export function parseAgentRequest(body: unknown): AgentRequest | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const question = typeof b.question === 'string' ? b.question.trim() : '';
  const sessionId = typeof b.sessionId === 'string' ? b.sessionId.trim() : '';
  if (!question || !/^[\w-]{6,80}$/.test(sessionId)) return null;
  return {
    question: question.slice(0, MAX_QUESTION),
    context: typeof b.context === 'string' ? b.context.slice(0, MAX_CONTEXT) : '',
    sessionId,
    conversationId: typeof b.conversationId === 'string' && /^[\w-]{1,80}$/.test(b.conversationId) ? b.conversationId : null,
  };
}

const ERRORS: Record<number, string> = {
  401: 'The agent rejected the API key (revoked, expired or wrong).',
  403: 'The API key does not belong to this agent deployment.',
  404: 'The agent deployment is unpublished or suspended.',
  429: 'The agent is rate-limited — try again in a moment.',
  503: 'The agent service is unavailable.',
};

/**
 * Where the figures go for this question (GC-014, GC-016). Flag off: inside the message. Flag on:
 * written to the Figures store first (one retry inside writeSnapshot); if that fails the question
 * stops with 502 and the agent is not called, so the agent never answers without the figures.
 */
export async function routeFigures(env: AgentEnv, req: AgentRequest): Promise<'message' | 'mcp' | 'store_failed'> {
  if (!env.figuresViaMcp) return 'message';
  if (!env.store || !storeWritable(env.store)) return 'store_failed';
  try {
    await writeSnapshot(env.store, req.sessionId, req.context);
    return 'mcp';
  } catch {
    return 'store_failed';
  }
}

// ── Circuit: stop calling a failing agent for a moment ─────────────────────────────────────────
const circuit = { failures: 0, openUntil: 0 };
/** For tests. */
export function _resetAgentCircuit() {
  circuit.failures = 0;
  circuit.openUntil = 0;
}
const recordFailure = () => {
  circuit.failures += 1;
  if (circuit.failures >= CIRCUIT_FAILURES) {
    circuit.openUntil = Date.now() + CIRCUIT_OPEN_MS;
    circuit.failures = 0;
  }
};

const fail = (status: number, error: string, code: string): AgentResult => ({ ok: false, status, error, code });

/**
 * Asks the agent once. A non-2xx or empty answer is 502, no answer within 30 s is 504, an agent
 * that failed 5 times in a row is not called for 30 s (503). No failure carries a figure.
 */
export async function invokeAgent(env: AgentEnv, req: AgentRequest, message: string): Promise<AgentResult> {
  if (Date.now() < circuit.openUntil) return fail(503, 'The agent is paused after repeated failures; try again in a moment.', 'AGENT_CIRCUIT_OPEN');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), AGENT_TIMEOUT_MS);
  try {
    const res = await fetch(env.url!, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.apiKey! },
      body: JSON.stringify({
        message,
        sessionId: req.sessionId,
        conversationId: req.conversationId ?? undefined,
        metadata: { client: 'factory-twin-copilot', data: 'simulated-demo' },
        stream: false,
      }),
      signal: ctl.signal,
    });
    const json = (await res.json().catch(() => null)) as { success?: boolean; data?: { response?: unknown; conversation_id?: unknown; metadata?: { model?: unknown } } } | null;
    if (!res.ok || !json?.success) {
      recordFailure();
      return fail(502, ERRORS[res.status] ?? `The agent returned an error (HTTP ${res.status}).`, 'AGENT_FAILED');
    }
    const text = typeof json.data?.response === 'string' ? json.data.response.trim() : '';
    if (!text) {
      recordFailure();
      return fail(502, 'The agent returned an empty answer.', 'AGENT_FAILED');
    }
    circuit.failures = 0;
    return {
      ok: true,
      text,
      conversationId: typeof json.data?.conversation_id === 'string' ? json.data.conversation_id : null,
      model: typeof json.data?.metadata?.model === 'string' ? json.data.metadata.model : null,
    };
  } catch (e) {
    recordFailure();
    const aborted = e instanceof Error && e.name === 'AbortError';
    return aborted ? fail(504, 'The agent did not answer in time.', 'AGENT_TIMEOUT') : fail(502, 'The agent could not be reached.', 'AGENT_UNREACHABLE');
  } finally {
    clearTimeout(timer);
  }
}

/** One handler for both runtimes: GET reports whether an agent is configured, POST asks it. */
export async function handleCopilotRequest(env: AgentEnv, method: string, body: unknown): Promise<{ status: number; json: unknown }> {
  if (method === 'GET') return { status: 200, json: { configured: agentConfigured(env) } };
  if (method !== 'POST') return { status: 405, json: { ok: false, error: 'Method not allowed' } };
  const req = parseAgentRequest(body);
  if (!req) return { status: 400, json: { ok: false, code: 'INVALID_REQUEST', error: 'Invalid request' } };
  if (!agentConfigured(env)) return { status: 503, json: { ok: false, status: 503, code: 'AGENT_NOT_CONFIGURED', error: 'No AI agent is configured on the server.' } };
  const route = await routeFigures(env, req);
  if (route === 'store_failed')
    return { status: 502, json: { ok: false, status: 502, code: 'FIGURES_STORE_UNAVAILABLE', error: 'The plant figures could not be saved for the agent, so no answer was requested.', figures: 'none' } };
  const r = await invokeAgent(env, req, route === 'mcp' ? agentMessageViaMcp(req.question) : agentMessage(req.question, req.context));
  return r.ok ? { status: 200, json: r } : { status: r.status, json: r };
}
