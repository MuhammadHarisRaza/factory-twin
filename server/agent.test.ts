import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentMessage, agentMessageViaMcp, handleCopilotRequest, parseAgentRequest, readAgentEnv } from './agent';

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
    expect(r.status).toBe(401);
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
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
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

  it('falls back to the figures in the message when the store cannot be written (TC-022)', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const calls = mock(() => new Response('', { status: 503 }));
    const r = await handleCopilotRequest({ ...env, store, figuresViaMcp: true }, 'POST', body);
    expect(r.status).toBe(200);
    expect(calls.at(-1)!.url).toBe(env.url);
    expect(calls.at(-1)!.body.message).toContain('- OEE: 91.8 %');

    const noStore = mock(() => Response.json({ result: 'OK' }));
    await handleCopilotRequest({ ...env, figuresViaMcp: true }, 'POST', body);
    expect(noStore.map((c) => c.url)).toEqual([env.url]);
    expect(noStore[0].body.message).toContain('- OEE: 91.8 %');
  });

  it('never sends the store token to the agent or back to the browser', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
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
