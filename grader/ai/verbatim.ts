// Checks the AI's copy of the SQL against the PDF's text, statement by statement and in order.
//
// pdftotext reverses Hebrew inside SQL and puts page numbers anywhere, so the comparison tolerates exactly this:
// - number-only lines in the page text (page numbers: "7", "- 3 -", "עמוד 2 מתוך 3", "Page 3 of 9"); the copy keeps them;
// - a Hebrew run compares as its sorted characters: in any order, letter for letter;
// - a quote, an N prefix (next to a quote), [ ] or a parenthesis at a Hebrew run's edge may sit on either side of it.
// Four more relaxations are deliberate (ratified): comments are ignored, whitespace next to punctuation is ignored,
// [ ] count as edge quotes, and so do parentheses (bidi moves them with the run: N'גז')) comes out as N'))'זג).
// Accepted risks: an unterminated /* in the PDF that the AI's copy closes is not caught (the commented-out statements
// run and verify); spacing inside a literal next to a quote or punctuation ('a ' = 'a') is not compared; and a
// parenthesis the AI moved to the other side of a Hebrew run it touches is not caught (how many there are, and which
// way each one faces, still counts). Everything else must match: keywords, names, numbers, and commas and parentheses
// away from Hebrew.

import { normalizeSql } from '../text';

/** A line that is only a page number: "3", "- 3 -", "Page 3 of 8", "עמוד 3 מתוך 8". */
export const PAGE_NUMBER = /^\s*(?:-\s*)?(?:(?:page|עמוד)\s*)?\d{1,3}(?:\s*(?:of|מתוך|\/)\s*\d{1,3})?(?:\s*-)?\s*$/i;

const WORD = '\\p{L}\\p{N}_@#$';
/** Whitespace next to punctuation: pdftotext adds and drops it ("CHECK (" / "CHECK(", "'a' ," / "'a',"). */
const LOOSE_SPACE = new RegExp(`\\s+(?=[^${WORD}\\s])|(?<=[^${WORD}\\s])\\s+`, 'gu');
const HEBREW = 'א-ת';
/** Quotes, an N prefix, [ ] and ( ) at a Hebrew run's edges: where they sit next to it depends on its direction. */
const EDGE = `(?:['"]N(?![${WORD}])|N?['"]|[\\[\\]()])*`;
/** A run of Hebrew: letters, and the spaces, quotes, commas and _ - . between them that pdftotext reverses with them. */
const HEBREW_RUN = new RegExp(`${EDGE}[${HEBREW}](?:[${HEBREW}\\s'",_.\\-׳״]*[${HEBREW}])?${EDGE}`, 'gu');

/** A Hebrew run as its characters in sorted order, between markers that are punctuation to LOOSE_SPACE. */
const sorted = (run: string) => `\u0001${[...run.replace(/\s+/g, '')].sort().join('')}\u0002`;

/** SQL text as the check compares it: no comments, whitespace collapsed and dropped next to punctuation, each Hebrew
 *  run (with the quotes, N prefix, brackets and parentheses at its edges) as its sorted characters. */
export function comparable(text: string): string {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
  return normalizeSql(code).replace(LOOSE_SPACE, '').replace(HEBREW_RUN, sorted).replace(LOOSE_SPACE, '');
}

/**
 * The indexes of the statements (as splitStatements gives them) that the page text does not hold, in their order:
 * each statement is looked for after the previous one found, so a statement the AI moved is not verified.
 */
export function unverifiedStatements(statements: string[], pageText: string): number[] {
  const page = comparable(
    pageText
      .split('\n')
      .filter((l) => !PAGE_NUMBER.test(l))
      .join('\n'),
  );
  let from = 0;
  return statements.flatMap((s, i) => {
    const copy = comparable(s);
    const at = page.indexOf(copy, from);
    if (at < 0) return [i];
    from = at + copy.length;
    return [];
  });
}
