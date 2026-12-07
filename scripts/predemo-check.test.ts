/** GC-004: the pre-demo check fails when production would not require sign-in. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ES module script without type declarations
import { checkProduction, parseEnvFile } from './predemo-check.mjs';

const GOOD = { POLY_AUTH_BASE_URL: 'https://polyx.example/poly-x/poly-auth/v1', POLYX_CLIENT_ID: 'pk_live_x', POLYX_REDIRECT_URI: 'https://app.example/api/polyx/callback', POLY_ROLE_PLATFORM_ADMIN: 'Super Admin' };
const failed = (env: Record<string, string>) => (checkProduction(env) as { name: string; ok: boolean }[]).filter((r) => !r.ok).map((r) => r.name);

/** Runs the script as a release step would, against an env file; returns the exit code and output. */
function run(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'predemo-'));
  const file = join(dir, '.env.production.local');
  writeFileSync(file, Object.entries(env).map(([k, v]) => `${k}="${v}"`).join('\n'));
  try {
    return { code: 0, out: execFileSync(process.execPath, ['scripts/predemo-check.mjs', file], { encoding: 'utf8', stdio: 'pipe' }) };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: err.stdout + err.stderr };
  }
}

describe('pre-demo check (GC-004)', () => {
  it('passes when POLYX_AUTH_REQUIRED is unset or true (T1)', () => {
    expect(failed(GOOD)).toEqual([]);
    expect(failed({ ...GOOD, POLYX_AUTH_REQUIRED: 'true' })).toEqual([]);
    expect(failed({ ...GOOD, POLYX_AUTH_REQUIRED: ' TRUE ' })).toEqual([]);
  });

  it('fails, naming POLYX_AUTH_REQUIRED, when it is false or optional (T1)', () => {
    expect(failed({ ...GOOD, POLYX_AUTH_REQUIRED: 'false' })).toEqual(['POLYX_AUTH_REQUIRED']);
    expect(failed({ ...GOOD, POLYX_AUTH_REQUIRED: 'optional' })).toEqual(['POLYX_AUTH_REQUIRED']);
  });

  it('fails when a Poly-X setting is missing, which would lock the app (T3, TC-080)', () => {
    expect(failed({ ...GOOD, POLYX_CLIENT_ID: '' })).toEqual(['POLYX_CLIENT_ID']);
    const { POLY_AUTH_BASE_URL: _drop, ...rest } = GOOD;
    expect(failed(rest)).toEqual(['POLY_AUTH_BASE_URL']);
  });

  it('only warns when no full-access role is set', () => {
    expect(failed({ ...GOOD, POLY_ROLE_PLATFORM_ADMIN: '' })).toEqual([]);
  });

  it('reads a pulled env file', () => {
    expect(parseEnvFile('# comment\nPOLYX_AUTH_REQUIRED="optional"\nexport POLYX_CLIENT_ID=pk_1\n\n')).toEqual({ POLYX_AUTH_REQUIRED: 'optional', POLYX_CLIENT_ID: 'pk_1' });
  });

  it('exits 1 for false and optional and 0 for unset and true, never printing a value (T1, T2)', () => {
    for (const [value, code] of [['false', 1], ['optional', 1], ['true', 0], [undefined, 0]] as const) {
      const env = value === undefined ? GOOD : { ...GOOD, POLYX_AUTH_REQUIRED: value };
      const r = run(env);
      expect(r.code, String(value)).toBe(code);
      expect(r.out).toContain('POLYX_AUTH_REQUIRED');
      expect(r.out).not.toContain('pk_live_x');
    }
  });
});
