/**
 * GC-013: the plant figures sent with a question equal the KPI cards on screen (TC-042), follow a
 * period change (TC-043), and reach the agent unchanged on both routes: inside the message (flag off)
 * and through the figures snapshot and the MCP tool get_production_counts (flag on).
 */
import { describe, expect, it } from 'vitest';
import { agentContext, kpiLine, WORKSPACE_KPIS } from './agent';
import { createSim, advance } from '../../sim/engine';
import { resolvePeriod, type PeriodKey } from '../../sim/metrics';
import { overviewKpis } from '../../intel/kpis';
import { parseFigures } from '../../../server/figures';
import type { CopilotAnswer } from '../../intel/copilot';

const sim = createSim(41, 6 * 60);
advance(sim, 30 * 60); // more than a day of plant time, so the periods hold different figures
const rule = { sections: [], facts: [] } as unknown as CopilotAnswer;
const payload = (workspace: string, period: PeriodKey) =>
  agentContext(sim, rule, { workspace, period, periodLabel: resolvePeriod(period, sim.minute).label, eventId: null, equipmentId: null, stageId: null });
const cards = (workspace: string, period: PeriodKey) => WORKSPACE_KPIS[workspace].kpis(sim, resolvePeriod(period, sim.minute)).map((k) => kpiLine(k).slice(2));

describe('figures payload equals the KPI cards (GC-013)', () => {
  it('TC-042: every headline figure equals its Overview card (0 differences)', () => {
    const p = parseFigures(payload('overview', 'shift'));
    expect(p.kpis).toEqual(overviewKpis(sim, resolvePeriod('shift', sim.minute)).map((k) => kpiLine(k).slice(2)));
    expect(p.workspaceKpis).toEqual([]); // the Overview has no period picker: no workspace section
  });

  for (const workspace of Object.keys(WORKSPACE_KPIS))
    it(`TC-042: asked from ${workspace}, every workspace figure equals its card for the period on screen`, () => {
      const p = parseFigures(payload(workspace, 'today'));
      expect(p.workspaceKpisHeading).toBe(`Workspace KPIs (${WORKSPACE_KPIS[workspace].title}, ${resolvePeriod('today', sim.minute).label}, simulated)`);
      expect(p.workspaceKpis).toEqual(cards(workspace, 'today'));
      expect(p.workspaceKpis.length).toBeGreaterThan(0);
    });

  it('TC-043: changing the period from P1 to P2 sends the P2 cards, differing wherever the card differs', () => {
    const p1 = parseFigures(payload('production', 'shift')).workspaceKpis;
    const p2 = parseFigures(payload('production', '7d')).workspaceKpis;
    expect(p2).toEqual(cards('production', '7d'));
    const c1 = cards('production', 'shift');
    const c2 = cards('production', '7d');
    const differing = c1.map((_, i) => i).filter((i) => c1[i] !== c2[i]);
    expect(differing.length).toBeGreaterThan(0);
    for (const i of differing) expect(p2[i]).not.toBe(p1[i]);
  });

  it('keeps the simulated label and the line status of every stage', () => {
    const text = payload('production', 'shift');
    expect(text).toMatch(/\(representative plant, simulated\)/);
    expect(parseFigures(text).lineStatus).toHaveLength(10);
  });
});
