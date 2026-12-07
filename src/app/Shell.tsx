import { useEffect, type ReactNode } from 'react';
import { openChat } from '../ui/copilot/FloatingChatButton';
import {
  Bot,
  Box,
  Building2,
  ClipboardList,
  Compass,
  ChevronsLeft,
  ChevronsRight,
  Factory,
  FlaskConical,
  LayoutDashboard,
  LoaderCircle,
  MessageSquareText,
  Pause,
  Play,
  ScanSearch,
  ShieldCheck,
  SlidersHorizontal,
  Truck,
  type LucideIcon,
} from 'lucide-react';
import { FACTORY, LINE } from '../model/plant';
import type { AlertSeverity } from '../model/types';
import { PERIOD_LABELS, type PeriodKey } from '../sim/metrics';
import { attentionEvents } from '../intel/kpis';
import { SPEEDS, useSim, useSimValue } from '../sim/store';
import { formatClock, formatDay, shiftAt } from '../sim/time';
import { useTwin } from '../store';
import { SEVERITY } from '../ui/kit/Status';
import { WORKSPACES, useApp, type WorkspaceId } from './store';
import { scenariosActive } from '../sim/engine';
import { WORKSPACE_MODULE } from '../auth/modules';
import { canOf, useAuth, useCan } from '../auth/store';
import { UserMenu } from '../auth/UserMenu';
import '../ui/shell.css';

const ICONS: Record<WorkspaceId, LucideIcon> = {
  overview: LayoutDashboard,
  twin: Box,
  production: Factory,
  quality: ScanSearch,
  fleet: Truck,
  events: ClipboardList,
  compliance: ShieldCheck,
  copilot: Bot,
};

/** The Odin demo, a separate application: its sidebar entry opens it in a new browser tab. */
export const ODIN_URL = 'https://odin-ghani-demo.vercel.app';

const SEV_RANK: Record<AlertSeverity, number> = { info: 0, warning: 1, serious: 2, critical: 3 };

/** Issues requiring attention (the Overview's definition): unresolved root events of warning severity or above. */
function useActiveEvents() {
  return useSimValue((s) => {
    const list = attentionEvents(s);
    let worst: AlertSeverity | null = null;
    for (const e of list) if (worst == null || SEV_RANK[e.severity] > SEV_RANK[worst]) worst = e.severity;
    return { count: list.length, worst };
  });
}

/** Issues requiring attention on the Events & Reports entry: severity icon + number, coloured by the worst severity. */
function EventsBadge() {
  const { count, worst } = useActiveEvents();
  if (!count || !worst) return null;
  const sev = SEVERITY[worst];
  const Icon = sev.icon;
  return (
    <span className={`nav-badge ${sev.tone}`} title={`${count} issue${count > 1 ? 's' : ''} requiring attention · highest severity ${sev.label.toLowerCase()}`} aria-label={`${count} issues requiring attention, highest ${sev.label}`}>
      <Icon size={11} strokeWidth={2.4} aria-hidden />
      <b className="num">{count}</b>
    </span>
  );
}

export function Sidebar() {
  const workspace = useApp((s) => s.workspace);
  const go = useApp((s) => s.go);
  const collapsed = useApp((s) => s.navCollapsed);
  const setCollapsed = useApp((s) => s.setNavCollapsed);
  const presenting = useTwin((s) => s.uiHidden);
  // Only the workspaces the signed-in person's PolyX role can read.
  // (A string from the selector, so the sidebar re-renders only when the set changes.)
  const readable = useAuth((s) => WORKSPACES.filter((w) => canOf(s, WORKSPACE_MODULE[w.id], 'read')).map((w) => w.id).join(','));
  const visible = WORKSPACES.filter((w) => readable.split(',').includes(w.id));
  // Presentation mode belongs to the Factory Twin (where its exit control and demo mark live):
  // leaving the twin by any route (a link, a deep link) shows the interface again.
  useEffect(() => {
    if (presenting && workspace !== 'twin') useTwin.getState().setUiHidden(false);
  }, [presenting, workspace]);
  return (
    <nav className="nav" aria-label="Workspaces">
      <div className="nav-brand">
        <div className="mark">wAI</div>
        <div>
          <b>wAI Manufacturing Digital Twin</b>
          <small>AI-Powered Operational Intelligence</small>
        </div>
      </div>
      <div className="nav-items">
        {visible.map((w) => {
          const Icon = ICONS[w.id];
          return (
            <button
              key={w.id}
              className={`nav-item ${workspace === w.id ? 'on' : ''}`}
              onClick={() => go(w.id)}
              aria-current={workspace === w.id ? 'page' : undefined}
              title={collapsed ? `${w.title} — ${w.question}` : w.question}
            >
              <Icon size={17} strokeWidth={1.9} />
              <span>{w.title}</span>
              {w.id === 'events' && <EventsBadge />}
            </button>
          );
        })}
        <a className="nav-item" href={ODIN_URL} target="_blank" rel="noopener noreferrer" title={collapsed ? 'Odin — opens the Odin demo in a new tab' : 'Opens the Odin demo in a new tab'}>
          <Compass size={17} strokeWidth={1.9} />
          <span>Odin</span>
        </a>
      </div>
      <div className="nav-foot">
        <div className="nav-note">
          Demonstration release. All operational data is simulated; no PLC, camera, vision system or vehicle tracking is connected.
        </div>
        <button className="nav-item" onClick={() => setCollapsed(!collapsed)} title={collapsed ? 'Expand navigation' : 'Collapse navigation'}>
          {collapsed ? <ChevronsRight size={17} /> : <ChevronsLeft size={17} />}
          <span>Collapse</span>
        </button>
      </div>
    </nav>
  );
}

