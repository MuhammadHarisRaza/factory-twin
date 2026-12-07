import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleCopilotRequest } from './server/agent';
import { guardCopilot, handlePolyxRequest, readPolyxEnv, type HttpResult, type RequestHeaders } from './server/polyx';

// Node's request and response (this project has no @types/node, so their shapes are declared here).
type NodeReq = { method?: string; url?: string; headers: Record<string, string | string[] | undefined>; on: (ev: string, fn: (chunk?: unknown) => void) => void };
type NodeRes = { statusCode: number; setHeader: (name: string, value: string | string[]) => void; end: (body?: string) => void };

const readBody = (req: NodeReq) =>
  new Promise<unknown>((resolve) => {
    let s = '';
    req.on('data', (c) => (s += String(c)));
    req.on('end', () => {
      try {
        resolve(s ? JSON.parse(s) : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });

const headersOf = (req: NodeReq): RequestHeaders => {
  const one = (n: string) => {
    const v = req.headers[n];
    return Array.isArray(v) ? v[0] : v;
  };
  return { cookie: one('cookie'), origin: one('origin'), host: one('host'), 'x-forwarded-host': one('x-forwarded-host'), 'x-forwarded-proto': one('x-forwarded-proto') };
};

const send = (res: NodeRes, r: HttpResult) => {
  res.statusCode = r.status;
  res.setHeader('cache-control', 'no-store');
  if (r.setCookies?.length) res.setHeader('set-cookie', r.setCookies);
  if (r.location) {
    res.setHeader('location', r.location);
    res.setHeader('referrer-policy', 'no-referrer');
    return res.end();
  }
  res.setHeader('content-type', 'application/json');
  res.end(r.json === undefined ? '' : JSON.stringify(r.json));
};

/**
 * The dev server answers /api/copilot and /api/polyx/* the way the Vercel functions do
 * (api/copilot.ts, api/polyx/[action].ts), with settings from .env.local — read here on the
 * server, never exposed to the browser (no VITE_ prefix). Without PolyX settings, local
 * development runs without sign-in (server/polyx.ts, polyxMode).
 */
function serverApi(): Plugin {
  let env: Record<string, string> = {};
  return {
    name: 'server-api',
    configResolved(config) {
      env = loadEnv(config.mode, config.envDir || config.root, '');
    },
    configureServer(server) {
      server.middlewares.use('/api/copilot', async (incoming, res) => {
        const req = incoming as unknown as NodeReq;
        const method = req.method ?? 'GET';
        const refused = await guardCopilot(readPolyxEnv(env), method, headersOf(req));
        if (refused) return send(res as unknown as NodeRes, refused);
        const body = method === 'POST' ? await readBody(req) : null;
        const r = await handleCopilotRequest({ url: env.ALARA_AGENT_URL, apiKey: env.ALARA_API_KEY }, method, body);
        send(res as unknown as NodeRes, r);
      });
      server.middlewares.use('/api/polyx', async (incoming, res) => {
        const req = incoming as unknown as NodeReq;
        const method = req.method ?? 'GET';
        // Mounted at /api/polyx, so req.url is "/<action>[?query]".
        const url = new URL(req.url ?? '/', 'http://localhost');
        const action = url.pathname.split('/').filter(Boolean).pop() ?? '';
        const body = method === 'POST' ? await readBody(req) : null;
        const query = Object.fromEntries(url.searchParams);
        send(res as unknown as NodeRes, await handlePolyxRequest(readPolyxEnv(env), { method, action, headers: headersOf(req), body, query }));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), serverApi()],
  // three.js alone is ~600 kB; the scene is already split into its own lazy chunk.
  build: { chunkSizeWarningLimit: 1000 },
});
