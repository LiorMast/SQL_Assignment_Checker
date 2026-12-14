import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boxSvg, computedPins, inkSvg, markProblem, type InkMark, type MarksFile, type PinMark } from '../shared/doc';
import { runInDataRoot } from '../test-fixtures';

const pin = (id: string, x = 0.2): PinMark => ({ id, kind: 'pin', page: 1, x, y: 0.3, no: 4 });
const marks = { m: 'gui/doc/marks.ts' };

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'marks-'));
}

test.describe('marks file', () => {
  test('upsert adds, then replaces by id', () => {
    const root = tempRoot();
    try {
      const a = pin('aaaaaaaa');
      const first = runInDataRoot<MarksFile>(root, marks, `return m.upsertMark('ex1', '123456', ${JSON.stringify(a)});`);
      expect(first.marks).toEqual([a]);
      const second = runInDataRoot<MarksFile>(root, marks, `return m.upsertMark('ex1', '123456', ${JSON.stringify({ ...a, x: 0.5 })});`);
      expect(second.marks).toHaveLength(1);
      expect((second.marks[0] as PinMark).x).toBe(0.5);
      const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/annotations/123456.json'), 'utf8')) as MarksFile;
      expect(onDisk).toEqual({ version: 1, marks: [{ ...a, x: 0.5 }] });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('delete removes only that id', () => {
    const root = tempRoot();
    try {
      const out = runInDataRoot<MarksFile>(
        root,
        marks,
        `m.upsertMark('ex1', '123456', ${JSON.stringify(pin('aaaaaaaa'))});
         m.upsertMark('ex1', '123456', ${JSON.stringify(pin('bbbbbbbb'))});
         return m.deleteMark('ex1', '123456', 'aaaaaaaa');`,
      );
      expect(out.marks.map((x) => x.id)).toEqual(['bbbbbbbb']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a missing file is empty; setTablet keeps the marks', () => {
    const root = tempRoot();
    try {
      const out = runInDataRoot<{ empty: MarksFile; after: MarksFile }>(
        root,
        marks,
        `const empty = m.loadMarks('ex1', '123456');
         m.upsertMark('ex1', '123456', ${JSON.stringify(pin('aaaaaaaa'))});
         return { empty, after: m.setTablet('ex1', '123456', { pushedAt: '2026-12-08T10:00:00.000Z' }) };`,
      );
      expect(out.empty).toEqual({ version: 1, marks: [] });
      expect(out.after.tablet).toEqual({ pushedAt: '2026-12-08T10:00:00.000Z' });
      expect(out.after.marks).toHaveLength(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a corrupt file is a 500, not a crash', () => {
    const root = tempRoot();
    try {
      const file = path.join(root, 'manual-submissions/ex1/annotations/123456.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '{ not json');
      const out = runInDataRoot<{ status: number; message: string }>(
        root,
        marks,
        `try { m.loadMarks('ex1', '123456'); return { status: 0, message: '' }; } catch (e) { return { status: e.status, message: e.message }; }`,
      );
      expect(out).toEqual({ status: 500, message: 'קובץ הסימונים פגום' });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('collect() ignores annotations/', () => {
    const root = tempRoot();
    try {
      fs.mkdirSync(path.join(root, 'manual-submissions/ex1/annotations'), { recursive: true });
      const warnings = runInDataRoot<string[]>(root, { c: 'grader/prepare/collect.ts' }, `const w = []; c.collect('ex1', w); return w;`);
      expect(warnings.join('\n')).not.toContain('annotations');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

test.describe('marks', () => {
  test('markProblem refuses bad marks', () => {
    const ink: InkMark = { id: 'cccccccc', kind: 'ink', page: 1, color: '#d9480f', width: 0.003, points: [0.1, 0.1, 0.5, 0.2, 0.2, 0.5] };
    expect(markProblem(pin('aaaaaaaa'))).toBeUndefined();
    expect(markProblem(ink)).toBeUndefined();
    expect(markProblem({ id: 'dddddddd', kind: 'box', page: 2, x: 0.1, y: 0.1, w: 0.2, h: 0.1 })).toBeUndefined();
    expect(markProblem({ ...pin('A!aaaaaa') })).toEqual(expect.any(String));
    expect(markProblem({ ...pin('aaaaaaaa'), page: 0 })).toEqual(expect.any(String));
    expect(markProblem({ ...pin('aaaaaaaa'), x: 1.2 })).toEqual(expect.any(String));
    expect(markProblem({ ...pin('aaaaaaaa'), kind: 'note' })).toEqual(expect.any(String));
    expect(markProblem({ ...ink, points: [0.1, 0.1] })).toEqual(expect.any(String));
    expect(markProblem({ ...ink, color: 'red' })).toEqual(expect.any(String));
    const { no: _, ...noNumber } = pin('aaaaaaaa');
    expect(markProblem(noNumber)).toEqual(expect.any(String));
    expect(markProblem(null)).toEqual(expect.any(String));
    // item: the computed place a dragged pin replaces.
    expect(markProblem({ ...pin('aaaaaaaa'), item: 2 })).toBeUndefined();
    expect(markProblem({ ...pin('aaaaaaaa'), item: -1 })).toEqual(expect.any(String));
    expect(markProblem({ ...pin('aaaaaaaa'), item: 1.5 })).toEqual(expect.any(String));
  });

  test('computedPins: a stored pin with an item replaces that item, one without replaces them all', () => {
    const anchors = { 1: [0, 1, 2].map((item) => ({ page: 1, x: 0.1, y: 0.1 * item, found: false, item })), 2: [{ page: 2, x: 0.5, y: 0.5, found: true, item: 0 }] };
    const items = (stored: PinMark[], show = (_: number) => true) => computedPins(anchors, stored, show).map((a) => `${a.no}.${a.item}`);
    expect(items([])).toEqual(['1.0', '1.1', '1.2', '2.0']);
    expect(items([{ ...pin('aaaaaaaa'), no: 1, item: 1 }])).toEqual(['1.0', '1.2', '2.0']);
    expect(items([{ ...pin('aaaaaaaa'), no: 1 }])).toEqual(['2.0']);
    expect(items([], (no) => no === 2)).toEqual(['2.0']);
  });

  test('inkSvg scales and widens with pressure', () => {
    const ink: InkMark = { id: 'cccccccc', kind: 'ink', page: 1, color: '#1c7ed6', width: 0.01, points: [0, 0, 0, 1, 1, 1] };
    const svg = inkSvg(ink, 100, 200);
    expect(svg).toContain('x2="100"');
    expect(svg).toContain('y2="200"');
    // The segment's pressure is the mean of its ends (0.5): 0.01 × 100 × (0.4 + 0.5).
    expect(svg).toContain('stroke-width="0.9"');
    expect(svg).toContain('stroke="#1c7ed6"');
  });

  test('boxSvg scales to the page', () => {
    const svg = boxSvg({ id: 'dddddddd', kind: 'box', page: 1, x: 0.1, y: 0.2, w: 0.5, h: 0.25 }, 100, 200);
    expect(svg).toContain('x="10"');
    expect(svg).toContain('y="40"');
    expect(svg).toContain('width="50"');
    expect(svg).toContain('height="50"');
  });
});