/** Demo-mode indicator, simulated plant clock and clock controls. */
function DemoControls() {
  const running = useSim((s) => s.running);
  const speed = useSim((s) => s.speed);
  const play = useSim((s) => s.play);
  const pause = useSim((s) => s.pause);
  const setSpeed = useSim((s) => s.setSpeed);
  const resetting = useSim((s) => s.resetting);
  const minute = useSimValue((s) => s.minute);
  const shift = shiftAt(minute);
  return (
    <div className="demo" role="group" aria-label="Simulation clock">
      <span className="demo-flag" title="Simulated: every value in this product is generated by the demo simulation engine — nothing is connected to the plant">
        <FlaskConical size={14} />
        Simulated<span className="demo-long"> · demo</span>
      </span>
      {resetting ? (
        <span className="demo-resetting" role="status" title="Rebuilding the seeded demo state in the background; the clock resumes when it is ready">
          <LoaderCircle className="spin" size={13} aria-hidden />
          Resetting demo…
        </span>
      ) : (
        <span className="demo-clock" title={`Simulated plant time${running ? ` · running at ${SPEEDS.find((x) => x.value === speed)?.label ?? `${speed}×`}` : ' · paused'}`}>
          <small>
            {formatDay(minute)} · Shift {shift.id}
          </small>
          {formatClock(minute)}
        </span>
      )}
      <button className="btn ghost sm icon" onClick={running ? pause : play} disabled={resetting} title={running ? 'Pause simulation' : 'Run simulation'}>
        {running ? <Pause size={14} /> : <Play size={14} />}
      </button>
      <select className="select" style={{ height: 26, border: 0, background: 'none', paddingRight: 22 }} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Simulation speed">
        {SPEEDS.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function PeriodSelect() {
  const period = useApp((s) => s.period);
  const setPeriod = useApp((s) => s.setPeriod);
  return (
    <select className="select" value={period} onChange={(e) => setPeriod(e.target.value as PeriodKey)} aria-label="Reporting period">
      {(Object.keys(PERIOD_LABELS) as PeriodKey[]).map((k) => (
        <option key={k} value={k}>
          {PERIOD_LABELS[k]}
        </option>
      ))}
    </select>
  );
}

/**
 * Global header: workspace title (shown for the immersive Factory Twin; other workspaces show their
 * own page header, so the title here is kept for assistive technology only), facility and line,
 * the reporting period where it applies, Ask, Scenarios and the simulation clock.
 */
export function Header({ title, period = false, actions, showTitle = true }: { title: string; period?: boolean; actions?: ReactNode; showTitle?: boolean }) {
  const setScenariosOpen = useApp((s) => s.setScenariosOpen);
  const active = useSimValue((s) => scenariosActive(s).length);
  const canAsk = useCan('copilot');
  const canScenarios = useCan('scenarios');
  return (
    <header className="header">
      <h1 className={showTitle ? undefined : 'sr-only'}>{title}</h1>
      {showTitle && <span className="sep" />}
      <span className="facility" title={FACTORY.reference}>
        <Building2 size={14} />
        {FACTORY.name}
        <span className="facility-scope"> · {LINE.name}</span>
      </span>
      {period && (
        <>
          <span className="sep" />
          <PeriodSelect />
        </>
      )}
      <div className="spacer" />
      {actions}
      {canAsk && (
        <button className="btn" onClick={openChat} title="Ask the Copilot about what is on screen (rule-based analysis of the simulated plant, plus a language-model agent when one is configured on the server)">
          <MessageSquareText size={14} />
          <span className="btn-label">Ask</span>
        </button>
      )}
      {canScenarios && (
        <button className={`btn ${active ? 'on' : ''}`} onClick={() => setScenariosOpen(true)} title="Simulate a scenario (breakdown, slowdown, defects, delays…) or reset the demo">
          <SlidersHorizontal size={14} />
          <span className="btn-label">Scenarios</span>
          {active ? <span className="num">{active}</span> : null}
        </button>
      )}
      <DemoControls />
      <UserMenu />
    </header>
  );
}

/** Presentation mode hides navigation and header for every workspace. */
export const usePresenting = () => useTwin((s) => s.uiHidden);
