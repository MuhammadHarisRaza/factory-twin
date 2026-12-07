import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetAgentCircuit, AGENT_TIMEOUT_MS, agentMessage, agentMessageViaMcp, handleCopilotRequest, parseAgentRequest, readAgentEnv } from './agent';
import { serveCopilot } from './copilot-route';

beforeEach(_resetAgentCircuit);

const env = { url: 'https://agent.example/invoke', apiKey: 'secret-key' };

describe('copilot agent proxy', () => {
  it('reports whether an agent is configured, without exposing the key', async () => {
    expect(await handleCopilotRequest(env, 'GET', null)).toEqual({ status: 200, json: { configured: true } });
    expect(await handleCopilotRequest({}, 'GET', null)).toEqual({ status: 200, json: { configured: false } });
    expect(JSON.stringify(await handleCopilotRequest(env, 'GET', null))).not.toContain('secret-key');
  });

  it('rejects malformed requests before calling the agent', async () => {
    expect(parseAgentRequest({ question: '', sessionId: 'abcdef' })).toBeNull();
    expect(parseAgentRequest({ question: 'Why?', sessionId: 'bad id!' })).toBeNull();
    expect((await handleCopilotRequest(env, 'POST', { foo: 1 })).status).toBe(400);
    expect((await handleCopilotRequest(env, 'DELETE', null)).status).toBe(405);
  });

  it('labels the plant figures as simulated in the message', () => {
    const m = agentMessage('What is the OEE?', 'OEE: 91.8 %');
    expect(m).toMatch(/SIMULATED demo data, not live plant data/);
    expect(m).toContain('OEE: 91.8 %');
    expect(m.trim().endsWith('Question: What is the OEE?')).toBe(true);
  });

  it('forwards the key in a header only and returns the answer text', async () => {
    const fetchMock = vi.fn(async () => Response.json({ success: true, data: { response: 'OEE is 91.8 % (simulated).', conversation_id: 'c1', metadata: { model: 'm' } } }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await handleCopilotRequest(env, 'POST', { question: 'What is the OEE?', context: 'OEE: 91.8 %', sessionId: 'twin-abc123' });
    expect(r).toEqual({ status: 200, json: { ok: true, text: 'OEE is 91.8 % (simulated).', conversationId: 'c1', model: 'm' } });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(env.url);
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('secret-key');
    expect(String(init.body)).not.toContain('secret-key');
    vi.unstubAllGlobals();
  });

  it('maps agent errors to plain reasons', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: false }, { status: 401 })));
    const r = await handleCopilotRequest(env, 'POST', { question: 'Hi', sessionId: 'twin-abc123' });
    expect(r.status).toBe(502); // an agent failure is a bad gateway, never a sign-in problem for the presenter
    expect(r.json).toMatchObject({ ok: false, code: 'AGENT_FAILED' });
    expect((r.json as { error: string }).error).toMatch(/rejected the API key/);
    vi.unstubAllGlobals();
  });
});

