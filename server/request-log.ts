/**
 * One JSON log line per request (GC-017). Lines carry ids, outcomes and timings only: never a key,
 * secret, token, cookie, question text or figure. The conversation id is logged as a short hash so
 * a copilot request and the MCP reads of the same question can be matched without exposing it.
 */

/** First 16 hex characters of SHA-256(sessionId); null when there is no session id. */
export async function sessionIdHash(sessionId: string | null | undefined): Promise<string | null> {
  if (!sessionId) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sessionId));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

export const newRequestId = () => crypto.randomUUID();

export function logLine(fields: Record<string, string | number | boolean | null>): void {
  console.info(JSON.stringify(fields));
}
