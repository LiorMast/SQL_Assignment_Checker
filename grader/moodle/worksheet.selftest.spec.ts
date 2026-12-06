import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { parseWorksheet } from './worksheet';
import { isLate } from './roster';

const read = (f: string) => fs.readFileSync(path.join(__dirname, '../../fixtures/worksheets', f), 'utf8');
const he = () => parseWorksheet(read('he.csv'), 'he');
const en = () => parseWorksheet(read('en.csv'), 'en');

test('parses identifier digits and name from he and en', () => {
  expect(he().map((s) => s.participantId)).toEqual(['900001', '900002', '900003']);
  expect(en().map((s) => s.participantId)).toEqual(['900001', '900002', '900003']);
  expect(he()[0].name).toBe('אביגיל דוגמה');
  expect(en()[0].name).toBe('Abigail Example');
  expect(en()[0].email).toBe('abigail@example.com');
  expect(he()[0].email).toBeUndefined();
  expect(he()[0].dept).toBe('he');
});

test('parses submission time to ISO', () => {
  expect(he()[0].submittedAt).toBe('2026-11-29T19:46:00+02:00');
  expect(en()[0].submittedAt).toBe('2026-11-29T23:58:00+02:00');
  expect(he()[2].submittedAt).toBeUndefined();
  expect(en()[2].submittedAt).toBeUndefined();
});

test('summer dates get +03:00', () => {
  const csv = 'Identifier,Full name,Status,Last modified (submission)\nParticipant 900009,X Y,Submitted for grading,"Monday, 15 June 2026, 9:05 AM"\n';
  expect(parseWorksheet(csv, 'd')[0].submittedAt).toBe('2026-06-15T09:05:00+03:00');
});

test('isLate only for a late submission', () => {
  for (const rows of [he(), en()]) {
    expect(rows.map(isLate)).toEqual([false, true, false]);
  }
});

test('quoted fields with commas and newlines survive', () => {
  const csv = '﻿Identifier,Full name,Status\r\nParticipant 900005,"Lee, ""Q"" Example",Submitted for grading\r\n"Participant 900006","Two\nLines",Submitted for grading\r\n';
  const rows = parseWorksheet(csv, 'd');
  expect(rows.map((r) => r.name)).toEqual(['Lee, "Q" Example', 'Two\nLines']);
  expect(rows[1].participantId).toBe('900006');
});

test('loadRoster reads every csv, missing folder is empty', () => {
  // DATA_ROOT is fixed at import time, so run loadRoster in a child process with GRADER_DATA_ROOT set.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roster-'));
  const run = () => {
    const code = `const {loadRoster}=require(${JSON.stringify(path.join(__dirname, 'roster.ts'))});const r=loadRoster('ex1');console.log(JSON.stringify({s:r.students,n:r.byParticipant.get('900002')?.name}))`;
    const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', code], { env: { ...process.env, GRADER_DATA_ROOT: tmp }, encoding: 'utf8' });
    return JSON.parse(out);
  };
  try {
    expect(run().s).toEqual([]);
    const dir = path.join(tmp, 'exercises', 'ex1', 'moodle');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(__dirname, '../../fixtures/worksheets/he.csv'), path.join(dir, 'דוגמה.csv'));
    const r = run();
    expect(r.s).toHaveLength(3);
    expect(r.s[0].dept).toBe('דוגמה');
    expect(r.n).toBe('בנימין לדוגמה');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
