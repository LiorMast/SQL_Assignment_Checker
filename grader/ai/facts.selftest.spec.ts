import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { pipelines } from '../../exercises/pipelines';
import { exercises } from '../../exercises/registry';
import { EX1_FACT_KINDS } from '../../exercises/ex1/pipeline';
import { factsSchema, loadFacts } from './facts';
import type { FakeResponse } from './fake-claude';
import { withinSubmission, type ReviewResult } from './review';

const FAKE = path.join(__dirname, 'fake-claude.ts');
const FACTS = path.join(__dirname, 'facts.ts');

const fact = (id: string, part = 'erd') => ({ id, part, kind: 'entity', text: `עובדה ${id}`, alternatives: '', comment: 'ERD_MISSING_ENTITY' });
const place = (page: number, x = 0.5) => ({ page, x, y: 0.5, detail: `פריט בעמוד ${page}`, facts: [] });

/** Runs buildFacts in a child with a temp data root and a fake claude; returns its error message, if any. */
function buildFactsIn(out: string, response: FakeResponse, opts: { force?: boolean } = {}): { error?: string; calls: number } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-'));
  try {
    const bin = path.join(tmp, 'claude');
    fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" --import "${pathToFileURL(require.resolve('tsx')).href}" "${FAKE}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(tmp, 'responses.json'), JSON.stringify({ facts: response }));
    const log = path.join(tmp, 'calls.jsonl');
    const code = `require(${JSON.stringify(FACTS)}).buildFacts('ex1',${JSON.stringify({ ...opts, out })}).then(()=>console.log('@@'),e=>console.log('@@'+e.message))`;
    const stdout = execFileSync(process.execPath, ['--import', 'tsx', '-e', code], {
      env: { ...process.env, GRADER_DATA_ROOT: tmp, GRADER_CLAUDE_BIN: bin, FAKE_CLAUDE_RESPONSES: path.join(tmp, 'responses.json'), FAKE_CLAUDE_LOG: log },
      encoding: 'utf8',
    });
    const error = stdout.slice(stdout.lastIndexOf('@@') + 2).trim();
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('"start"')).length : 0;
    return { ...(error ? { error } : {}), calls };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('the fact sheet schema needs unique ids and a comment of the table', () => {
  const schema = factsSchema(exercises.ex1, EX1_FACT_KINDS);
  expect(schema.safeParse({ facts: [fact('F01'), fact('F02', 'ddl')] }).success).toBe(true);
  expect(schema.safeParse({ facts: [fact('F01'), fact('F01')] }).success).toBe(false);
  expect(schema.safeParse({ facts: [{ ...fact('F01'), comment: 'NO_SUCH_COMMENT' }] }).success).toBe(false);
  expect(schema.safeParse({ facts: [] }).success).toBe(false);
});

test("a fact's part is one of the exercise's sections, and its kind one of the exercise's kinds", () => {
  const schema = factsSchema(exercises.ex1, ['column', 'condition']);
  expect(schema.safeParse({ facts: [{ ...fact('F01', 'constraints'), kind: 'condition' }] }).success).toBe(true);
  expect(schema.safeParse({ facts: [{ ...fact('F01'), kind: 'entity' }] }).success).toBe(false);
  expect(schema.safeParse({ facts: [{ ...fact('F01', 'q1'), kind: 'column' }] }).success).toBe(false);
});

test('loadFacts: a sheet that does not validate is no sheet', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-'));
  try {
    const file = path.join(dir, 'facts.json');
    fs.writeFileSync(file, JSON.stringify({ facts: [fact('F01')] }));
    expect(loadFacts('ex1', file)?.facts.map((f) => f.id)).toEqual(['F01']);
    fs.writeFileSync(file, '{ not json');
    expect(loadFacts('ex1', file)).toBeUndefined();
    expect(loadFacts('ex1', path.join(dir, 'none.json'))).toBeUndefined();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildFacts keeps an existing sheet unless forced, and writes what the AI answers', () => {
  test.setTimeout(240_000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-out-'));
  try {
    const out = path.join(dir, 'facts.json');
    fs.writeFileSync(out, '{"edited": true}');
    const kept = buildFactsIn(out, { output: { facts: [fact('F01')] } });
    expect(kept.error).toContain('--force');
    expect(kept.calls).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toBe('{"edited": true}');

    // The sources are course material (git-ignored): without them buildFacts refuses before asking the AI.
    const sources = Object.values(pipelines.ex1.facts!.sources);
    const forced = buildFactsIn(out, { output: { facts: [fact('F01'), fact('F02', 'nf')] } }, { force: true });
    if (!sources.every((f) => fs.existsSync(f))) {
      expect(forced.error).toContain('missing source');
      return;
    }
    expect(forced.error).toBeUndefined();
    expect(forced.calls).toBe(1);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).facts.map((f: { id: string }) => f.id)).toEqual(['F01', 'F02']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('withinSubmission merges places by key, drops places and pages past the last page, keeps known facts once', () => {
  const r: ReviewResult & { tableMap: Record<string, string>; failedStatements: [] } = {
    suggestions: [
      { key: 'ERD_MISSING_ENTITY', detail: 'א', evidence: 'e1', reason: 'r1', places: [place(2, 0.1), place(9)] },
      { key: 'ERD_MISSING_ENTITY', detail: 'ב', evidence: 'e2', reason: 'r2', places: [place(3, 0.3)] },
      { key: 'ERD_ISA', detail: 'ג', evidence: 'e3', reason: 'r3', places: [place(1)] },
    ],
    checklist: [
      { fact: 'F01', status: 'done', note: '' },
      { fact: 'F01', status: 'missing', note: 'twice' },
      { fact: 'F99', status: 'missing', note: 'not on the sheet' },
      { fact: 'F02', status: 'wrong', note: 'עמוד שגוי', page: 9 },
      { fact: 'F03', status: 'missing', note: '', page: 2 },
    ],
    tableMap: {},
    failedStatements: [],
    reviewNotes: [],
  };
  const reviews: string[] = [];
  const out = withinSubmission(r, 4, new Set(['F01', 'F02', 'F03']), reviews);
  expect(out.suggestions.map((s) => [s.key, s.places.map((p) => p.page)])).toEqual([
    ['ERD_MISSING_ENTITY', [2, 3]],
    ['ERD_ISA', [1]],
  ]);
  expect(out.suggestions[0].detail).toBe('א; ב');
  expect(reviews).toEqual([expect.stringContaining('ERD_MISSING_ENTITY')]);
  expect(out.checklist).toEqual([
    { fact: 'F01', status: 'done', note: '' },
    { fact: 'F02', status: 'wrong', note: 'עמוד שגוי' },
    { fact: 'F03', status: 'missing', note: '', page: 2 },
  ]);
});
