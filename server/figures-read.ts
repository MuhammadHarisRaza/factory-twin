/**
 * Reads the figures snapshot (GC-019). Used by the MCP server, with the store's read-only token, so
 * nothing on the MCP path can write to the store.
 */
import { SESSION_ID_PATTERN, snapshotKey, storeCommand, type Snapshot, type StoreEnv } from './figures.js';

export const storeReadable = (env: StoreEnv) => !!(env.url?.trim() && env.readOnlyToken?.trim());

/** The snapshot of a conversation, or null when it is unknown, expired or unreadable. Throws when the store cannot be reached. */
export async function readSnapshot(env: StoreEnv, sessionId: string): Promise<Snapshot | null> {
  if (!storeReadable(env)) throw new Error('The Figures store is not configured for reading.');
  if (!SESSION_ID_PATTERN.test(sessionId)) return null;
  const raw = await storeCommand(env.url!, env.readOnlyToken!, ['GET', snapshotKey(sessionId)]);
  if (typeof raw !== 'string') return null;
  try {
    const s = JSON.parse(raw) as Partial<Snapshot>;
    return s.v === 1 && typeof s.context === 'string' && typeof s.writtenAt === 'string' ? (s as Snapshot) : null;
  } catch {
    return null;
  }
}
