/** GC-038: the live pre-demo checks, against a fake deployed site. */
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ES module script without type declarations
import { liveChecks, runChecks } from './predemo-live.mjs';

type Reply = { status: number; json?: unknown };
type Site = Record<string, (init: RequestInit) => Reply>;
const COOKIE = 'polyx_access=made-up-token-value';

/** A healthy deployed site; override routes to break it. */
function site(over: Site = {}) {
  const routes: Site = {
    'GET /api/polyx/config': () => ({ status: 200, json: { mode: 'required' } }),
    'GET /api/polyx/me': (i) => ((i.headers as Record<string, string> | undefined)?.cookie ? { status: 200, json: { mode: 'required', user: { userId: 'u1' } } } : { status: 200, json: { mode: 'required', user: null } }),
    'POST /api/copilot': (i) => ((i.headers as Record<string, string>).cookie ? { status: 200, json: { ok: true, text: 'Good output is 12 480 tiles.' } } : { status: 401, json: { ok: false, code: 'TOKEN_REQUIRED' } }),
    'POST /api/mcp': () => ({ status: 401, json: { ok: false, code: 'MCP_SECRET_INVALID' } }),
    ...over,
  };
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchFn = async (url: string, init: RequestInit = {}) => {
    seen.push({ url, init });
    const key = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
    const r = routes[key]?.(init) ?? { status: 404 };
    return new Response(r.json === undefined ? 'not found' : JSON.stringify(r.json), { status: r.status });
  };
  return { fetchFn, seen };
}
const run = (s: ReturnType<typeof site>, cookie = COOKIE) => runChecks(liveChecks('https://example.test', { fetchFn: s.fetchFn, cookie }));

describe('live pre-demo check (GC-038)', () => {
  it('T1: an empty check list prints an empty report and exits 0; one failing check is named and exits 1', async () => {
    expect(await runChecks([])).toMatchObject({ code: 0, results: [] });
    const r = await runChecks([{ name: 'always fails', run: async () => ({ ok: false, message: 'no' }) }, { name: 'throws', run: async () => { throw new Error('boom'); } }]);
    expect(r).toMatchObject({ code: 1, failed: ['always fails', 'throws'] });
  });

  it('passes every check on a healthy site with a session', async () => {
    const r = await run(site());
    expect(r.failed).toEqual([]);
    expect(r.results.filter((x: { skipped: boolean }) => x.skipped)).toEqual([]);
  });

  it('T2: names the config check when /api/polyx/config is blocked', async () => {
    const r = await run(site({ 'GET /api/polyx/config': () => ({ status: 500 }) }));
    expect(r.failed).toContain('config');
  });

  it('T3: names the required mode check when the site runs optional or disabled', async () => {
    for (const mode of ['optional', 'disabled']) {
      const r = await run(site({ 'GET /api/polyx/config': () => ({ status: 200, json: { mode } }) }));
      expect(r.failed).toEqual(['required mode']);
    }
  });

  it('T4 (TC-080): reports a missing Poly-X setting, and fails if the copilot ever answers 200 without a session', async () => {
    const r = await run(site({ 'GET /api/polyx/me': () => ({ status: 503, json: { mode: 'misconfigured', user: null, code: 'POLYX_MISCONFIGURED' } }) }));
    expect(r.failed).toContain('settings complete');
    const open = await run(site({ 'POST /api/copilot': () => ({ status: 200, json: { ok: true, text: 'leak' } }) }));
    expect(open.failed).toContain('copilot refuses without a session');
  });

  it('T5: names the agent check when the agent is blocked', async () => {
    const r = await run(site({ 'POST /api/copilot': (i) => ((i.headers as Record<string, string>).cookie ? { status: 502, json: { ok: false, code: 'AGENT_UNREACHABLE' } } : { status: 401, json: {} }) }));
    expect(r.failed).toEqual(['agent answers']);
    expect(r.results.find((x: { name: string }) => x.name === 'agent answers').message).toMatch(/502 AGENT_UNREACHABLE/);
  });

  it('fails when the MCP server is missing or open', async () => {
    expect((await run(site({ 'POST /api/mcp': () => ({ status: 404 }) }))).failed).toEqual(['MCP refuses without the secret']);
    expect((await run(site({ 'POST /api/mcp': () => ({ status: 200, json: {} }) }))).failed).toEqual(['MCP refuses without the secret']);
  });

  it('skips the signed-in checks without a cookie, and never puts the cookie in a message', async () => {
    const anon = await run(site(), '');
    expect(anon.code).toBe(0);
    expect(anon.results.filter((x: { skipped: boolean }) => x.skipped).map((x: { name: string }) => x.name)).toEqual(['Poly-X check with a session', 'agent answers']);
    const signed = await run(site());
    expect(JSON.stringify(signed.results)).not.toContain('made-up-token-value');
  });
});
