#!/usr/bin/env node
/**
 * Release gate (GC-035). Run before merging a release, locally and against the Vercel preview:
 *
 *   npm run gate:release
 *
 * Three steps; any failure exits 1 and names the failed step(s). A non-zero exit means no merge
 * and no deployment.
 *   1. tests   — `vitest run` must exit 0 (TC-064).
 *   2. diff    — 0 files changed under the simulation and 3D twin paths since the base commit.
 *   3. videos  — every video in public/videos has the project owner's written confirmation in
 *                docs/video-confirmations.json; an unconfirmed video fails the gate and must be
 *                kept out of the release.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const VIDEO = /\.(mp4|webm|mov|m4v)$/i;

export function stepTests(cfg, cwd) {
  const [cmd, ...args] = cfg.testCommand;
  const r = spawnSync(cmd, args, { cwd, stdio: cfg.quiet ? 'pipe' : 'inherit', shell: process.platform === 'win32' });
  return r.status === 0 ? { ok: true, message: 'tests: vitest run exited 0' } : { ok: false, message: `tests: ${cfg.testCommand.join(' ')} exited ${r.status ?? 'with an error'}` };
}

export function stepDiff(cfg, cwd) {
  let out;
  try {
    out = execFileSync('git', ['diff', '--name-only', cfg.base, '--', ...cfg.protectedPaths], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return { ok: false, message: `diff: could not compare with ${cfg.base} (fail closed)` };
  }
  const changed = out.split('\n').filter(Boolean);
  return changed.length
    ? { ok: false, message: `diff: ${changed.length} simulation / 3D twin file(s) changed since ${cfg.base}: ${changed.join(', ')}` }
    : { ok: true, message: `diff: 0 files changed under ${cfg.protectedPaths.join(', ')} since ${cfg.base}` };
}

export function stepVideos(cfg, cwd) {
  const dir = join(cwd, cfg.videoDir);
  const videos = existsSync(dir) ? readdirSync(dir).filter((f) => VIDEO.test(f)) : [];
  let confirmed;
  try {
    const list = JSON.parse(readFileSync(join(cwd, cfg.confirmations), 'utf8')).confirmations;
    if (!Array.isArray(list)) throw new Error('not a list');
    confirmed = new Set(list.filter((c) => c && c.file && c.confirmedBy && c.date && c.reference).map((c) => c.file));
  } catch {
    return { ok: false, message: `videos: the confirmations file ${cfg.confirmations} is missing or unreadable (fail closed)` };
  }
  const missing = videos.filter((v) => !confirmed.has(v));
  return missing.length
    ? { ok: false, message: `videos: ${missing.length} of ${videos.length} video(s) without a written confirmation, keep them out of the release: ${missing.join(', ')}` }
    : { ok: true, message: `videos: all ${videos.length} video(s) confirmed in writing` };
}

export function runGate(cfg, cwd = process.cwd()) {
  const results = [
    { step: 'tests', ...stepTests(cfg, cwd) },
    { step: 'diff', ...stepDiff(cfg, cwd) },
    { step: 'videos', ...stepVideos(cfg, cwd) },
  ];
  const failed = results.filter((r) => !r.ok).map((r) => r.step);
  return { results, failed, code: failed.length ? 1 : 0 };
}

function main(argv) {
  const i = argv.indexOf('--config');
  const path = i > 0 ? argv[i + 1] : 'scripts/release-gate.config.json';
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    console.error(`FAIL  the gate settings ${path} are missing or unreadable`);
    return 1;
  }
  const b = argv.indexOf('--base');
  if (b > 0) cfg.base = argv[b + 1];
  const { results, failed, code } = runGate(cfg);
  console.log('\nRelease gate');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.message}`);
  console.log(code ? `\nRelease gate FAILED at: ${failed.join(', ')}. Do not merge or deploy.` : '\nRelease gate passed.');
  return code;
}

if (process.argv[1]?.endsWith('release-gate.mjs')) process.exitCode = main(process.argv);
