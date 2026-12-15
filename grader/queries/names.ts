// A student's query may spell the schema's names otherwise (their own Ex1 tables, a typo the reference schema fixed or
// kept). SQL Server's errors say exactly which names it rejected; only those are renamed, to the reference schema's
// name the AI's map gives, else to the closest one. Pure: run.ts loops error → rename → run.
import type { NameMapEntry } from '../ai/extract';
import { tableKey } from '../text';

/** The reference schema's tables and their columns (from the sandbox's catalog). */
export interface RefSchema {
  tables: { name: string; columns: string[] }[];
}

/** A name renamed before the query ran: a table, or (with `table`) a column of that reference table. */
export interface Rename {
  from: string;
  to: string;
  table?: string;
  /** Who gave the new name: the AI's name map, or the closest reference name. */
  by: 'ai' | 'match';
}

export interface Rejected {
  tables: string[];
  columns: string[];
}

/** Error 208 (Invalid object name) and 207 (Invalid column name) in SQL Server's message; a table's schema is dropped. */
export function rejectedNames(message: string): Rejected {
  const all = (re: RegExp) => [...new Set([...message.matchAll(re)].map((m) => m[1].split('.').at(-1)!.replace(/^\[|\]$/g, '')))];
  return { tables: all(/Invalid object name '([^']+)'/g), columns: all(/Invalid column name '([^']+)'/g) };
}

interface Token {
  kind: 'name' | 'dot' | 'comma' | 'open' | 'close' | 'other';
  /** The name without its [ ] or " " quotes. */
  value: string;
  start: number;
  end: number;
  /** Where the name itself starts and ends (inside its quotes). */
  inner: [number, number];
}

/** The SQL's tokens, without strings and comments. */
function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const push = (kind: Token['kind'], start: number, end: number, inner: [number, number] = [start, end]) =>
    tokens.push({ kind, value: sql.slice(inner[0], inner[1]), start, end, inner });
  while (i < sql.length) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (/\s/.test(c)) i++;
    else if (two === '--') i = sql.includes('\n', i) ? sql.indexOf('\n', i) : sql.length;
    else if (two === '/*') i = sql.includes('*/', i + 2) ? sql.indexOf('*/', i + 2) + 2 : sql.length;
    else if (c === "'" || ((c === 'N' || c === 'n') && sql[i + 1] === "'")) {
      let j = sql.indexOf("'", i) + 1;
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1;
      i = j + 1;
    } else if (c === '[' || c === '"') {
      const close = sql.indexOf(c === '[' ? ']' : '"', i + 1);
      const end = close === -1 ? sql.length : close;
      push('name', i, Math.min(end + 1, sql.length), [i + 1, end]);
      i = end + 1;
    } else if (/[\p{L}_@#]/u.test(c)) {
      let j = i + 1;
      while (j < sql.length && /[\p{L}\p{N}_@#$]/u.test(sql[j])) j++;
      push('name', i, j);
      i = j;
    } else {
      push(c === '.' ? 'dot' : c === ',' ? 'comma' : c === '(' ? 'open' : c === ')' ? 'close' : 'other', i, i + 1);
      i++;
    }
  }
  return tokens;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const KEYWORDS = new Set(
  ['ON', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER', 'GROUP', 'ORDER', 'HAVING', 'UNION', 'EXCEPT', 'INTERSECT', 'AS', 'SELECT', 'FROM', 'WITH', 'USING', 'APPLY'],
);
const isKeyword = (t: Token | undefined) => !!t && t.kind === 'name' && KEYWORDS.has(t.value.toUpperCase());

/** Alias (or table name) → the table it names, from every FROM / JOIN of the query, comma lists included. */
function tableAliases(tokens: Token[]): Map<string, string> {
  const aliases = new Map<string, string>();
  const readTable = (at: number): number => {
    let i = at;
    if (tokens[i]?.kind !== 'name' || isKeyword(tokens[i])) return i; // a derived table or a subquery
    let table = tokens[i].value;
    while (tokens[i + 1]?.kind === 'dot' && tokens[i + 2]?.kind === 'name') {
      i += 2;
      table = tokens[i].value;
    }
    aliases.set(table.toLowerCase(), table);
    i++;
    if (tokens[i]?.kind === 'name' && same(tokens[i].value, 'AS')) i++;
    if (tokens[i]?.kind === 'name' && !isKeyword(tokens[i])) aliases.set(tokens[i++].value.toLowerCase(), table);
    return i;
  };
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].kind !== 'name' || !(same(tokens[i].value, 'FROM') || same(tokens[i].value, 'JOIN'))) continue;
    let next = readTable(i + 1);
    while (same(tokens[i].value, 'FROM') && tokens[next]?.kind === 'comma') next = readTable(next + 1);
  }
  return aliases;
}