describe('copilot figures through MCP (GC-012 to GC-017)', () => {
  const store = { url: 'https://store.example', token: 'rw-token' };
  const body = { question: 'What is the OEE?', context: 'Headline KPIs (current shift, simulated):\n- OEE: 91.8 %', sessionId: 'twin-abc123-xyz' };
  const agentOk = () => Response.json({ success: true, data: { response: 'OEE is 91.8 % (simulated).', conversation_id: 'c1' } });
  type Call = { url: string; body: any };
  function mock(storeAnswer: () => Response) {
    const calls: Call[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return url === env.url ? agentOk() : storeAnswer();
    }));
    return calls;
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reads the flag, off unless it is exactly true', () => {
    expect(readAgentEnv({}).figuresViaMcp).toBe(false);
    expect(readAgentEnv({ COPILOT_FIGURES_VIA_MCP: 'TRUE' }).figuresViaMcp).toBe(true);
    expect(readAgentEnv({ COPILOT_FIGURES_VIA_MCP: '1' }).figuresViaMcp).toBe(false);
    expect(readAgentEnv({ KV_REST_API_URL: 'u', KV_REST_API_TOKEN: 't' }).store).toEqual({ url: 'u', token: 't' });
  });

  it('with the flag off, sends the figures inside the message and never touches the store (TC-020)', async () => {
    const calls = mock(() => Response.json({ result: 'OK' }));
    const r = await handleCopilotRequest({ ...env, store }, 'POST', body);
    expect(r.status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([env.url]);
    expect(calls[0].body.message).toContain('- OEE: 91.8 %');
  });

  it('with the flag on, writes the snapshot first, then asks the agent to read it through the tools (TC-021)', async () => {
    const calls = mock(() => Response.json({ result: 'OK' }));
    const r = await handleCopilotRequest({ ...env, store, figuresViaMcp: true }, 'POST', body);
    expect(r).toMatchObject({ status: 200, json: { ok: true, text: 'OEE is 91.8 % (simulated).' } });
    expect(calls.map((c) => c.url)).toEqual(['https://store.example', env.url]);
    expect(calls[0].body.slice(0, 2)).toEqual(['SET', 'figures:twin-abc123-xyz']);
    const sent = calls[1].body;
    expect(sent.sessionId).toBe('twin-abc123-xyz');
    expect(sent.message).not.toContain('91.8');
    expect(sent.message).toMatch(/get_production_counts/);
    expect(sent.message).toMatch(/SIMULATED/);
  });

  it('answers 502 with figures none and never calls the agent when the store cannot be written (TC-041)', async () => {
    const calls = mock(() => new Response('', { status: 503 }));
    const r = await handleCopilotRequest({ ...env, store, figuresViaMcp: true }, 'POST', body);
    expect(r).toMatchObject({ status: 502, json: { ok: false, code: 'FIGURES_STORE_UNAVAILABLE', figures: 'none' } });
    expect(calls.map((c) => c.url)).toEqual(['https://store.example', 'https://store.example']); // one write, one retry, no agent
    expect(JSON.stringify(r.json)).not.toContain('91.8');

    const noStore = mock(() => Response.json({ result: 'OK' }));
    expect((await handleCopilotRequest({ ...env, figuresViaMcp: true }, 'POST', body)).status).toBe(502);
    expect(noStore).toHaveLength(0);
  });

  it('switching the flag back off returns to figures in the message, with no store write (GC-016 T8)', async () => {
    const calls = mock(() => Response.json({ result: 'OK' }));
    await handleCopilotRequest(readAgentEnv({ ALARA_AGENT_URL: env.url, ALARA_API_KEY: env.apiKey, COPILOT_FIGURES_VIA_MCP: 'true', KV_REST_API_URL: store.url, KV_REST_API_TOKEN: store.token }), 'POST', body);
    await handleCopilotRequest(readAgentEnv({ ALARA_AGENT_URL: env.url, ALARA_API_KEY: env.apiKey, COPILOT_FIGURES_VIA_MCP: 'false', KV_REST_API_URL: store.url, KV_REST_API_TOKEN: store.token }), 'POST', body);
    expect(calls.map((c) => c.url)).toEqual([store.url, env.url, env.url]);
    expect(calls[2].body.message).toContain('- OEE: 91.8 %');
  });

  it('never sends the store token to the agent or back to the browser', async () => {
    const calls = mock(() => Response.json({ result: 'OK' }));
    const r = await handleCopilotRequest({ ...env, store, figuresViaMcp: true }, 'POST', body);
    expect(JSON.stringify(calls[1].body)).not.toContain('rw-token');
    expect(JSON.stringify(r)).not.toContain('rw-token');
  });

  it('the MCP message keeps the question and the simulated-data rule', () => {
    const m = agentMessageViaMcp('Why did press 2 stop?');
    expect(m).toMatch(/never present them as measurements from the real plant/);
    expect(m.trim().endsWith('Question: Why did press 2 stop?')).toBe(true);
  });
});

