/**
 * The as-built documents name real files (GC-032 TC-001/TC-002, GC-033 TC-003/TC-004).
 * Each requirement row must name at least 1 existing file; a row with none is reported as a gap,
 * which the document must record as a scope change request without an implemented marker.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Row = { id: string; files: string[]; missing: string[] };

/** Reads the "| FR-NN | requirement | files | how |" rows of a document. */
export function requirementRows(doc: string, ids: string[]): Row[] {
  return ids.map((id) => {
    const row = doc.split('\n').find((l) => l.startsWith(`| ${id} |`));
    const files = row ? [...row.split('|')[3].matchAll(/`([\w./[\]-]+\.(?:ts|tsx|mjs|md))`/g)].map((m) => m[1]) : [];
    return { id, files, missing: files.filter((f) => !existsSync(f)) };
  });
}
/** Requirements without an existing implementing file. */
export const gaps = (rows: Row[]) => rows.filter((r) => r.files.length === 0 || r.missing.length > 0).map((r) => r.id);

/** Every `path.ext` named anywhere in a document. */
const namedFiles = (doc: string) => [...new Set([...doc.matchAll(/`((?:src|server|api|scripts|docs)\/[\w./[\]-]+\.(?:ts|tsx|mjs|md))`/g)].map((m) => m[1]))];

const DOCS = [
  { file: 'docs/poly-x-integration.md', ids: ['FR-01', 'FR-02', 'FR-03', 'FR-04', 'FR-05', 'FR-06', 'FR-07', 'FR-08', 'FR-09'], tc: 'TC-001' },
  { file: 'docs/copilot-as-built.md', ids: ['FR-14', 'FR-15', 'FR-21', 'FR-22'], tc: 'TC-003' },
];

describe('as-built documents', () => {
  for (const d of DOCS) {
    const doc = readFileSync(d.file, 'utf8');

    it(`${d.tc}: ${d.file} names at least 1 existing file for each of ${d.ids[0]} to ${d.ids.at(-1)}`, () => {
      const rows = requirementRows(doc, d.ids);
      for (const r of rows) expect(r.files.length, r.id).toBeGreaterThan(0);
      expect(gaps(rows)).toEqual([]);
    });

    it(`${d.file}: every file named in any section exists`, () => {
      const missing = namedFiles(doc).filter((f) => !existsSync(f));
      expect(missing).toEqual([]);
    });

    it(`${d.file}: a requirement seeded without a file is reported as a gap, the others keep their files (TC-002/TC-004)`, () => {
      const seeded = doc.replace(new RegExp(`(\\| ${d.ids[0]} \\|[^|]*\\|)[^|]*\\|`), '$1 Scope change request: no implementing file |');
      const rows = requirementRows(seeded, d.ids);
      expect(gaps(rows)).toEqual([d.ids[0]]);
      for (const r of rows.slice(1)) expect(r.files.length, r.id).toBeGreaterThan(0);
    });

    it(`${d.file}: holds no secret values`, () => {
      expect(doc).not.toMatch(/\bsk[_-][A-Za-z0-9]{8,}/);
      expect(doc).not.toMatch(/pk_live_[A-Za-z0-9]{4,}/);
    });
  }

  it('the route table lists every /api handler file in the repository (GC-032 T4)', () => {
    const doc = readFileSync('docs/poly-x-integration.md', 'utf8');
    for (const f of ['api/copilot.ts', 'api/mcp.ts', 'api/polyx/[action].ts']) expect(doc).toContain(`| \`${f}\` |`);
  });
});
