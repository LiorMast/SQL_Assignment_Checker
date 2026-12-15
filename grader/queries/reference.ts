// The reference queries of a query exercise (exercises/<ex>/reference/queries.sql): the staff's solution, corrected,
// one block per answer key, plus the variants that are also correct (another valid reading of the brief).
//
//   -- @q1a
//   select …
//   -- @q1a alt: why this one is correct too
//   select …

export interface ReferenceVariant {
  sql: string;
  /** Why the variant is correct too (absent on the main query). */
  note?: string;
}

const MARKER = /^\s*--\s*@(\w+)(?:\s+alt:\s*(.*))?\s*$/;

/** Answer key → its main query, then its variants. Text before the first marker is a header. Throws on a block without
 *  SQL or a variant before its main query. */
export function parseReferenceQueries(text: string): Record<string, ReferenceVariant[]> {
  const out: Record<string, ReferenceVariant[]> = {};
  let current: { key: string; variant: ReferenceVariant; lines: string[] } | undefined;
  const close = () => {
    if (!current) return;
    const sql = current.lines.join('\n').trim();
    if (!sql) throw new Error(`reference query ${current.key} has no SQL`);
    (out[current.key] ??= []).push({ ...current.variant, sql });
  };
  for (const line of text.split('\n')) {
    const m = MARKER.exec(line);
    if (!m) {
      current?.lines.push(line);
      continue;
    }
    close();
    const [, key, note] = m;
    if (note !== undefined && !out[key]) throw new Error(`reference query ${key}: a variant comes before its main query`);
    current = { key, variant: note !== undefined ? { sql: '', note: note.trim() } : { sql: '' }, lines: [] };
  }
  close();
  return out;
}
