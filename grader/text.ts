// Text helpers: cleaning student SQL/text, Israeli ID numbers, and fuzzy name matching.

/** Normalises pasted text: strips bidi control marks, unifies quotes and NBSP, trims trailing spaces per line. */
export function cleanText(s: string): string {
  return s
    .replace(/[‎‏‪-‮⁦-⁩]/g, '')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/ /g, ' ')
    .replace(/[ \t]+$/gm, '');
}

/** Cleaned text with every whitespace run collapsed to one space (a zero-width space counts: some documents have one
 *  in place of a space); used for verbatim SQL checks. */
export function normalizeSql(s: string): string {
  return cleanText(s).replace(/[\s​]+/g, ' ').trim();
}

/** Validates an Israeli ID number (Luhn-style check digit) after padding to 9 digits. */
export function israeliIdValid(id: string): boolean {
  if (!/^\d{1,9}$/.test(id)) return false;
  const digits = id.padStart(9, '0');
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let product = Number(digits[i]) * (i % 2 === 0 ? 1 : 2);
    if (product > 9) product -= 9;
    sum += product;
  }
  return sum % 10 === 0;
}

/** Unique valid 8-9 digit numbers found in the text, in order of first appearance. */
export function findIsraeliIds(text: string): string[] {
  const candidates = text.match(/(?<!\d)\d{8,9}(?!\d)/g) ?? [];
  return [...new Set(candidates)].filter(israeliIdValid);
}

/** Canonical form of a Hebrew name: no niqqud or punctuation, final letters folded, lowercase, single spaces. */
export function normalizeName(s: string): string {
  return s
    .replace(/[֑-ׇ]/g, '')
    .replace(/['"׳״-]/g, '')
    .replace(/[ךםןףץ]/g, (c) => 'כמנפצ'['ךםןףץ'.indexOf(c)])
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** A table name as compared with another spelling of it: Hebrew via normalizeName, lowercase, no tbl / t_ prefix, no
 *  '_' or spaces, no trailing s (Ex1's model aliases, a query's table names). */
export function tableKey(name: string): string {
  return normalizeName(name).replace(/^(tbl|t_)/, '').replace(/[_\s]/g, '').replace(/s$/, '');
}

/** A name as a set of tokens (order-free), for exact matching: "לוי דנה" and "דנה לוי" have the same key. */
export const nameKey = (name: string): string => [...new Set(normalizeName(name).split(' ').filter(Boolean))].sort().join(' ');

/** Sorts names in Hebrew order. */
export const hebrew = new Intl.Collator('he');

function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * True when the names match after normalisation: equal token sets, or (with at least two tokens each)
 * every token of the shorter name is within one edit of some token of the longer name.
 */
export function sameName(a: string, b: string): boolean {
  const ta = normalizeName(a).split(' ').filter(Boolean);
  const tb = normalizeName(b).split(' ').filter(Boolean);
  const sa = new Set(ta);
  const sb = new Set(tb);
  if (sa.size === sb.size && [...sa].every((t) => sb.has(t))) return true;
  if (ta.length < 2 || tb.length < 2) return false;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return short.every((t) => long.some((u) => levenshtein(t, u) <= 1));
}
