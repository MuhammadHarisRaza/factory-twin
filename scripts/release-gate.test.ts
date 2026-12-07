/** GC-035: the release gate stops on a failing test, a changed simulation or 3D twin file, or an unconfirmed video. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ES module script without type declarations
import { runGate } from './release-gate.mjs';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
const pass = [process.execPath, '-e', 'process.exit(0)'];
const failTests = [process.execPath, '-e', 'process.exit(1)'];

/** A throwaway repository with a simulation file, a 3D twin file and videos, committed as the base. */
function repo(videos: string[] = ['spray-drying.mp4'], confirmations: object[] = [{ videoId: 'spray-drying', file: 'spray-drying.mp4', confirmedBy: 'Project owner', date: '2026-12-01', reference: 'email 2026-12-01' }]) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-'));
  for (const d of ['src/sim', 'src/scene', 'src/ui', 'public/videos', 'docs']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'src/sim/engine.ts'), 'export const x = 1;\n');
  writeFileSync(join(dir, 'src/scene/Scene.tsx'), 'export const y = 1;\n');
  writeFileSync(join(dir, 'src/ui/panel.ts'), 'export const z = 1;\n');
  for (const v of videos) writeFileSync(join(dir, 'public/videos', v), 'not really a video');
  writeFileSync(join(dir, 'docs/video-confirmations.json'), JSON.stringify({ confirmations }));
  git(dir, 'init', '-q');
  git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '.');
  git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'base');
  return dir;
}
const cfg = (over: object = {}) => ({ testCommand: pass, quiet: true, base: 'HEAD', protectedPaths: ['src/sim', 'src/scene', 'src/twin'], videoDir: 'public/videos', confirmations: 'docs/video-confirmations.json', ...over });

describe('release gate (GC-035)', () => {
  it('passes with tests green, 0 protected files changed and every video confirmed', () => {
    const dir = repo();
    writeFileSync(join(dir, 'src/ui/panel.ts'), 'export const z = 2;\n'); // a change outside the protected paths
    expect(runGate(cfg(), dir)).toMatchObject({ code: 0, failed: [] });
  });

  it('T1: stops when a test fails, naming the tests step (TC-064)', () => {
    expect(runGate(cfg({ testCommand: failTests }), repo())).toMatchObject({ code: 1, failed: ['tests'] });
  });

  it('T2: stops when a simulation or 3D twin file changed, naming the file', () => {
    const dir = repo();
    writeFileSync(join(dir, 'src/sim/engine.ts'), 'export const x = 2;\n');
    writeFileSync(join(dir, 'src/scene/Scene.tsx'), 'export const y = 2;\n');
    const r = runGate(cfg(), dir);
    expect(r).toMatchObject({ code: 1, failed: ['diff'] });
    expect(r.results[1].message).toMatch(/2 simulation \/ 3D twin file\(s\) changed/);
    expect(r.results[1].message).toContain('src/sim/engine.ts');
    expect(r.results[1].message).toContain('src/scene/Scene.tsx');
  });

  it('T3, T4: stops when a video has no written confirmation, naming it', () => {
    const r = runGate(cfg(), repo(['spray-drying.mp4', 'unlisted-video.mp4']));
    expect(r).toMatchObject({ code: 1, failed: ['videos'] });
    expect(r.results[2].message).toMatch(/1 of 2 video\(s\) without a written confirmation.*unlisted-video\.mp4/);
  });

  it('counts a confirmation only when it names who confirmed, when and where it is kept', () => {
    const r = runGate(cfg(), repo(['spray-drying.mp4'], [{ file: 'spray-drying.mp4', confirmedBy: 'Project owner' }]));
    expect(r.failed).toEqual(['videos']);
  });

  it('T6: fails closed and names every failed step at once', () => {
    const dir = repo(['x.mp4'], []);
    writeFileSync(join(dir, 'src/sim/engine.ts'), 'changed\n');
    expect(runGate(cfg({ testCommand: failTests }), dir).failed).toEqual(['tests', 'diff', 'videos']);
    expect(runGate(cfg({ base: 'no-such-commit' }), repo()).failed).toEqual(['diff']);
    expect(runGate(cfg({ confirmations: 'docs/missing.json' }), repo()).failed).toEqual(['videos']);
  });
});
