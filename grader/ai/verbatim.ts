// Checks the AI's copy of the SQL against the PDF's text, statement by statement and in order.
//
// pdftotext reverses Hebrew inside SQL and puts page numbers anywhere, so the comparison tolerates exactly this:
// - number-only lines in the page text (page numbers: "7", "- 3 -", "עמוד 2 מתוך 3", "Page 3 of 9"); the copy keeps them;
// - a Hebrew run compares as its sorted characters: in any order, letter for letter;
// - a quote, an N prefix (next to a quote), [ ] or a parenthesis at a Hebrew run's edge (on the same line) may sit on
//   either side of it;
// - a line's last , ; or ) may sit at its start, right before a letter: where pdftotext puts it when the code is in a
//   right-to-left paragraph; so may its last + or -, an empty pair "()" (as ")(") and an opening parenthesis before
//   AND or OR, and a line's first + or - may sit at its end;
// - a line that is only a comparison may be mirrored ("<" as ">"), one that is only , ; ) in any order, and a line
//   ");" as ";(";
// - a line that ends with AND EXISTS or AND NOT EXISTS may start with the ) that is its last ( mirrored, unless the next
//   line opens the parenthesis; and a ; before a line's comparison may be its last ;. SQL has neither otherwise;
// - a zero-width space counts as a space.
// Four more relaxations are deliberate (ratified): comments are ignored, whitespace next to punctuation is ignored,
// [ ] count as edge quotes, and so do parentheses (bidi moves them with the run: N'גז')) comes out as N'))'זג).
// Accepted risks: an unterminated /* in the PDF that the AI's copy closes is not caught (the commented-out statements
// run and verify); spacing inside a literal next to a quote or punctuation ('a ' = 'a') is not compared; and a
// parenthesis the AI moved to the other side of a Hebrew run it touches is not caught (how many there are, and which
// way each one faces, still counts); nor is the direction of a comparison alone on its line that the AI turned around,
// or a + or - it moved to the other edge of its line. Everything else must match: keywords, names, numbers, and commas
// and parentheses away from Hebrew.

import { withoutComments } from '../sql/split';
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

/** A line's last punctuation where pdftotext puts it when the code sits in a right-to-left paragraph: at the line's
 *  start (",SELECT a, b" for "SELECT a, b,", ";WHERE …" for "WHERE …;", ")OR (…" for "OR (…)"). Only right before a
 *  letter, so a line such as "); ש" or ", b" stays as it is. */
const MOVED_PUNCTUATION = /^\s*([,;)]+)([A-Za-z].*)$/;
/** The same for a + or -, which may stand apart by a space ("- DATEDIFF(…)" for "DATEDIFF(…) -"), and for the
 *  parentheses that SQL never puts at a line's start: an empty pair turned around (")(D.birth) > GETDATE" for
 *  "D.birth) > GETDATE()") and an opening one before AND or OR ("( AND NOT EXISTS" for "AND NOT EXISTS ("). A line's
 *  first + or - may also sit at its end ("CASE -" for "- CASE"): moving the run to the line's end, in reverse order,
 *  gives every form of the line the same text. Other operators and parentheses that start a line stay: a long line
 *  that the page wraps often goes on with one (">= ManufactureDate)", "(DateofBirth) <= …"). */
const MOVED_OPERATOR = /^\s*([-+]+|\)\(|\((?=\s*(?:and|or)\b))\s*([A-Za-z].*)$/i;
/** A line that is only a comparison: a right-to-left paragraph shows it mirrored ("END\n>\nCASE" for "END\n<\nCASE"),
 *  so its direction is not compared. A line that is only closing punctuation is compared in any order (";)" for
 *  ");"). */
const LONE_COMPARISON = /^\s*[<>=]+\s*$/;
const LONE_CLOSING = /^\s*[,;)]+\s*$/;
/** A line ");" turned around and mirrored. */
const MIRRORED_CLOSING = /^\s*;\s*\(\s*$/;

/** The opening parenthesis after EXISTS, moved to the line's start and mirrored (") AND EXISTS" for "AND EXISTS ("). SQL
 *  does start lines with ") AND", but EXISTS needs its parenthesis: it is missing here unless the next line opens it. */
const MIRRORED_EXISTS = /^([^\S\n]*)\)\s*((?:and|or)[^\S\n]+(?:not[^\S\n]+)?exists)[^\S\n]*$(?!\s*\()/gim;
/** A line's last ; that landed before its comparison ("OR a ; > b" for "OR a > b;"): no statement starts with one. */
const EARLY_SEMICOLON = /;([^\S\n]*[<>=][^;\n]*)$/gm;

const inOrder = (s: string) => [...s.replace(/\s+/g, '')].sort().join('');

/** One line of SQL, before Hebrew runs and spacing are compared: the punctuation pdftotext moves to the line's other
 *  edge put back. */
function unmoved(line: string): string {
  if (LONE_COMPARISON.test(line)) return inOrder(line.replace(/>/g, '<'));
  if (LONE_CLOSING.test(line)) return inOrder(line);
  if (MIRRORED_CLOSING.test(line)) return inOrder(');');
  return line
    .replace(MOVED_PUNCTUATION, '$2 $1')
    .replace(MOVED_OPERATOR, (_, run: string, rest: string) => `${rest} ${[...run].reverse().join('')}`);
}

/** SQL text as the check compares it: no comments, a line's punctuation moved back from its start (unmoved),
 *  whitespace collapsed and dropped next to punctuation, each Hebrew run (with the quotes, N prefix, brackets and
 *  parentheses at its edges on the same line) as its sorted characters. */
export function comparable(text: string): string {
  return withoutComments(text)
    .replace(MIRRORED_EXISTS, '$1$2 (')
    .replace(EARLY_SEMICOLON, '$1;')
    .split('\n')
    .map((line) => normalizeSql(unmoved(line)).replace(LOOSE_SPACE, ''))
    .join('\n')
    .replace(HEBREW_RUN, sorted)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(LOOSE_SPACE, '');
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
