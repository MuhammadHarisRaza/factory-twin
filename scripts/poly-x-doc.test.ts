/** GC-001 T11 (TC-001): each of FR-01 to FR-09 in docs/poly-x-integration.md names files that exist. */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const doc = readFileSync('docs/poly-x-integration.md', 'utf8');

describe('Poly-X as-built document (TC-001)', () => {
  it('names at least 1 existing file for each of FR-01 to FR-09', () => {
    for (let i = 1; i <= 9; i++) {
      const id = `FR-0${i}`;
      const row = doc.split('\n').find((l) => l.startsWith(`| ${id} |`));
      expect(row, id).toBeDefined();
      const cells = row!.split('|').map((c) => c.trim());
      const paths = [...cells[3].matchAll(/`([\w./[\]-]+\.(?:ts|tsx|mjs))`/g)].map((m) => m[1]);
      expect(paths.length, id).toBeGreaterThan(0);
      for (const p of paths) expect(existsSync(p), `${id} names ${p}`).toBe(true);
    }
  });

  it('holds no secret values', () => {
    expect(doc).not.toMatch(/\bsk[_-][A-Za-z0-9]{8,}/);
    expect(doc).not.toMatch(/pk_live_[A-Za-z0-9]{4,}/);
  });
});
