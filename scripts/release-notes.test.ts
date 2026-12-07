/** GC-037: the release notes list SCOPE-003 to SCOPE-010, each delivered or not delivered, never blank. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const doc = readFileSync('docs/RELEASE-NOTES.md', 'utf8');
const SCOPES = ['003', '004', '005', '006', '007', '008', '009', '010'].map((n) => `SCOPE-${n}`);
const row = (id: string) => doc.split('\n').find((l) => l.startsWith(`| ${id} |`))!.split('|').map((c) => c.trim());

describe('release notes (GC-037)', () => {
  it('T1: 8 rows, SCOPE-003 to SCOPE-010, each with a status of delivered or not delivered and a note', () => {
    for (const id of SCOPES) {
      const r = row(id);
      expect(r, id).toBeDefined();
      expect(['delivered', 'not delivered'], id).toContain(r[3]);
      expect(r[4].length, id).toBeGreaterThan(10);
    }
  });

  it('TC-066/TC-067: every delivered row names a commit in this branch', () => {
    for (const id of SCOPES.filter((s) => row(s)[3] === 'delivered')) {
      const shas = [...row(id)[4].matchAll(/\b([0-9a-f]{7})\b/g)].map((m) => m[1]);
      expect(shas.length, id).toBeGreaterThan(0);
      for (const sha of shas) expect(() => execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { stdio: 'pipe' }), `${id} ${sha}`).not.toThrow();
    }
  });

  it('every not-delivered row says what is missing', () => {
    for (const id of SCOPES.filter((s) => row(s)[3] === 'not delivered')) expect(row(id)[4], id).toMatch(/Missing:/);
  });
});
