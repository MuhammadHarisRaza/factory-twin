/**
 * Writes the figures snapshot (GC-014, GC-019). Imported only by the Copilot function
 * (server/agent.ts), after its PolyX check. The MCP server must never import this file: a test fails
 * if it does (server/mcp.test.ts).
 */
import { MAX_SNAPSHOT_CHARS, SNAPSHOT_TTL_SECONDS, SESSION_ID_PATTERN, snapshotKey, storeCommand, type Snapshot, type StoreEnv } from './figures.js';

export const storeWritable = (env: StoreEnv) => !!(env.url?.trim() && env.token?.trim());

/**
 * SET figures:<sessionId> <snapshot> EX 900. The write is an idempotent overwrite, so a transient
 * failure is retried once after a short random pause. Throws when the store cannot be written.
 */
export async function writeSnapshot(env: StoreEnv, sessionId: string, context: string, now = new Date()): Promise<void> {
  if (!storeWritable(env)) throw new Error('The Figures store is not configured.');
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('Invalid session id.');
  const snapshot: Snapshot = { v: 1, context: context.slice(0, MAX_SNAPSHOT_CHARS), writtenAt: now.toISOString() };
  const command = ['SET', snapshotKey(sessionId), JSON.stringify(snapshot), 'EX', SNAPSHOT_TTL_SECONDS];
  try {
    await storeCommand(env.url!, env.token!, command);
  } catch {
    await new Promise((r) => setTimeout(r, 100 + Math.floor(Math.random() * 200)));
    await storeCommand(env.url!, env.token!, command);
  }
}
