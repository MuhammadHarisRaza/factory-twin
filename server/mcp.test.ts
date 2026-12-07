import mcpSource from './mcp.ts?raw';
import readerSource from './figures-read.ts?raw';
import functionSource from '../api/mcp.ts?raw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest, readMcpEnv, sameSecret, TOOL_NAMES, type McpEnv } from './mcp';
import { HEADINGS } from './figures';

const SECRET = 'mcp-secret-value-1234';
const env: McpEnv = { secret: SECRET, store: { url: 'https://store.example', readOnlyToken: 'ro-token' } };
const SID = 'twin-abc123-xyz';
const FIGURES = [
  'Plant: Ghani Ceramics (representative plant, simulated) · Line 1',
  HEADINGS.kpis,
  '- Good output: 12 480 tiles · target 13 000 · Behind',
  HEADINGS.lineStatus,
  '- Pressing: E-PRS1 Running, E-PRS2 Fault',
  HEADINGS.openIssues,
  '- EV-0012 · critical · Press 2 hydraulic fault',
].join('\n');

type StoreCall = { auth: string; cmd: unknown[] };
function mockStore(result: () => unknown | Promise<unknown>) {
  const calls: StoreCall[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    calls.push({ auth: (init.headers as Record<string, string>).authorization, cmd: JSON.parse(String(init.body)) });
    const r = await result();
    return r instanceof Response ? r : Response.json({ result: r });
  }));
  return calls;
}
const stored = () => JSON.stringify({ v: 1, context: FIGURES, writtenAt: '2026-12-07T10:00:00.000Z' });

const post = (body: unknown, headers: Record<string, string> = {}, e = env) =>
  handleMcpRequest(e, new Request('https://app.example/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', 'x-alara-mcp-secret': SECRET, 'x-session-id': SID, ...headers },
    body: JSON.stringify(body),
  }));

/** The JSON-RPC message of a response, whether sent as JSON or as one SSE event. */
async function rpc(res: Response): Promise<{ result?: any; error?: any }> {
  const text = await res.text();
  const data = text.split('\n').find((l) => l.startsWith('data: '));
  return JSON.parse(data ? data.slice(6) : text);
}
const call = (name: string, headers: Record<string, string> = {}) => post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: {} } }, headers);
const textOf = async (res: Response) => (await rpc(res)).result.content.map((c: { text: string }) => c.text).join('\n') as string;

let logs: string[];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'info').mockImplementation((l: unknown) => void logs.push(String(l)));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('MCP server: who may call it (GC-022)', () => {
  it('reads its settings: the secret and the read-only store token only', () => {
    expect(readMcpEnv({ ALARA_MCP_SECRET: 's', KV_REST_API_URL: 'u', KV_REST_API_TOKEN: 'rw', KV_REST_API_READ_ONLY_TOKEN: 'ro' })).toEqual({ secret: 's', store: { url: 'u', readOnlyToken: 'ro' } });
  });

  it('answers 401 MCP_SECRET_INVALID to a missing or wrong secret, before reading anything (TC-040)', async () => {
    const calls = mockStore(stored);
    for (const secret of ['', 'wrong', SECRET.slice(0, -1), `${SECRET}x`]) {
      const res = await call('get_production_counts', { 'x-alara-mcp-secret': secret });
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ ok: false, code: 'MCP_SECRET_INVALID' });
    }
    expect(calls).toHaveLength(0);
  });

  it('answers 503 when the secret or the store is not configured', async () => {
    mockStore(stored);
    expect((await call('get_production_counts')).status).toBe(200);
    expect((await post({}, {}, { ...env, secret: '' })).status).toBe(503);
    expect((await post({}, {}, { secret: SECRET, store: { url: 'https://store.example' } })).status).toBe(503);
  });

  it('compares secrets exactly', () => {
    expect(sameSecret(SECRET, SECRET)).toBe(true);
    expect(sameSecret('', '')).toBe(false);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('ab', 'abc')).toBe(false);
    expect(sameSecret('abcd', 'abc')).toBe(false);
  });
});

