/** GC-036: the acceptance test 3 report counts wrong figures, computes the 95th percentile and states the outcome. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ES module script without type declarations
import { percentile, render, summarize } from './at3-report.mjs';

const QS = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'];
/** A complete run: 15 attempts, every figure matching, response times 2.0 s to 9.0 s. */
function complete() {
  return {
    questions: QS.map((id) => ({ id, text: `Prepared question ${id}?`, confirmation: 'email 2026-12-01' })),
    target: { seconds: 10, confirmation: 'email 2026-12-01' },
    attempts: Array.from({ length: 15 }, (_, i) => ({ n: i + 1, question: QS[Math.floor(i / 3)], reported: '12 480', data: '12,480', inCode: true, seconds: 2 + i * 0.5, status: 200 })),
  };
}

describe('acceptance test 3 report (GC-036)', () => {
  it('T1: the committed template has 15 numbered attempts, 6 recorded fields each, Q1 to Q5 and T', () => {
    const r = JSON.parse(readFileSync('docs/acceptance-test-3.json', 'utf8'));
    expect(r.attempts.map((a: { n: number }) => a.n)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    for (const a of r.attempts) for (const f of ['question', 'reported', 'data', 'inCode', 'seconds']) expect(a, f).toHaveProperty(f);
    expect(r.questions.map((q: { id: string }) => q.id)).toEqual(QS);
    expect(r.target).toHaveProperty('seconds');
  });

  it('T2: unconfirmed questions or T are open dependencies and the test is not run', () => {
    const s = summarize(JSON.parse(readFileSync('docs/acceptance-test-3.json', 'utf8')));
    expect(s.outcome).toBe('not run');
    expect(s.open).toContain('target T not confirmed');
  });

  it('TC-025: all 15 matching, p95 within T: passed with 0 wrong figures', () => {
    const s = summarize(complete());
    expect(s).toMatchObject({ outcome: 'passed', wrong: 0, errors: 0, p95: 9 });
    expect(render(complete())).toMatch(/\*\*Outcome:\*\* passed/);
  });

  it('TC-026: one attempt reporting a different figure: 1 wrong figure, failed', () => {
    const r = complete();
    r.attempts[7].reported = '12 840';
    const s = summarize(r);
    expect(s).toMatchObject({ wrong: 1, outcome: 'failed' });
    expect(render(r)).toMatch(/\*\*mismatch\*\*/);
  });

  it('T3: an error status is recorded with no figure and fails the test', () => {
    const r = complete();
    Object.assign(r.attempts[0], { status: 504, reported: null });
    expect(summarize(r)).toMatchObject({ errors: 1, wrong: 0, outcome: 'failed', structure: [] });
  });

  it('TC-028: a missing question, reported figure or data figure makes the report incomplete, naming the attempt', () => {
    const r = complete();
    r.attempts[3].data = null as unknown as string;
    r.attempts.pop();
    const s = summarize(r);
    expect(s.outcome).toBe('incomplete');
    expect(s.structure).toEqual(['14 attempts, 15 required', 'attempt 4: missing data figure']);
  });

  it('TC-085: the 95th percentile is the nearest rank, and above T fails', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 95)).toBe(15);
    expect(percentile([3, 1, 2], 50)).toBe(2);
    const r = complete();
    r.target.seconds = 8;
    expect(summarize(r)).toMatchObject({ p95: 9, outcome: 'failed', wrong: 0 });
  });
});
