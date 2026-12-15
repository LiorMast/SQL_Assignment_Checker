import { expect, test } from '@playwright/test';
import type { PageText } from '../prepare/pdf';
import type { Submission } from '../types';
import { extractSchema, finish, withoutAi, type ExtractSpec } from './extract';

/** A query exercise: one answer per question, and the map of the student's names. */
const QUERIES: ExtractSpec = { parts: ['q1', 'q2'], answers: ['q1', 'q2'], names: true };
const SUB: Submission = { id: 's1', source: 'moodle', mainPdf: 'main.pdf', files: [] };
const page = (n: number, text: string): PageText => ({ page: n, text, source: 'text' }) as PageText;
const result = (answers: { key: string; sql: string; page: number }[]) => ({
  submitters: [],
  approval: { found: false },
  sections: answers.map((a) => ({ kind: a.key, pages: [a.page] })),
  answers,
});

test('a query answer on a page that also holds CREATE TABLE is complete: it runs as the AI copied it', () => {
  const pages = [page(1, 'create table tblX (a int);\n-- 1\nSELECT a FROM tblX WHERE a > 1')];
  const reviews: string[] = [];
  const out = finish(result([{ key: 'q1', sql: 'SELECT a FROM tblX WHERE a > 1', page: 1 }]), true, pages, SUB, '/nowhere', reviews, QUERIES);
  expect(out.answers.map((a) => a.sql)).toEqual(['SELECT a FROM tblX WHERE a > 1']);
  expect(out.verified.q1).toBe(true);
  expect(out.sqlSource.q1).toBe('ai');
  expect(reviews).toEqual([]);
});

test('an exercise without a ddl answer never takes the CREATE TABLE pages as one', () => {
  const pages = [page(1, 'create table tblX (a int);')];
  const reviews: string[] = [];
  const out = finish(result([]), true, pages, SUB, '/nowhere', reviews, QUERIES);
  expect(out.answers).toEqual([]);
  expect(withoutAi(pages, QUERIES).answers).toEqual([]);
});

test('an attached .sql file is not run in a query exercise, and a review reason says so', () => {
  const reviews: string[] = [];
  finish(result([]), true, [page(1, 'שאלה 1')], { ...SUB, files: ['files/answers.sql'] }, '/nowhere', reviews, QUERIES);
  expect(reviews).toEqual(['קובץ SQL מצורף (files/answers.sql) לא הורץ: התשובות נלקחות מהמסמך – יש לבדוק ידנית אם הוא שונה ממנו']);
});

test('the extract schema of a query exercise takes its answer keys and the name map, and needs no constraint count', () => {
  const schema = extractSchema(QUERIES);
  const ok = { ...result([{ key: 'q2', sql: 'SELECT 1', page: 1 }]), names: [{ name: 'Vehicles', means: 'tblVehicle' }, { name: 'fleetNo', table: 'tblVehicle', means: 'fleeNo' }] };
  expect(schema.safeParse(ok).success).toBe(true);
  expect(schema.safeParse({ ...ok, sections: [{ kind: 'erd', pages: [1] }] }).success).toBe(false);
});

test('an answer to a key the exercise does not have is dropped, with a review reason', () => {
  const reviews: string[] = [];
  const out = finish(result([{ key: 'q1', sql: 'SELECT 1', page: 1 }, { key: 'q7', sql: 'SELECT 7', page: 1 }]), true, [page(1, 'SELECT 1\nSELECT 7')], SUB, '/nowhere', reviews, QUERIES);
  expect(out.answers.map((a) => a.key)).toEqual(['q1']);
  expect(reviews).toEqual(['ה-AI החזיר תשובות למפתחות שאינם בתרגיל (q7) – לא נלקחו בחשבון']);
});

test('the Ex1 schema still needs the constraint count and has no name map', () => {
  const schema = extractSchema({ parts: ['erd', 'ddl'], answers: ['ddl'], constraints: true });
  const base = result([{ key: 'ddl', sql: 'create table x (a int)', page: 1 }]);
  expect(schema.safeParse(base).success).toBe(false);
  expect(schema.safeParse({ ...base, constraintsListed: 3 }).success).toBe(true);
});
