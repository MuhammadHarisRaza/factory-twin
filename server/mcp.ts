/**
 * The read-only MCP server (GC-021 to GC-024, TAD-008): POST /api/mcp.
 *
 * Agent Builder connects to it as an MCP server and calls its four read tools while answering a
 * copilot question. Each tool returns part of the figures snapshot of the conversation, read from
 * the Figures store with the read-only token (server/figures-read.ts). Nothing here writes: no tool
 * changes the store or the plant, and this file never imports figures-write.ts (a test checks).
 *
 * Who may call it:
 * - the caller must send `x-alara-mcp-secret` equal to ALARA_MCP_SECRET (compared in constant time);
 *   a missing or wrong secret is answered 401 MCP_SECRET_INVALID before any MCP parsing;
 * - the conversation is the `x-session-id` header Agent Builder stamps from the agent call
 *   (the sessionId the Copilot function sent). Without one, the tools answer that no figures exist.
 *
 * Every figure a tool returns is a line of the snapshot, verbatim, so it equals what the presenter
 * saw. The demo has no order records, so list_orders says so rather than inventing any.
 */
import { createMcpHandler, McpServer, ProtocolError } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { parseFigures, type FigureParts, type StoreEnv } from './figures.js';
import { readSnapshot, storeReadable } from './figures-read.js';
import { logLine, sessionIdHash } from './request-log.js';

export type McpEnv = { secret?: string; store: StoreEnv };

export function readMcpEnv(e: Record<string, string | undefined>): McpEnv {
  return { secret: e.ALARA_MCP_SECRET, store: { url: e.KV_REST_API_URL, readOnlyToken: e.KV_REST_API_READ_ONLY_TOKEN } };
}

export const SECRET_HEADER = 'x-alara-mcp-secret';
export const SESSION_HEADER = 'x-session-id';
export const TOOL_NAMES = ['get_production_counts', 'get_line_status', 'list_orders', 'list_events'] as const;

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** Constant-time comparison of two strings (no early exit on the first different character). */
export function sameSecret(given: string, expected: string): boolean {
  const enc = new TextEncoder();
  const a = enc.encode(given);
  const b = enc.encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i % (a.length || 1)] ?? 0) ^ b[i];
  return diff === 0 && a.length > 0;
}

const SIMULATED_NOTE = 'These are SIMULATED demo figures from the factory twin, exactly as shown to the presenter; they are not live plant data.';

/**
 * JSON-RPC error codes (server range) returned instead of a result when there is nothing to read,
 * so the agent gets 0 figures and an explicit error (TC-038).
 */
export const NO_FIGURES = -32001;
export const STORE_UNAVAILABLE = -32002;

type Lookup =
  | { ok: true; parts: FigureParts; writtenAt: string }
  | { ok: false; code: number; status: 'no_session' | 'no_figures' | 'store_unavailable'; message: string };

async function lookup(env: McpEnv, sessionId: string | null): Promise<Lookup> {
  if (!sessionId) return { ok: false, code: NO_FIGURES, status: 'no_session', message: 'No conversation was given, so no figures are available. The figures cannot be established.' };
  try {
    const snap = await readSnapshot(env.store, sessionId);
    if (!snap) return { ok: false, code: NO_FIGURES, status: 'no_figures', message: 'No figures are stored for this conversation (none were sent, or they expired after 15 minutes). The figures cannot be established.' };
    return { ok: true, parts: parseFigures(snap.context), writtenAt: snap.writtenAt };
  } catch {
    return { ok: false, code: STORE_UNAVAILABLE, status: 'store_unavailable', message: 'The figures store could not be reached. The figures cannot be established right now.' };
  }
}

const text = (lines: string[]) => ({ content: [{ type: 'text' as const, text: lines.join('\n') }] });

const empty = z.object({}).strict();

/** One MCP server instance for one request, bound to that request's conversation. */
export function buildServer(env: McpEnv, sessionId: string | null): McpServer {
  const server = new McpServer({ name: 'ghani-factory-twin', version: '1.0.0' });
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  const tool = (name: (typeof TOOL_NAMES)[number], title: string, description: string, render: (p: FigureParts) => string[]) =>
    server.registerTool(name, { title, description, inputSchema: empty, annotations: readOnly }, async () => {
      const startedAt = Date.now();
      const r = await lookup(env, sessionId);
      const result = r.ok ? text([SIMULATED_NOTE, ...r.parts.header, `Figures captured at ${r.writtenAt}.`, '', ...render(r.parts)]) : null;
      // One read-log line per tool call: tool, outcome and size only, never a figure (GC-017 T5).
      logLine({ route: '/api/mcp', tool: name, status: r.ok ? 'ok' : r.status, resultSize: result ? result.content[0].text.length : 0, durationMs: Date.now() - startedAt, sessionIdHash: await sessionIdHash(sessionId) });
      if (!r.ok) throw new ProtocolError(r.code, r.message);
      return result!;
    });

  tool('get_production_counts', 'Production counts', 'The headline production KPIs (good output, target attainment, OEE, first-pass quality, active issues) for the current shift, plus the KPI cards of the Production, Quality or Fleet workspace for the period picked there, exactly as shown on screen.', (p) =>
    p.kpis.length || p.workspaceKpis.length
      ? [
          ...(p.kpis.length ? ['Headline KPIs (current shift):', ...p.kpis.map((k) => `- ${k}`)] : []),
          ...(p.workspaceKpis.length ? ['', `${p.workspaceKpisHeading}:`, ...p.workspaceKpis.map((k) => `- ${k}`)] : []),
        ]
      : ['No KPI figures were captured with this question.']);

  tool('get_line_status', 'Line status', 'The state of each stage of the tile line and its equipment (running, stopped, fault, planned stop and so on).', (p) =>
    p.lineStatus.length ? ['Line status:', ...p.lineStatus.map((l) => `- ${l}`)] : ['No line status was captured with this question.']);

  tool('list_orders', 'Orders', 'Production orders. The demo twin has no order records.', () => [
    'The factory twin demo holds no production or sales order records (MES and ERP are not connected). Answer that order figures cannot be established from the twin.',
  ]);

  tool('list_events', 'Open events', 'The open issues needing attention (simulated events), most severe first, with their ids.', (p) =>
    p.openIssues.length ? ['Open issues needing attention:', ...p.openIssues.map((e) => `- ${e}`)] : [p.noOpenIssues ? 'No open issues need attention.' : 'No event list was captured with this question.']);

  return server;
}

/** Serves one HTTP request to /api/mcp. */
export async function handleMcpRequest(env: McpEnv, request: Request): Promise<Response> {
  if (!env.secret?.trim() || !storeReadable(env.store)) return json(503, { ok: false, code: 'MCP_NOT_CONFIGURED', error: 'The MCP server is not configured on this deployment.' });
  if (!sameSecret(request.headers.get(SECRET_HEADER) ?? '', env.secret.trim())) return json(401, { ok: false, code: 'MCP_SECRET_INVALID', error: 'Missing or invalid MCP secret.' });
  if (request.method !== 'POST') return json(405, { ok: false, code: 'INVALID_REQUEST', error: 'Only POST is served.' });
  const handler = createMcpHandler(
    (ctx) => {
      const raw = (ctx.requestInfo ?? request).headers.get(SESSION_HEADER)?.trim() ?? '';
      return buildServer(env, raw || null);
    },
    { maxRequestBodySize: 64 * 1024 },
  );
  // Not closed here: the reply may still be streaming when fetch resolves, and the handler holds
  // nothing between requests (one stateless instance per request).
  return handler.fetch(request);
}
