/** GC-034: the key scan finds a leaked key by label and last 4 characters, and fails closed. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const KEY = 'test-key-value-0123456789-ABCD'; // a made-up value; never a real key
const OTHER = 'second-test-secret-9876543210-wxyz';

/** A throwaway project: a bundle folder, a docs folder, a key list and an env file. */
function project(opts: { bundle?: string; doc?: string; config?: object | null; env?: Record<string, string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'keyscan-'));
  mkdirSync(join(dir, 'dist', 'assets'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'dist', 'index.html'), '<html><script src="/assets/app.js"></script></html>');
  writeFileSync(join(dir, 'dist', 'assets', 'app.js'), opts.bundle ?? 'console.log("clean bundle")');
  writeFileSync(join(dir, 'docs', 'notes.md'), opts.doc ?? '# Notes\nThe AI Studio key is named by label only (…ABCD).');
  const config = opts.config === undefined
    ? { bundle: join(dir, 'dist'), documents: [join(dir, 'docs')], keys: [{ label: 'Test model key', env: 'TEST_MODEL_KEY', last4: 'ABCD' }, { label: 'Test secret', env: 'TEST_SECRET', last4: null }] }
    : opts.config;
  if (config) writeFileSync(join(dir, 'keys.json'), JSON.stringify(config));
  writeFileSync(join(dir, '.env.test'), Object.entries(opts.env ?? { TEST_MODEL_KEY: KEY, TEST_SECRET: OTHER }).map(([k, v]) => `${k}=${v}`).join('\n'));
  return dir;
}
function run(dir: string, extra: string[] = []) {
  try {
    return { code: 0, out: execFileSync(process.execPath, ['scripts/key-scan.mjs', '--config', join(dir, 'keys.json'), '--env', join(dir, '.env.test'), ...extra], { encoding: 'utf8', stdio: 'pipe' }) };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: err.stdout + err.stderr };
  }
}

describe('key scan (GC-034)', () => {
  it('passes with 0 matches on a clean bundle and clean documents', () => {
    const r = run(project());
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/PASS {2}0 key matches/);
  });

  it('T2: a bundle seeded with 1 key value gives 1 match by label and last 4, exit non-zero, never the value', () => {
    const r = run(project({ bundle: `const k = "${KEY}";` }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/LEAK {2}Test model key \(…ABCD\) found in bundle/);
    expect(r.out.match(/LEAK/g)).toHaveLength(1);
    expect(r.out).not.toContain(KEY);
  });

  it('T3: a document seeded with a key value fails, naming the key by label only', () => {
    const r = run(project({ doc: `Do not do this: ${OTHER}` }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/LEAK {2}Test secret \(…wxyz\) found in documents/);
    expect(r.out).not.toContain(OTHER);
  });

  it('T4: fails closed when the key list, the bundle or the document folder cannot be read', () => {
    expect(run(project({ config: null })).code).toBe(2);
    const noBundle = project();
    expect(run(noBundle, ['--bundle', join(noBundle, 'missing-dist')])).toMatchObject({ code: 2, out: expect.stringMatching(/could not read bundle/) });
    const dir = project();
    const cfg = JSON.parse(readFileSync(join(dir, 'keys.json'), 'utf8'));
    writeFileSync(join(dir, 'keys.json'), JSON.stringify({ ...cfg, documents: [join(dir, 'no-docs')] }));
    expect(run(dir)).toMatchObject({ code: 2, out: expect.stringMatching(/could not read documents/) });
  });

  it('fails closed when no key value is available to search for', () => {
    const r = run(project({ env: {} }));
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/nothing to scan for/);
  });

  it('warns when a value does not end in the recorded last 4 characters', () => {
    const r = run(project({ env: { TEST_MODEL_KEY: 'another-value-0000000000-ZZZZ', TEST_SECRET: OTHER } }));
    expect(r.out).toMatch(/WARN {2}Test model key \(…ABCD\): the value in TEST_MODEL_KEY does not end in ABCD/);
    expect(r.out).not.toContain('another-value');
  });

  it('T1: the key list holds labels, variable names and last 4 characters only', () => {
    const cfg = JSON.parse(readFileSync('scripts/key-scan.config.json', 'utf8')) as { keys: { label: string; env: string; last4: string | null }[] };
    expect(cfg.keys.find((k) => k.env === 'AI_STUDIO_LLM_KEY')).toMatchObject({ last4: 'qGaQ' });
    for (const k of cfg.keys) {
      expect(Object.keys(k).sort()).toEqual(['env', 'label', 'last4']);
      expect(k.last4 === null || /^.{4}$/.test(k.last4)).toBe(true);
    }
  });
});
