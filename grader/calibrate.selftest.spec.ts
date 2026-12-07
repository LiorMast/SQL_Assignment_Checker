import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { exercises } from '../exercises/registry';
import type { GradeEdits } from './apply-edits';
import { calibration } from './calibrate';
import { defineComments, type Comment } from './comments';
import type { Flag, StudentResult, Suggestion } from './types';

const C = defineComments({
  AUTO_KEPT: { text: 'הערה אוטומטית שנשארה', points: 1 },
  AUTO_REMOVED: { text: 'הערה אוטומטית שהוסרה', points: 2 },
  AI_HALF: { text: 'הצעה שחציה נדחתה', points: 3, by: 'ai' },
  AI_MOSTLY: { text: 'הצעה שרובה נדחתה', points: 4, by: 'ai' },
  BY_HAND: { text: 'הערה ידנית', points: 1, by: 'hand' },
});
const flag = (c: Comment): Flag => ({ key: c.key, no: c.no, text: c.text, points: c.points });
const suggestion = (c: Comment): Suggestion => ({ ...flag(c), evidence: 'ציטוט מהמסמך', reason: 'סיבה' });
const result = (group: string, flags: Comment[], suggestions: Comment[]): StudentResult => ({
  id: group,
  group,
  graded: true,
  flags: flags.map(flag),
  suggestions: suggestions.map(suggestion),
  review: [],
});

test('calibration counts the decisions per comment, the most rejected suggestions first', () => {
  const results = [
    result('900001', [C.AUTO_KEPT, C.AUTO_REMOVED], [C.AI_HALF, C.AI_MOSTLY]),
    result('900002', [C.AUTO_REMOVED], [C.AI_HALF, C.AI_MOSTLY]),
    result('900003', [C.AUTO_KEPT], [C.AI_MOSTLY]),
    result('900004', [C.AUTO_REMOVED], [C.AI_HALF, C.AI_MOSTLY]),
  ];
  const edits: GradeEdits = {
    version: 1,
    comments: { 201: { text: 'הערה שנוספה ביד', points: 2 } },
    groups: {
      '900001': { suggestions: { [C.AI_HALF.no]: 'accepted', [C.AI_MOSTLY.no]: 'rejected' }, flags: { [C.AUTO_REMOVED.no]: null } },
      '900002': { suggestions: { [C.AI_HALF.no]: 'rejected', [C.AI_MOSTLY.no]: 'rejected' }, flags: { [C.BY_HAND.no]: { points: 1 }, 201: { points: 2 } } },
      // An accepted suggestion edited by hand is not "added".
      '900003': { suggestions: { [C.AI_MOSTLY.no]: 'accepted' }, flags: { [C.AI_MOSTLY.no]: { points: 2 } } },
      // 900004: nothing decided yet.
    },
  };
  const rows = calibration(results, edits, C);
  expect(rows.map((r) => r.key)).toEqual(['AI_MOSTLY', 'AI_HALF', 'AUTO_REMOVED', 'AUTO_KEPT', 'BY_HAND', 'MANUAL_201']);
  const by = Object.fromEntries(rows.map(({ key, no, ...counts }) => [key, counts]));
  const none = { suggested: 0, accepted: 0, rejected: 0, pending: 0, automatic: 0, removed: 0, added: 0 };
  expect(by.AI_MOSTLY).toEqual({ ...none, suggested: 4, accepted: 1, rejected: 2, pending: 1 });
  expect(by.AI_HALF).toEqual({ ...none, suggested: 3, accepted: 1, rejected: 1, pending: 1 });
  expect(by.AUTO_REMOVED).toEqual({ ...none, automatic: 3, removed: 1 });
  expect(by.AUTO_KEPT).toEqual({ ...none, automatic: 2 });
  expect(by.BY_HAND).toEqual({ ...none, added: 1 });
  expect(by.MANUAL_201).toEqual({ ...none, added: 1 });
  // Without any hand edits, every suggestion is pending.
  expect(calibration(results, undefined, C).find((r) => r.key === 'AI_MOSTLY')).toMatchObject({ suggested: 4, pending: 4, accepted: 0, rejected: 0 });
});

test('npm run calibrate prints the table from results.json and grade-edits.json, and needs a grading run first', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'calibrate-'));
  const run = () =>
    spawnSync(process.execPath, [require.resolve('tsx/cli'), path.join(__dirname, 'calibrate.ts'), 'ex1'], {
      env: { ...process.env, GRADER_DATA_ROOT: root },
      encoding: 'utf8',
    });
  try {
    const none = run();
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('run "npm run grade -- ex1" first');

    const ex1 = exercises.ex1.comments;
    const [often, seldom] = Object.values(ex1).filter((c) => c.by === 'ai');
    const results = [result('900001', [], [often, seldom]), result('900002', [], [often, seldom])];
    fs.mkdirSync(path.join(root, 'results', 'ex1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'results', 'ex1', 'results.json'), JSON.stringify(results));
    const pending = run();
    expect(pending.status).toBe(0);
    expect(pending.stdout).toContain('No hand edits yet');
    expect(pending.stdout).toContain('AI suggestions: 4 (0 accepted, 0 rejected, 4 pending) in 2 result(s)');

    const edits: GradeEdits = {
      version: 1,
      groups: {
        '900001': { suggestions: { [often.no]: 'accepted', [seldom.no]: 'rejected' } },
        '900002': { suggestions: { [often.no]: 'accepted', [seldom.no]: 'rejected' } },
      },
    };
    fs.mkdirSync(path.join(root, 'manual-submissions', 'ex1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'manual-submissions', 'ex1', 'grade-edits.json'), JSON.stringify(edits));
    const out = run();
    expect(out.status).toBe(0);
    const lines = out.stdout.trim().split('\n');
    expect(lines[0]).toMatch(/^no\s+comment\s+suggested\s+accepted\s+rejected\s+pending\s+rejected %\s+automatic\s+removed\s+added$/);
    // The rejected comment comes first, although its number is higher.
    expect(lines[1].trim().split(/\s+/)).toEqual([String(seldom.no), seldom.key, '2', '0', '2', '0', '100%', '0', '0', '0']);
    expect(lines[2].trim().split(/\s+/)).toEqual([String(often.no), often.key, '2', '2', '0', '0', '0%', '0', '0', '0']);
    expect(out.stdout).toContain('AI suggestions: 4 (2 accepted, 2 rejected, 0 pending) in 2 result(s)');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
