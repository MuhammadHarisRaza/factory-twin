/**
 * Vercel function: /api/polyx/<action> — PolyX sign-in (config, callback, refresh, logout, me,
 * and handoff-in for opening from Alara OS).
 * All logic is in server/polyx.ts, shared with the Vite dev server. Tokens travel only in httpOnly
 * cookies; the settings come from the project's environment variables (POLY_AUTH_BASE_URL,
 * POLYX_CLIENT_ID, POLYX_REDIRECT_URI, POLY_ROLE_PLATFORM_ADMIN, POLYX_AUTH_REQUIRED).
 */
import { handlePolyxRequest, pickHeaders, readPolyxEnv, toResponse } from '../../server/polyx.js';

declare const process: { env: Record<string, string | undefined> };

async function run(request: Request) {
  const url = new URL(request.url);
  const action = url.pathname.split('/').filter(Boolean).pop() ?? '';
  const body = request.method === 'POST' ? await request.json().catch(() => null) : null;
  const query = Object.fromEntries(url.searchParams);
  return toResponse(await handlePolyxRequest(readPolyxEnv(process.env), { method: request.method, action, headers: pickHeaders(request.headers), body, query }));
}

export const GET = run;
export const POST = run;
