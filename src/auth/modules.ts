/**
 * PolyX modules of the Factory Twin. The ids must match the module values created in the PolyX
 * portal exactly. `read` opens a workspace or feature; `write` covers the module's create and update
 * permissions (PolyX's create / update / delete all count as write).
 */
import type { WorkspaceId } from '../app/store';

export type ModuleId = 'overview' | 'twin' | 'production' | 'quality' | 'fleet' | 'events' | 'compliance' | 'copilot' | 'scenarios' | 'settings';

export type Access = 'read' | 'write';

/** The module that opens each workspace (read). */
export const WORKSPACE_MODULE: Record<WorkspaceId, ModuleId> = {
  overview: 'overview',
  twin: 'twin',
  production: 'production',
  quality: 'quality',
  fleet: 'fleet',
  events: 'events',
  compliance: 'compliance',
  copilot: 'copilot',
};

/** What a missing write permission means, for the disabled controls' tooltips. */
export const WRITE_LABEL: Record<ModuleId, string> = {
  overview: 'Overview',
  twin: 'Factory Twin',
  production: 'Production (assumptions)',
  quality: 'Quality',
  fleet: 'Fleet',
  events: 'Events (acknowledge, investigate, resolve, assign, notes)',
  compliance: 'Compliance (decisions, actions, sources)',
  copilot: 'Copilot',
  scenarios: 'Scenarios (start, stop, skip time, reset)',
  settings: 'Settings (thresholds, camera streams)',
};
