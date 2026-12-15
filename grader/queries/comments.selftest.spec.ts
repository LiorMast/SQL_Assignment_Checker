import { expect, test } from '@playwright/test';
import { perQuestion, questionComment } from './comments';

const questions = [
  { key: 'q1a', section: 'q1', title: 'שאלה 1א' },
  { key: 'q1b', section: 'q1', title: 'שאלה 1ב' },
  { key: 'q1c', section: 'q1', title: 'שאלה 1ג' },
  { key: 'q2', section: 'q2', title: 'שאלה 2' },
];
const sections = { q1: { title: 'שאלה 1', points: 20 }, q2: { title: 'שאלה 2', points: 20 } };

test('each kind becomes a comment per question, question by question; a question with parts counts per part, up to its points', () => {
  const defs = perQuestion(questions, sections, {
    MISSING: { text: 'לא הוגשה תשובה', points: 'question', by: 'auto' },
    LOGIC: { text: 'שגיאה בלוגיקה', points: 10, by: 'ai' },
  });
  expect(defs).toEqual({
    Q1_MISSING: { text: 'שאלה 1 – לא הוגשה תשובה', points: 7, perUnit: true, max: 20, section: 'q1', by: 'auto' },
    Q1_LOGIC: { text: 'שאלה 1 – שגיאה בלוגיקה', points: 10, perUnit: true, max: 20, section: 'q1', by: 'ai' },
    Q2_MISSING: { text: 'שאלה 2 – לא הוגשה תשובה', points: 20, section: 'q2', by: 'auto' },
    Q2_LOGIC: { text: 'שאלה 2 – שגיאה בלוגיקה', points: 10, section: 'q2', by: 'ai' },
  });
  // Comments are numbered in this order.
  expect(Object.keys(defs)).toEqual(['Q1_MISSING', 'Q1_LOGIC', 'Q2_MISSING', 'Q2_LOGIC']);
});

test("a question's comment key is its section and kind", () => {
  expect(questionComment('q2', 'MISSING')).toBe('Q2_MISSING');
  expect(questionComment('q5', 'no-outer-join')).toBe('Q5_NO_OUTER_JOIN');
});