describe('MCP server: the read tools (GC-021, GC-023)', () => {
  it('lists exactly the four read tools, each marked read-only and taking no arguments (TC-041)', async () => {
    mockStore(stored);
    const { result } = await rpc(await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }));
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual([...TOOL_NAMES]);
    for (const t of result.tools) {
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(t.inputSchema).toMatchObject({ type: 'object', properties: {} });
    }
  });

  it('initialises as ghani-factory-twin', async () => {
    mockStore(stored);
    const { result } = await rpc(await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent-builder', version: '1' } } }));
    expect(result.serverInfo.name).toBe('ghani-factory-twin');
    expect(result.capabilities.tools).toBeDefined();
  });

  it('returns the figures of the stamped conversation, verbatim and labelled simulated (TC-042)', async () => {
    const calls = mockStore(stored);
    const counts = await textOf(await call('get_production_counts'));
    expect(counts).toMatch(/SIMULATED demo figures/);
    expect(counts).toContain('- Good output: 12 480 tiles · target 13 000 · Behind');
    expect(counts).not.toContain('E-PRS2');
    expect(await textOf(await call('get_line_status'))).toContain('- Pressing: E-PRS1 Running, E-PRS2 Fault');
    expect(await textOf(await call('list_events'))).toContain('- EV-0012 · critical · Press 2 hydraulic fault');
    for (const c of calls) {
      expect(c.cmd).toEqual(['GET', `figures:${SID}`]);
      expect(c.auth).toBe('Bearer ro-token');
    }
  });

  it('get_production_counts also returns the workspace cards for the period on screen, verbatim (GC-013, TC-044)', async () => {
    const withWorkspace = [FIGURES, 'Workspace KPIs (Production, Today, simulated):', '- Good output: 30 120 tiles · target 31 000 · Behind', '- Reject rate: 2.4 %'].join('\n');
    mockStore(() => JSON.stringify({ v: 1, context: withWorkspace, writtenAt: '2026-12-07T10:00:00.000Z' }));
    const text = await textOf(await call('get_production_counts'));
    expect(text).toContain('- Good output: 12 480 tiles · target 13 000 · Behind');
    expect(text).toContain('Workspace KPIs (Production, Today, simulated):');
    expect(text).toContain('- Good output: 30 120 tiles · target 31 000 · Behind');
    expect(text).toContain('- Reject rate: 2.4 %');
  });

  it('says the demo holds no orders instead of inventing any', async () => {
    mockStore(stored);
    expect(await textOf(await call('list_orders'))).toMatch(/no production or sales order records/);
  });

  it('answers HTTP 200 with an error and 0 figures when the conversation is missing, unknown or expired, or the store is down (TC-038)', async () => {
    const isErrorWithout = async (res: Response, pattern: RegExp) => {
      expect(res.status).toBe(200);
      const r = await rpc(res);
      expect(r.error ?? r.result?.isError).toBeTruthy();
      const body = JSON.stringify(r);
      expect(body).toMatch(pattern);
      expect(body).not.toMatch(/12 480|E-PRS|EV-0012/);
    };
    const calls = mockStore(stored);
    await isErrorWithout(await call('get_production_counts', { 'x-session-id': '' }), /cannot be established/);
    expect(calls).toHaveLength(0);

    mockStore(() => null);
    await isErrorWithout(await call('get_production_counts', { 'x-session-id': 'S-UNKNOWN-1' }), /No figures are stored for this conversation/);

    mockStore(() => new Response('', { status: 500 }));
    await isErrorWithout(await call('get_line_status'), /could not be reached/);
  });

  it('logs one read line per tool call with tool, status, size and hashed session, never a figure (GC-017 T5)', async () => {
    mockStore(stored);
    await rpc(await call('list_events'));
    mockStore(() => null);
    await rpc(await call('get_production_counts'));
    expect(logs).toHaveLength(2);
    const [ok, missing] = logs.map((l) => JSON.parse(l));
    expect(ok).toMatchObject({ route: '/api/mcp', tool: 'list_events', status: 'ok' });
    expect(ok.resultSize).toBeGreaterThan(0);
    expect(missing).toMatchObject({ tool: 'get_production_counts', status: 'no_figures', resultSize: 0 });
    expect(ok.sessionIdHash).toMatch(/^[0-9a-f]{16}$/);
    for (const l of logs) expect(l).not.toMatch(new RegExp(`${SID}|EV-0012|${SECRET}|ro-token`));
  });

  it('reads only one conversation: another session id gets that conversation, never this one', async () => {
    const calls = mockStore(() => null);
    await rpc(await call('get_production_counts', { 'x-session-id': 'twin-other-999' }));
    expect(calls[0].cmd).toEqual(['GET', 'figures:twin-other-999']);
  });

  it('rejects an unknown tool', async () => {
    mockStore(stored);
    const r = await rpc(await call('delete_everything'));
    expect(r.error ?? r.result?.isError).toBeTruthy();
  });
});

describe('MCP server is read-only (GC-024)', () => {
  it('never issues a store command other than GET', async () => {
    const calls = mockStore(stored);
    for (const name of TOOL_NAMES) await rpc(await call(name));
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map((c) => c.cmd[0]))).toEqual(new Set(['GET']));
  });

  it('does not import the writer or the read-write token', () => {
    const code = (f: string) => f.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const src = [mcpSource, readerSource, functionSource].map(code).join('\n');
    expect(src).not.toMatch(/figures-write|writeSnapshot|KV_REST_API_TOKEN\b/);
  });
});
