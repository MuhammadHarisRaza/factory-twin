import { afterEach, describe, expect, it, vi } from 'vitest';
import { HEADINGS, MAX_SNAPSHOT_CHARS, parseFigures, readStoreEnv, SNAPSHOT_TTL_SECONDS, snapshotKey } from './figures';
import { readSnapshot } from './figures-read';
import { writeSnapshot } from './figures-write';
import { agentContext } from '../src/ui/copilot/agent';
import { createSim } from '../src/sim/engine';
import type { CopilotAnswer } from '../src/intel/copilot';

const store = { url: 'https://store.example/', token: 'rw-token', readOnlyToken: 'ro-token' };
const SID = 'twin-abc123-xyz';

type Call = { url: string; init: RequestInit };
function mockStore(answer: (cmd: unknown[]) => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer(JSON.parse(String(init.body)));
  }));
  return calls;
}
const cmdOf = (c: Call) => JSON.parse(String(c.init.body)) as unknown[];
const authOf = (c: Call) => (c.init.headers as Record<string, string>).authorization;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const SAMPLE = [
  'Plant: Ghani Ceramics (representative plant, simulated) · Line 1',
  'Plant time (simulated clock): Day 1 08:00',
  'Asked from: overview · period Shift A',
  '',
  HEADINGS.kpis,
  '- Good output: 12 480 tiles · target 13 000 · Behind',
  '- Factory OEE: 81.2 %',
  '',
  HEADINGS.lineStatus,
  '- Pressing: E-PRS1 Running, E-PRS2 Fault',
  '',
  HEADINGS.openIssues,
  '- EV-0012 · critical · Press 2 hydraulic fault',
  '',
  HEADINGS.analysis,
  '[confirmed] Press 2 stopped at 07:42.',
  '',
  HEADINGS.figuresUsed,
  '- Stop duration: 18 min',
].join('\n');

