#!/usr/bin/env node
/**
 * Pre-demo check (GC-004): run before a demo or a release against the PRODUCTION settings.
 *
 *   npm run check:predemo                       # reads the current environment
 *   npm run check:predemo -- .env.production.local   # or a file from `vercel env pull --environment=production`
 *   npm run check:predemo -- --url https://factory-twin-fs94.vercel.app   # live checks (GC-038, scripts/predemo-live.mjs)
 *
 * It fails (exit 1) when production would not require sign-in:
 * - POLYX_AUTH_REQUIRED is 'false' or 'optional' (anyone with the link could use the app);
 * - a Poly-X setting is missing (the app would be locked: POLYX_MISCONFIGURED).
 * It prints variable names and verdicts only, never a value of a secret.
 */
import { readFileSync } from 'node:fs';
import { liveChecks, runChecks } from './predemo-live.mjs';

/** Reads KEY=VALUE lines (quotes stripped); comments and blank lines are skipped. */
export function parseEnvFile(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const REQUIRED_SETTINGS = ['POLY_AUTH_BASE_URL', 'POLYX_CLIENT_ID', 'POLYX_REDIRECT_URI'];

/** The verdicts for one set of settings: [{ name, ok, message }]. */
export function checkProduction(env) {
  const results = [];
  const flag = (env.POLYX_AUTH_REQUIRED ?? '').trim().toLowerCase();
  const modeOk = flag === '' || flag === 'true';
  results.push({
    name: 'POLYX_AUTH_REQUIRED',
    ok: modeOk,
    message: modeOk
      ? `POLYX_AUTH_REQUIRED is ${flag === '' ? 'unset' : 'true'}: sign-in is required.`
      : `POLYX_AUTH_REQUIRED is '${flag}': production must be unset or 'true', otherwise the app is open without sign-in.`,
  });
  for (const name of REQUIRED_SETTINGS) {
    const ok = !!(env[name] ?? '').trim();
    results.push({ name, ok, message: ok ? `${name} is set.` : `${name} is missing: the app would be locked (POLYX_MISCONFIGURED).` });
  }
  const admin = !!(env.POLY_ROLE_PLATFORM_ADMIN ?? '').trim();
  results.push({ name: 'POLY_ROLE_PLATFORM_ADMIN', ok: true, warning: !admin, message: admin ? 'POLY_ROLE_PLATFORM_ADMIN is set.' : 'POLY_ROLE_PLATFORM_ADMIN is not set: no role has full access (warning only).' });
  return results;
}

async function live(url) {
  console.log(`Live pre-demo check against ${url}`);
  const { results, failed, code } = await runChecks(liveChecks(url, { cookie: process.env.PREDEMO_COOKIE ?? '' }));
  for (const r of results) console.log(`${r.ok ? (r.skipped ? 'SKIP' : 'PASS') : 'FAIL'}  ${r.name}: ${r.message}`);
  console.log(code ? `Live pre-demo check failed: ${failed.join(', ')}.` : 'Live pre-demo check passed.');
  return code;
}

function main(argv) {
  const u = argv.indexOf('--url');
  if (u > 0) return live(argv[u + 1]);
  const file = argv[2];
  const env = file ? parseEnvFile(readFileSync(file, 'utf8')) : process.env;
  const results = checkProduction(env);
  for (const r of results) console.log(`${r.ok ? (r.warning ? 'WARN' : 'PASS') : 'FAIL'}  ${r.message}`);
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    console.error(`Pre-demo check failed: ${failed.map((r) => r.name).join(', ')}.`);
    return 1;
  }
  console.log('Pre-demo check passed.');
  return 0;
}

if (process.argv[1]?.endsWith('predemo-check.mjs')) Promise.resolve(main(process.argv)).then((code) => (process.exitCode = code));