function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/** How far a name may be from a reference name: none for short names, one edit up to 7 letters, else two. */
const allowed = (key: string) => (key.length <= 4 ? 0 : key.length <= 7 ? 1 : 2);
const columnKey = (name: string) => name.toLowerCase().replace(/[_\s]/g, '');

/** The one reference name closest to `name` (by `key`), within the allowed distance; none when two are as close. */
function closest(name: string, candidates: string[], key: (s: string) => string): string | undefined {
  const k = key(name);
  const scored = [...new Set(candidates)].map((c) => ({ c, d: levenshtein(k, key(c)) })).filter((x) => x.d <= allowed(k));
  const best = Math.min(...scored.map((x) => x.d));
  const at = [...new Set(scored.filter((x) => x.d === best).map((x) => x.c.toLowerCase()))];
  return at.length === 1 ? scored.find((x) => x.d === best)!.c : undefined;
}

/**
 * One pass over the names SQL Server rejected: each is renamed to the reference name the AI's map gives (an entry
 * naming a table or column the reference schema has), else to the closest reference name, else left and listed in
 * `unresolved`. A table is renamed wherever it is a name. A column is renamed where SQL Server can't find it: qualified
 * by a table (or its alias) that lacks it, or unqualified while no table of the query has it; never inside strings or
 * comments, nor as a column alias after AS.
 */
export function renameRejected(sql: string, rejected: Rejected, schema: RefSchema, aiMap: NameMapEntry[]): { sql: string; renames: Rename[]; unresolved: string[] } {
  const tokens = tokenize(sql);
  const aliases = tableAliases(tokens);
  const refTable = (name: string) => schema.tables.find((t) => same(t.name, name));
  const queryTables = [...new Set(aliases.values())].map(refTable).filter((t) => !!t);
  const edits: { at: Token; to: string }[] = [];
  const renames: Rename[] = [];
  const unresolved: string[] = [];

  for (const name of rejected.tables) {
    const ai = aiMap.find((e) => !e.table && same(e.name, name) && refTable(e.means));
    const to = ai ? refTable(ai.means)!.name : closest(name, schema.tables.map((t) => t.name), tableKey);
    if (!to) {
      unresolved.push(name);
      continue;
    }
    renames.push({ from: name, to, by: ai ? 'ai' : 'match' });
    for (const t of tokens) if (t.kind === 'name' && same(t.value, name)) edits.push({ at: t, to });
  }

  for (const name of rejected.columns) {
    const found = new Map<string, Rename>();
    let missed = false;
    tokens.forEach((t, i) => {
      if (t.kind !== 'name' || !same(t.value, name) || same(tokens[i - 1]?.value ?? '', 'AS') || tokens[i + 1]?.kind === 'dot') return;
      const qualifier = tokens[i - 1]?.kind === 'dot' && tokens[i - 2]?.kind === 'name' ? tokens[i - 2].value : undefined;
      const tables = qualifier ? [refTable(aliases.get(qualifier.toLowerCase()) ?? qualifier)].filter((x) => !!x) : queryTables;
      if (!tables.length || tables.some((tb) => tb.columns.some((c) => same(c, name)))) return; // not this occurrence
      const ai = aiMap.find((e) => same(e.name, name) && tables.some((tb) => (!e.table || same(e.table, tb.name)) && tb.columns.some((c) => same(c, e.means))));
      const pick = ai
        ? { to: ai.means, by: 'ai' as const }
        : (() => {
            const to = closest(name, tables.flatMap((tb) => tb.columns), columnKey);
            return to ? { to, by: 'match' as const } : undefined;
          })();
      if (!pick) {
        missed = true;
        return;
      }
      const owner = tables.find((tb) => tb.columns.some((c) => same(c, pick.to)))!;
      const to = owner.columns.find((c) => same(c, pick.to))!;
      found.set(`${owner.name}.${to}`, { from: name, to, table: owner.name, by: pick.by });
      edits.push({ at: t, to });
    });
    renames.push(...found.values());
    if (missed || !found.size) unresolved.push(name);
  }

  let out = sql;
  for (const { at, to } of edits.sort((a, b) => b.at.start - a.at.start)) out = out.slice(0, at.inner[0]) + to + out.slice(at.inner[1]);
  return { sql: out, renames, unresolved };
}
