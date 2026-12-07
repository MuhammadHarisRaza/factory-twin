/**
 * Browser side of the AI agent: posts a question with a snapshot of the simulated plant to
 * /api/copilot (the server holds the agent URL and key — src/server is never bundled). The snapshot
 * is the rule-based answer's figures plus the headline KPIs and open issues, all labelled simulated,
 * so the agent answers from the same demo numbers the workspaces show.
 */
import { attentionEvents, fleetKpis, overviewKpis, productionKpis, qualityKpis, type KpiModel } from '../../intel/kpis';
import type { CopilotAnswer } from '../../intel/copilot';
import type { SimState } from '../../sim/engine';
import { OPERATIONAL_STATE_LABEL, operationalState, resolvePeriod, type Period, type PeriodKey } from '../../sim/metrics';
import { formatClock, formatDay } from '../../sim/time';
import { FACTORY, LINE, STAGES } from '../../model/plant';
import { apiFetch } from '../../auth/api';

export type AgentReply = { ok: true; text: string; conversationId: string | null } | { ok: false; error: string };

/** Whether the server has an agent configured (null while unknown / unreachable). */
export async function agentAvailable(): Promise<boolean | null> {
  try {
    const r = await apiFetch('/api/copilot', { method: 'GET', cache: 'no-store' });
    if (!r.ok) return null;
    const j = (await r.json()) as { configured?: unknown };
    return j.configured === true;
  } catch {
    return null;
  }
}

/** One KPI card as a line: label, the value exactly as displayed, target and status. */
export const kpiLine = (k: KpiModel) =>
  `- ${k.label}: ${k.unavailable ? `unavailable (${k.unavailable})` : `${k.display}${k.unit ? ` ${k.unit}` : ''}`}${k.target ? ` · ${k.target}` : ''}${k.status ? ` · ${k.status.label}` : ''}`;

/** The KPI cards of the workspaces whose header picks a period (PERIOD_WORKSPACES). */
export const WORKSPACE_KPIS: Record<string, { title: string; kpis: (s: SimState, p: Period) => KpiModel[] }> = {
  production: { title: 'Production', kpis: productionKpis },
  quality: { title: 'Quality', kpis: qualityKpis },
  fleet: { title: 'Fleet', kpis: fleetKpis },
};

/** The simulated figures sent with a question (plain text, labelled as simulated demo data). */
export function agentContext(
  sim: SimState,
  rule: CopilotAnswer,
  ctx: { workspace: string; period?: PeriodKey; periodLabel: string; eventId: string | null; equipmentId: string | null; stageId: string | null; vehicleId?: string | null },
): string {
  const lines: string[] = [];
  lines.push(`Plant: ${FACTORY.name} (representative plant, simulated) · ${LINE.name}`);
  lines.push(`Plant time (simulated clock): ${formatDay(sim.minute)} ${formatClock(sim.minute)}`);
  lines.push(`Asked from: ${ctx.workspace} · period ${ctx.periodLabel}`);
  const focus = [ctx.eventId && `event ${ctx.eventId}`, ctx.equipmentId && `equipment ${ctx.equipmentId}`, ctx.stageId && `stage ${ctx.stageId}`, ctx.vehicleId && `vehicle ${ctx.vehicleId}`].filter(Boolean);
  if (focus.length) lines.push(`In focus: ${focus.join(', ')}`);
  lines.push('');
  lines.push('Headline KPIs (current shift, simulated):');
  for (const k of overviewKpis(sim, resolvePeriod('shift', sim.minute))) lines.push(kpiLine(k));
  // The cards of the workspace the question is asked from, for the period picked in its header (GC-013):
  // the same KPI models the page renders, so each figure equals its card and follows a period change.
  const page = WORKSPACE_KPIS[ctx.workspace];
  if (page && ctx.period) {
    const p = resolvePeriod(ctx.period, sim.minute);
    lines.push('');
    lines.push(`Workspace KPIs (${page.title}, ${p.label}, simulated):`);
    for (const k of page.kpis(sim, p)) lines.push(kpiLine(k));
  }
  lines.push('');
  lines.push('Line status (simulated):');
  for (const st of STAGES) lines.push(`- ${st.name}: ${st.machines.map((id) => `${id} ${OPERATIONAL_STATE_LABEL[operationalState(sim, id)]}`).join(', ')}`);
  const open = attentionEvents(sim).slice(0, 8);
  lines.push('');
  lines.push(open.length ? 'Open issues needing attention (simulated events):' : 'Open issues needing attention: none.');
  for (const e of open) lines.push(`- ${e.id} · ${e.severity} · ${e.title}`);
  lines.push('');
  lines.push("The twin's rule-based analysis of this question (built from the simulated records):");
  for (const s of rule.sections) lines.push(`[${s.kind}] ${s.text}`);
  if (rule.facts.length) {
    lines.push('');
    lines.push('Figures used:');
    for (const f of rule.facts) lines.push(`- ${f.label}: ${f.value}`);
  }
  return lines.join('\n');
}

export async function askAgent(req: { question: string; context: string; sessionId: string; conversationId: string | null }): Promise<AgentReply> {
  try {
    const r = await apiFetch('/api/copilot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) });
    const j = (await r.json().catch(() => null)) as { ok?: boolean; text?: unknown; conversationId?: unknown; error?: unknown } | null;
    if (r.ok && j?.ok && typeof j.text === 'string') return { ok: true, text: j.text, conversationId: typeof j.conversationId === 'string' ? j.conversationId : null };
    return { ok: false, error: r.status === 403 && (j as { code?: unknown } | null)?.code === 'MODULE_ACTION_FORBIDDEN' ? 'Your PolyX role does not include the copilot.' : typeof j?.error === 'string' ? j.error : r.status === 404 ? 'The AI agent route is not available on this deployment.' : `The AI agent request failed (HTTP ${r.status}).` };
  } catch {
    return { ok: false, error: 'The AI agent could not be reached.' };
  }
}

/** A fresh session id for a conversation (the agent keeps its own memory per session). */
export const newSessionId = () => `twin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
