// Checks the AI's copy of the SQL against the PDF's text, statement by statement.

import { normalizeSql } from '../text';

/** A line that is only a page number: "3", "- 3 -", "Page 3 of 8", "עמוד 3 מתוך 8". */
export const PAGE_NUMBER = /^\s*(?:-\s*)?(?:(?:page|עמוד)\s*)?\d{1,3}(?:\s*(?:of|מתוך|\/)\s*\d{1,3})?(?:\s*-)?\s*$/i;

const WORD = '\\p{L}\\p{N}_@#$';
/** Whitespace next to punctuation: pdftotext adds and drops it ("CHECK (" / "CHECK(", "'a' ," / "'a',"). */
const LOOSE_SPACE = new RegExp(`\\s+(?=[^${WORD}\\s])|(?<=[^${WORD}\\s])\\s+`, 'gu');
const HEBREW = 'א-ת';
/** Quotes, an N prefix and [ ] at a Hebrew run's edges: where they sit next to it depends on its direction. */
const EDGE = `(?:['"]N(?![${WORD}])|N?['"]|[\\[\\]])*`;
/** A run of Hebrew: letters, and the spaces, quotes, commas and _ - . between them that pdftotext reverses with them. */
const HEBREW_RUN = new RegExp(`${EDGE}[${HEBREW}](?:[${HEBREW}\\s'",_.\\-׳״]*[${HEBREW}])?${EDGE}`, 'gu');

/** A Hebrew run as its characters in sorted order, between markers that are punctuation to LOOSE_SPACE. */
const sorted = (run: string) => `\u0001${[...run.replace(/\s+/g, '')].sort().join('')}\u0002`;

/**
 * SQL text as the check compares it. pdftotext reverses Hebrew inside SQL and puts page numbers anywhere, so:
 * page-number lines and comments are dropped, whitespace is collapsed and dropped next to punctuation, and each Hebrew
 * run (with the quotes, N prefix and brackets at its edges) becomes its sorted characters: their order may differ, a
 * letter may not. Keywords, names, numbers, and commas and parentheses outside Hebrew must still match exactly.
 */
export function comparable(text: string): string {
  const lines = text
    .split('\n')
    .filter((l) => !PAGE_NUMBER.test(l))
    .join('\n');
  const code = lines.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
  return normalizeSql(code).replace(LOOSE_SPACE, '').replace(HEBREW_RUN, sorted).replace(LOOSE_SPACE, '');
}

/** The indexes of the statements (as splitStatements gives them) that the page text does not hold. */
export function unverifiedStatements(statements: string[], pageText: string): number[] {
  const page = comparable(pageText);
  return statements.flatMap((s, i) => (page.includes(comparable(s)) ? [] : [i]));
}
