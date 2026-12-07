/**
 * The figures snapshot (GC-018): the plant figures the presenter sees when asking the copilot,
 * kept for 15 minutes so the read-only MCP server (server/mcp.ts) can hand them to the agent.
 *
 * The figures are the text the browser already builds for each question (agentContext in
 * src/ui/copilot/agent.ts): every value in it equals the figure on screen. This module holds what
 * the writer and the reader share: the key, the expiry, the size limit, the store settings and the
 * parser that splits the text into the parts the MCP tools return. Writing lives in
 * figures-write.ts and reading in figures-read.ts, so the MCP server can import the reader only.
 */

/** Seconds a snapshot lives in the store; the next question of the same conversation overwrites it. */
export const SNAPSHOT_TTL_SECONDS = 900;

/** The largest figures text accepted (the API contract's 50 KB bound on `context`). */
export const MAX_SNAPSHOT_CHARS = 51_200;

/** Each call to the store gets 5 s (SDS DC-005). */
export const STORE_TIMEOUT_MS = 5000;

/** A conversation id: random, sent by the browser, sent on to the agent, stamped back by Agent Builder. */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export const snapshotKey = (sessionId: string) => `figures:${sessionId}`;

/** What is stored under the key. */
export type Snapshot = { v: 1; context: string; writtenAt: string };

/**
 * The Figures store (Upstash Redis, added to the Vercel project through the Marketplace). The
 * writer uses the full token; the reader uses the read-only token, so the MCP server cannot write.
 */
export type StoreEnv = {
  /** KV_REST_API_URL */
  url?: string;
  /** KV_REST_API_TOKEN: read and write, used only by the Copilot function. */
  token?: string;
  /** KV_REST_API_READ_ONLY_TOKEN: used only by the MCP server. */
  readOnlyToken?: string;
};

export function readStoreEnv(e: Record<string, string | undefined>): StoreEnv {
  return { url: e.KV_REST_API_URL, token: e.KV_REST_API_TOKEN, readOnlyToken: e.KV_REST_API_READ_ONLY_TOKEN };
}

/** One Upstash REST command: POST <url> with ["CMD", ...args]; answers { result } or { error }. */
export async function storeCommand(url: string, token: string, command: (string | number)[]): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), STORE_TIMEOUT_MS);
  try {
    const res = await fetch(url.trim().replace(/\/+$/, ''), {
      method: 'POST',
      headers: { authorization: `Bearer ${token.trim()}`, 'content-type': 'application/json' },
      body: JSON.stringify(command),
      signal: ctl.signal,
    });
    const body = (await res.json().catch(() => null)) as { result?: unknown; error?: unknown } | null;
    if (!res.ok || !body || body.error !== undefined) throw new Error(`Figures store answered ${res.status}`);
    return body.result ?? null;
  } finally {
    clearTimeout(timer);
  }
}

// ── The parts of the figures text ───────────────────────────────────────────────────────────────

/** Section headings written by agentContext (src/ui/copilot/agent.ts). A test keeps the two in step. */
export const HEADINGS = {
  kpis: 'Headline KPIs (current shift, simulated):',
  /** Prefix of "Workspace KPIs (<workspace>, <period>, simulated):", sent when asked from Production, Quality or Fleet. */
  workspaceKpisPrefix: 'Workspace KPIs (',
  lineStatus: 'Line status (simulated):',
  openIssues: 'Open issues needing attention (simulated events):',
  noOpenIssues: 'Open issues needing attention: none.',
  analysis: "The twin's rule-based analysis of this question (built from the simulated records):",
  figuresUsed: 'Figures used:',
} as const;

export type FigureParts = {
  /** Plant, line, simulated plant time and the period the question was asked in. */
  header: string[];
  /** The five Overview KPI cards, one line each, exactly as shown. */
  kpis: string[];
  /** The heading of the workspace cards ("Workspace KPIs (Production, Today, simulated):"), or null. */
  workspaceKpisHeading: string | null;
  /** The KPI cards of the workspace asked from, for the period picked on screen. */
  workspaceKpis: string[];
  /** Each line stage and the state of its equipment. */
  lineStatus: string[];
  /** The open issues needing attention (empty when there are none). */
  openIssues: string[];
  /** True when the text says outright that no issue is open. */
  noOpenIssues: boolean;
};

/** Splits the figures text into its parts. Lines are kept verbatim, so every figure stays as shown. */
export function parseFigures(context: string): FigureParts {
  const parts: FigureParts = { header: [], kpis: [], workspaceKpisHeading: null, workspaceKpis: [], lineStatus: [], openIssues: [], noOpenIssues: false };
  let section: 'header' | 'kpis' | 'workspaceKpis' | 'lineStatus' | 'openIssues' | 'other' = 'header';
  for (const raw of context.split('\n')) {
    const line = raw.trimEnd();
    if (line === HEADINGS.kpis) section = 'kpis';
    else if (line.startsWith(HEADINGS.workspaceKpisPrefix) && line.endsWith(':')) {
      section = 'workspaceKpis';
      parts.workspaceKpisHeading = line.slice(0, -1);
    }
    else if (line === HEADINGS.lineStatus) section = 'lineStatus';
    else if (line === HEADINGS.openIssues) section = 'openIssues';
    else if (line === HEADINGS.noOpenIssues) {
      parts.noOpenIssues = true;
      section = 'other';
    } else if (line === HEADINGS.analysis || line === HEADINGS.figuresUsed) section = 'other';
    else if (!line.trim()) continue;
    else if (section === 'header') parts.header.push(line);
    else if (section !== 'other') parts[section].push(line.replace(/^- /, ''));
  }
  return parts;
}