describe('figures snapshot (GC-018, GC-019)', () => {
  it('reads the store settings from the Upstash variables Vercel added', () => {
    expect(readStoreEnv({ KV_REST_API_URL: 'u', KV_REST_API_TOKEN: 't', KV_REST_API_READ_ONLY_TOKEN: 'r', KV_URL: 'x', REDIS_URL: 'y' })).toEqual({ url: 'u', token: 't', readOnlyToken: 'r' });
  });

  it('writes figures:<sessionId> with a 15-minute expiry using the read-write token (TC-030)', async () => {
    const calls = mockStore(() => Response.json({ result: 'OK' }));
    await writeSnapshot(store, SID, SAMPLE, new Date('2026-12-07T10:00:00Z'));
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://store.example');
    expect(authOf(calls[0])).toBe('Bearer rw-token');
    const [cmd, key, value, ex, ttl] = cmdOf(calls[0]);
    expect([cmd, key, ex, ttl]).toEqual(['SET', snapshotKey(SID), 'EX', SNAPSHOT_TTL_SECONDS]);
    expect(SNAPSHOT_TTL_SECONDS).toBe(900);
    expect(JSON.parse(String(value))).toEqual({ v: 1, context: SAMPLE, writtenAt: '2026-12-07T10:00:00.000Z' });
  });

  it('caps the stored figures at 50 KB', async () => {
    const calls = mockStore(() => Response.json({ result: 'OK' }));
    await writeSnapshot(store, SID, 'x'.repeat(MAX_SNAPSHOT_CHARS + 500));
    expect(JSON.parse(String(cmdOf(calls[0])[2])).context).toHaveLength(MAX_SNAPSHOT_CHARS);
  });

  it('retries a failed write once, then gives up with an error', async () => {
    let n = 0;
    const calls = mockStore(() => (++n === 1 ? new Response('', { status: 500 }) : Response.json({ result: 'OK' })));
    await writeSnapshot(store, SID, SAMPLE);
    expect(calls).toHaveLength(2);

    const failing = mockStore(() => Response.json({ error: 'WRONGPASS' }, { status: 401 }));
    await expect(writeSnapshot(store, SID, SAMPLE)).rejects.toThrow();
    expect(failing).toHaveLength(2);
  });

  it('refuses to write without settings or with a malformed session id, calling nothing', async () => {
    const calls = mockStore(() => Response.json({ result: 'OK' }));
    await expect(writeSnapshot({ url: store.url }, SID, SAMPLE)).rejects.toThrow();
    await expect(writeSnapshot(store, 'bad id!', SAMPLE)).rejects.toThrow();
    await expect(writeSnapshot(store, 'figures:x*', SAMPLE)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('gives each store call 5 s', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))));
    const pending = readSnapshot(store, SID);
    const settled = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(5000);
    await settled;
  });

  it('reads with the read-only token and returns the snapshot (TC-031)', async () => {
    const snap = { v: 1, context: SAMPLE, writtenAt: '2026-12-07T10:00:00.000Z' };
    const calls = mockStore(() => Response.json({ result: JSON.stringify(snap) }));
    expect(await readSnapshot(store, SID)).toEqual(snap);
    expect(authOf(calls[0])).toBe('Bearer ro-token');
    expect(cmdOf(calls[0])).toEqual(['GET', snapshotKey(SID)]);
  });

  it('returns null for an unknown or expired conversation, a malformed value or a bad id', async () => {
    mockStore(() => Response.json({ result: null }));
    expect(await readSnapshot(store, SID)).toBeNull();
    mockStore(() => Response.json({ result: 'not json' }));
    expect(await readSnapshot(store, SID)).toBeNull();
    mockStore(() => Response.json({ result: JSON.stringify({ v: 2, context: 'x' }) }));
    expect(await readSnapshot(store, SID)).toBeNull();
    const calls = mockStore(() => Response.json({ result: null }));
    expect(await readSnapshot(store, '../../etc')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('needs the read-only token to read; the full token alone is not used', async () => {
    const calls = mockStore(() => Response.json({ result: null }));
    await expect(readSnapshot({ url: store.url, token: 'rw-token' }, SID)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe('figures text parts', () => {
  it('splits the figures text into header, KPIs, line status and open issues, verbatim', () => {
    const p = parseFigures(SAMPLE);
    expect(p.header).toEqual(SAMPLE.split('\n').slice(0, 3));
    expect(p.kpis).toEqual(['Good output: 12 480 tiles · target 13 000 · Behind', 'Factory OEE: 81.2 %']);
    expect(p.lineStatus).toEqual(['Pressing: E-PRS1 Running, E-PRS2 Fault']);
    expect(p.openIssues).toEqual(['EV-0012 · critical · Press 2 hydraulic fault']);
    expect(p.noOpenIssues).toBe(false);
  });

  it('recognises the text that says no issue is open', () => {
    const p = parseFigures(`${HEADINGS.kpis}\n- OEE: 90 %\n\n${HEADINGS.noOpenIssues}\n`);
    expect(p).toMatchObject({ openIssues: [], noOpenIssues: true });
  });

  it('stays in step with the text the browser builds (agentContext)', () => {
    const sim = createSim(41, 8 * 60);
    const rule = { sections: [{ kind: 'confirmed', text: 'ok' }], facts: [{ label: 'x', value: '1' }] } as unknown as CopilotAnswer;
    const text = agentContext(sim, rule, { workspace: 'Overview', periodLabel: 'Shift', eventId: null, equipmentId: null, stageId: null });
    const p = parseFigures(text);
    expect(p.header[0]).toMatch(/^Plant: /);
    expect(p.kpis).toHaveLength(5);
    expect(p.lineStatus.length).toBeGreaterThanOrEqual(10);
    expect(p.lineStatus.find((l) => l.startsWith('Pressing: '))).toMatch(/E-PRS1 /);
    expect(p.openIssues.length > 0 || p.noOpenIssues).toBe(true);
  });
});
