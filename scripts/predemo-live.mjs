/**
 * Live pre-demo checks (GC-038) against the deployed address. Each check is named and gives
 * pass or fail; any failure makes the run exit 1. Nothing secret is printed: the session cookie
 * (PREDEMO_COOKIE, copied from a signed-in browser) is sent but never logged.
 *
 *   npm run check:predemo -- --url https://factory-twin-fs94.vercel.app
 *   PREDEMO_COOKIE='polyx_access=…; polyx_refresh=…' npm run check:predemo -- --url https://…
 */

const TIMEOUT_MS = 10_000;
export const PREPARED_QUESTION = 'What is the good output this shift, and is the line on target?';

/** Runs named checks in order; a thrown error counts as a failure of that check. */
export async function runChecks(checks) {
  const results = [];
  for (const c of checks) {
    try {
      const r = await c.run();
      results.push({ name: c.name, ok: r.ok, message: r.message, skipped: !!r.skipped });
    } catch (e) {
      results.push({ name: c.name, ok: false, message: `could not run: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  return { results, failed: results.filter((r) => !r.ok).map((r) => r.name), code: results.some((r) => !r.ok) ? 1 : 0 };
}

async function call(fetchFn, url, init = {}) {
  const res = await fetchFn(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status, json };
}

/** The checks against one deployed address. `cookie` is optional: without it the signed-in checks are skipped. */
export function liveChecks(baseUrl, { fetchFn = fetch, cookie = '', question = PREPARED_QUESTION } = {}) {
  const u = (p) => new URL(p, baseUrl).toString();
  const signedIn = { cookie };
  const skip = (why) => ({ ok: true, skipped: true, message: `skipped: ${why}` });
  return [
    {
      name: 'config',
      run: async () => {
        const r = await call(fetchFn, u('/api/polyx/config'));
        return r.status === 200 && r.json?.mode ? { ok: true, message: `/api/polyx/config answers 200 (mode ${r.json.mode})` } : { ok: false, message: `/api/polyx/config answered ${r.status}` };
      },
    },
    {
      name: 'required mode',
      run: async () => {
        const r = await call(fetchFn, u('/api/polyx/config'));
        const mode = r.json?.mode;
        return mode === 'required' ? { ok: true, message: 'the deployed app requires sign-in' } : { ok: false, message: `the deployed app is in '${mode ?? 'unknown'}' mode: production must be 'required'` };
      },
    },
    {
      name: 'settings complete',
      run: async () => {
        const r = await call(fetchFn, u('/api/polyx/me'));
        if (r.status === 503 && r.json?.code === 'POLYX_MISCONFIGURED') return { ok: false, message: 'GET /api/polyx/me answers 503 POLYX_MISCONFIGURED: a Poly-X setting is missing (TC-080)' };
        return r.status === 200 && r.json?.user === null ? { ok: true, message: 'GET /api/polyx/me without a session answers 200 with no user' } : { ok: false, message: `GET /api/polyx/me without a session answered ${r.status}` };
      },
    },
    {
      name: 'copilot refuses without a session',
      run: async () => {
        const r = await call(fetchFn, u('/api/copilot'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question, sessionId: 'predemo-check-anon' }) });
        return r.status === 401 || r.status === 503 ? { ok: true, message: `POST /api/copilot without a session answers ${r.status}` } : { ok: false, message: `POST /api/copilot without a session answered ${r.status}: it must never serve without sign-in` };
      },
    },
    {
      name: 'MCP refuses without the secret',
      run: async () => {
        const r = await call(fetchFn, u('/api/mcp'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
        return r.status === 401 || r.status === 503 ? { ok: true, message: `POST /api/mcp without the secret answers ${r.status}` } : { ok: false, message: `POST /api/mcp without the secret answered ${r.status}` };
      },
    },
    {
      name: 'Poly-X check with a session',
      run: async () => {
        if (!cookie) return skip('PREDEMO_COOKIE not set');
        const r = await call(fetchFn, u('/api/polyx/me'), { headers: signedIn });
        return r.status === 200 && r.json?.user ? { ok: true, message: 'GET /api/polyx/me with the session returns the signed-in user' } : { ok: false, message: `GET /api/polyx/me with the session answered ${r.status}${r.json?.code ? ` ${r.json.code}` : ''}` };
      },
    },
    {
      name: 'agent answers',
      run: async () => {
        if (!cookie) return skip('PREDEMO_COOKIE not set');
        const r = await call(fetchFn, u('/api/copilot'), { method: 'POST', headers: { ...signedIn, 'content-type': 'application/json' }, body: JSON.stringify({ question, sessionId: `predemo-${Date.now()}` }) });
        return r.status === 200 && r.json?.ok && typeof r.json.text === 'string' && r.json.text.trim()
          ? { ok: true, message: `the agent answered the prepared question (${r.json.text.trim().length} characters)` }
          : { ok: false, message: `POST /api/copilot answered ${r.status}${r.json?.code ? ` ${r.json.code}` : ''}` };
      },
    },
  ];
}