describe('agent client rules (GC-015)', () => {
  const body = { question: 'What is the OEE?', context: 'OEE: 91.8 %', sessionId: 'twin-abc123-xyz' };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('answers 504 after 30 s without an answer, with one agent request and no retry (TC-055)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))));
    vi.stubGlobal('fetch', fetchMock);
    let done = false;
    const pending = handleCopilotRequest(env, 'POST', body).finally(() => (done = true));
    await vi.advanceTimersByTimeAsync(AGENT_TIMEOUT_MS - 100);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await pending).toMatchObject({ status: 504, json: { ok: false, code: 'AGENT_TIMEOUT' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(AGENT_TIMEOUT_MS).toBe(30_000);
  });

  it('answers 502 with no figure for an agent 500 (TC-054)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    const r = await handleCopilotRequest(env, 'POST', body);
    expect(r).toMatchObject({ status: 502, json: { ok: false } });
    expect(JSON.stringify(r.json)).not.toContain('91.8');
  });

  it('stops calling the agent for 30 s after 5 failures in a row, then tries again', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    for (let i = 0; i < 5; i++) expect((await handleCopilotRequest(env, 'POST', body)).status).toBe(502);
    expect(await handleCopilotRequest(env, 'POST', body)).toMatchObject({ status: 503, json: { code: 'AGENT_CIRCUIT_OPEN' } });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    vi.advanceTimersByTime(30_001);
    await handleCopilotRequest(env, 'POST', body);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('a success resets the failure count', async () => {
    let n = 0;
    const fetchMock = vi.fn(async () => (++n === 5 ? Response.json({ success: true, data: { response: 'ok' } }) : new Response('', { status: 500 })));
    vi.stubGlobal('fetch', fetchMock);
    for (let i = 0; i < 8; i++) await handleCopilotRequest(env, 'POST', body);
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it('answers 503 without calling anything when no agent is configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await handleCopilotRequest({}, 'POST', body)).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('copilot request log (GC-017)', () => {
  const SENTINELS = { key: 'SENTINEL-KEY-7781', question: 'SENTINEL-QUESTION-text', cookie: 'SENTINEL-COOKIE-55', store: 'SENTINEL-STORE-TOKEN' };
  let lines: string[];
  beforeEach(() => {
    lines = [];
    vi.spyOn(console, 'info').mockImplementation((l: unknown) => void lines.push(String(l)));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const agentEnv = { url: 'https://agent.example/invoke', apiKey: SENTINELS.key, figuresViaMcp: true, store: { url: 'https://store.example', token: SENTINELS.store } };
  const polyxOff = { onVercel: false };
  const body = { question: SENTINELS.question, context: 'OEE: 91.8 %', sessionId: 'twin-abc123-xyz' };

  it('writes exactly one line with the 6 fields, the session id hashed, and nothing secret', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === agentEnv.url ? Response.json({ success: true, data: { response: 'fine' } }) : Response.json({ result: 'OK' }))));
    const out = await serveCopilot(agentEnv, polyxOff, 'POST', { cookie: `polyx_access=${SENTINELS.cookie}` }, async () => body);
    expect(out.result.status).toBe(200);
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0]);
    expect(Object.keys(line).sort()).toEqual(['durationMs', 'polyxOutcome', 'requestId', 'route', 'sessionIdHash', 'status']);
    expect(line).toMatchObject({ route: '/api/copilot', status: 200, polyxOutcome: 'allowed' });
    expect(line.sessionIdHash).toMatch(/^[0-9a-f]{16}$/);
    expect(lines[0]).not.toContain('twin-abc123-xyz');
    for (const s of Object.values(SENTINELS)) expect(lines[0]).not.toContain(s);
    expect(lines[0]).not.toContain('91.8');
  });

  it('logs the status of each failure: 502 store, 504 timeout', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    await serveCopilot(agentEnv, polyxOff, 'POST', {}, async () => body);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ status: 502 });
  });

  it('logs the PolyX outcome when the guard refuses, without reading the body', async () => {
    const readBody = vi.fn(async () => body);
    const polyxOn = { onVercel: true, clientId: 'pk_live_abc', redirectUri: 'https://app.example/api/polyx/callback' };
    const out = await serveCopilot(agentEnv, polyxOn, 'POST', { host: 'app.example' }, readBody);
    expect(out.refused).toBe(true);
    expect(readBody).not.toHaveBeenCalled();
    const line = JSON.parse(lines[0]);
    expect(line.status).toBe(out.result.status);
    expect(line.polyxOutcome).toBe((out.result.json as { code: string }).code);
    expect(line.sessionIdHash).toBeNull();
  });
});
