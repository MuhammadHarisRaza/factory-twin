#!/usr/bin/env node
/**
 * Key scan (GC-034): searches the built browser bundle and the project documents for the value of
 * every key in scripts/key-scan.config.json. A match means a key leaked: the scan exits 1.
 *
 *   npm run build && npm run scan:keys                         # values from the environment
 *   npm run scan:keys -- --env .env.production.local           # values from a pulled env file
 *   npm run scan:keys -- --docs ../sdlc                         # also scan more document folders
 *
 * It fails closed (exit 2) when the key list is missing or unreadable, when the bundle or a
 * document folder cannot be read, or when no key value is available to search for.
 * Output names each key by label and last 4 characters only, never by value.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnvFile } from './predemo-check.mjs';

const TEXT = /\.(js|mjs|cjs|css|html|json|map|txt|md|svg|xml|webmanifest)$/i;

/** All files under a path (a file or a folder); throws when it cannot be read. */
export function filesUnder(path) {
  const st = statSync(path);
  if (st.isFile()) return [path];
  return readdirSync(path).flatMap((name) => (name === 'node_modules' || name === '.git' ? [] : filesUnder(join(path, name))));
}

const tag = (k) => `${k.label} (…${k.last4 ?? (k.value ? k.value.slice(-4) : '????')})`;

/**
 * Scans `targets` ({ name, files }) for each key value. Returns the report lines and the exit code
 * (0 clean, 1 a key found, 2 could not scan). Never puts a key value in a line.
 */
export function scan(keys, targets) {
  const lines = [];
  const usable = keys.filter((k) => typeof k.value === 'string' && k.value.trim().length >= 8);
  for (const k of keys.filter((k) => !usable.includes(k))) lines.push(`SKIP  ${tag(k)}: no value in ${k.env}, not scanned`);
  for (const k of usable) if (k.last4 && k.value.slice(-4) !== k.last4) lines.push(`WARN  ${tag(k)}: the value in ${k.env} does not end in ${k.last4}`);
  if (!usable.length) return { code: 2, lines: [...lines, 'FAIL  no key value available: nothing to scan for (fail closed)'] };
  let matches = 0;
  for (const t of targets) {
    for (const file of t.files) {
      let text;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        return { code: 2, lines: [...lines, `FAIL  could not read ${file} (fail closed)`] };
      }
      for (const k of usable) {
        if (text.includes(k.value.trim())) {
          matches += 1;
          lines.push(`LEAK  ${tag(k)} found in ${t.name}: ${file}`);
        }
      }
    }
  }
  lines.push(matches ? `FAIL  ${matches} key match(es): do not merge or deploy` : `PASS  0 key matches in ${targets.map((t) => `${t.name} (${t.files.length} files)`).join(', ')}`);
  return { code: matches ? 1 : 0, lines };
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i > 0 ? argv[i + 1] : undefined;
  };
  const configPath = arg('--config') ?? 'scripts/key-scan.config.json';
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!Array.isArray(config.keys) || !config.keys.length) throw new Error('empty');
  } catch {
    console.error(`FAIL  the key list ${configPath} is missing or unreadable (fail closed)`);
    return 2;
  }
  const envFile = arg('--env');
  const env = envFile ? parseEnvFile(readFileSync(envFile, 'utf8')) : process.env;
  const keys = config.keys.map((k) => ({ ...k, value: env[k.env] }));
  const bundle = arg('--bundle') ?? config.bundle;
  const docs = [...config.documents, ...argv.flatMap((a, i) => (argv[i - 1] === '--docs' ? [a] : []))];
  const targets = [];
  for (const [name, paths] of [['bundle', [bundle]], ['documents', docs]]) {
    const files = [];
    for (const p of paths) {
      if (!existsSync(p)) {
        console.error(`FAIL  could not read ${name} path ${resolve(p)} (fail closed)${name === 'bundle' ? ': run npm run build first' : ''}`);
        return 2;
      }
      files.push(...filesUnder(p).filter((f) => name === 'documents' || TEXT.test(f)));
    }
    targets.push({ name, files });
  }
  const { code, lines } = scan(keys, targets);
  for (const l of lines) (l.startsWith('LEAK') || l.startsWith('FAIL') ? console.error : console.log)(l);
  return code;
}

if (process.argv[1]?.endsWith('key-scan.mjs')) process.exitCode = main(process.argv);
