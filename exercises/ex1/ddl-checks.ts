import type { SqlSource } from '../../grader/ai/extract';
import type { FailureCause } from '../../grader/ai/review';
import type { Comment } from '../../grader/comments';
import type { Grader } from '../../grader/grader';
import type { Catalog, Column, Table } from '../../grader/sql/catalog';
import type { SandboxRun } from '../../grader/sql/sandbox';
import { bareName, isDml, statementLabel, targetTables } from '../../grader/sql/split';
import { normalizeName } from '../../grader/text';
import { C } from './comments';
import type { Entity, Model, Rule } from './reference/model';
import { TYPE_RULES } from './type-rules';

/** The student's DDL as it ran in the sandbox (ddl-run.json), with the AI review's classification of its failures. */
export interface DdlRun {
  statements: SandboxRun[];
  catalog: Catalog;
  sqlSource?: SqlSource;
  /** Statements of the AI's copy that were not found verbatim in the PDF text (indexes). */
  unverified?: number[];
  /** By statement index: why it failed, and what is wrong in it (Hebrew, shown to the student when it is their error). */
  classification?: Record<number, { cause: FailureCause; note: string }>;
  /** The AI review's table for each entity (entity → table name), for names no alias matches. */
  tableMap?: Record<string, string>;
}

export const DIALECT_NAMES: Record<string, string> = { mysql: 'MySQL', postgres: 'PostgreSQL', oracle: 'Oracle', sqlite: 'SQLite' };

/** SQL Server compares names case-insensitively. */
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const list = (items: string[]) => [...new Set(items)].join(', ');

/** A table name as compared with the model's aliases: Hebrew via normalizeName, lowercase, no tbl / t_ prefix, no '_' or spaces, no trailing s. */
export function tableKey(name: string): string {
  return normalizeName(name).replace(/^(tbl|t_)/, '').replace(/[_\s]/g, '').replace(/s$/, '');
}

const byAlias = (model: Model, name: string): Entity | undefined => {
  const key = tableKey(name);
  return model.entities.find((e) => e.aliases.some((a) => tableKey(a) === key));
};

/**
 * The table of each entity: the table whose name is one of the entity's aliases; then, for entities still without
 * one, the table the AI review named (aiMap: entity → table name). A table holds one entity at most.
 */
export function mapTables(catalog: Catalog, model: Model, aiMap: Record<string, string> = {}): Map<string, Table> {
  const map = new Map<string, Table>();
  for (const table of catalog.tables) {
    const entity = byAlias(model, table.name);
    if (entity && !map.has(entity.name)) map.set(entity.name, table);
  }
  const used = new Set(map.values());
  for (const entity of model.entities) {
    const name = aiMap[entity.name];
    const table = !map.has(entity.name) && name ? catalog.tables.find((t) => same(t.name, name) && !used.has(t)) : undefined;
    if (table) {
      map.set(entity.name, table);
      used.add(table);
    }
  }
  return map;
}

const label = (s: SandboxRun) => statementLabel(s.index, s.sql);

/** A failed statement that is the student's own text: not OCR'd, and found verbatim in the PDF text. */
const trusted = (run: DdlRun, s: SandboxRun) => run.sqlSource !== 'ocr' && !run.unverified?.includes(s.index);

/**
 * Flags the DDL comments for one run against the model. Neither the grader nor the copy from the PDF ever costs
 * points: a failed statement is deducted only when the AI review classified it as the student's error and its text is
 * the student's own (trusted), and a table that a failed statement was about is not checked further (a review reason
 * says so). Only DDL counts: a failed INSERT / UPDATE / DELETE / SELECT / EXEC (often one meant to fail, to show a
 * constraint working) stays in ddl-run.json, with no deduction and no review reason.
 */
export function checkDdl(run: DdlRun, model: Model, g: Grader): void {
  const ocr = run.sqlSource === 'ocr';
  if (ocr) {
    g.flag(C.OCR_SOURCE);
    g.review('ה-DDL חולץ מתמונה (OCR) – יש לבדוק ידנית את הרצתו ואת תוצאות הבדיקות');
  }
  if (!run.statements.length) {
    // OCR text that holds no statement is the OCR's failure, not a missing DDL. Without OCR it may still rest on the AI
    // alone (an SQL screenshot on a page with text), so the grader confirms it.
    if (!ocr) {
      g.flag(C.MISSING_DDL);
      g.review('לא נמצא DDL בהגשה – יש לוודא שאין DDL במסמך (למשל בצילום מסך)');
    }
    return;
  }
  checkStatements(run, g);
  checkTables(run, model, g);
}

function checkStatements(run: DdlRun, g: Grader): void {
  const failed = run.statements.filter((s) => !s.ok && !isDml(s.sql));
  const cause = (s: SandboxRun) => run.classification?.[s.index]?.cause;
  const withNote = (s: SandboxRun) => [label(s), run.classification?.[s.index]?.note].filter(Boolean).join(': ');

  const errors = failed.filter((s) => !s.timedOut && trusted(run, s) && cause(s) === 'student-error');
  if (errors.length) g.flag(C.DDL_ERRORS, errors.map(withNote).join('; '), { times: errors.length });
  const timedOut = failed.filter((s) => s.timedOut);
  if (timedOut.length) g.review(`פקודות שלא הסתיימו תוך 10 שניות ונעצרו (לא ירדו נקודות): ${list(timedOut.map(label))}`);
  const unexplained = failed.filter((s) => !s.timedOut && (!trusted(run, s) || !cause(s)));
  if (unexplained.length) g.review(`פקודות שנכשלו ב-SQL Server ולא ירדו עליהן נקודות – יש לבדוק ידנית: ${list(unexplained.map(label))}`);

  // A retried statement ran before a table it needs. The order is the student's only when it and every statement after
  // it (the table it needed is one of them) are their text, in their order: an AI copy may have moved a statement.
  const lastUnverified = Math.max(-1, ...(run.unverified ?? []));
  const retried = run.statements.filter((s) => s.retried);
  const ordered = retried.filter((s) => trusted(run, s) && s.index > lastUnverified);
  if (ordered.length) g.flag(C.DDL_TABLE_ORDER, list(ordered.map(label)));
  const unsureOrder = retried.filter((s) => !ordered.includes(s));
  if (unsureOrder.length) {
    g.review(`פקודות שרצו לפני טבלה שהן צריכות, בסדר שלא אומת מול טקסט ה-PDF (לא ירדו נקודות) – יש לבדוק ידנית את סדר הטבלאות: ${list(unsureOrder.map(label))}`);
  }
  // Only a run that succeeded counts as another dialect: on a failed run, `dialect` is just the last attempt's.
  const dialects = run.statements.filter((s) => s.ok && s.dialect).map((s) => DIALECT_NAMES[s.dialect!] ?? s.dialect!);
  if (dialects.length) g.flag(C.OTHER_DIALECT, list(dialects));
}

/**
 * The AI review's table map, its table names without schema or quotes ("dbo.tblX", "[tblX]"), without the entries
 * that name an entity the model doesn't have, or a table the DDL doesn't have (neither in the catalog nor named by a
 * failed statement); those are ignored with a review reason. `rejected`: the model's entities whose entry was ignored.
 */
function knownMap(run: DdlRun, model: Model, failedTables: string[], g: Grader): { map?: Record<string, string>; rejected: string[] } {
  if (!run.tableMap) return { rejected: [] };
  const names = [...run.catalog.tables.map((t) => t.name), ...failedTables];
  const isEntity = (entity: string) => model.entities.some((e) => e.name === entity);
  const entries = Object.entries(run.tableMap).map(([entity, table]) => [entity, bareName(table)] as const);
  const known = entries.filter(([entity, table]) => isEntity(entity) && names.some((name) => same(name, table)));
  const ignored = entries.filter((e) => !known.includes(e)).map(([entity]) => entity);
  if (ignored.length) g.review(`מיפוי טבלאות של ה-AI שאינו תואם למודל או ל-DDL ולא נלקח בחשבון: ${ignored.map((e) => `${e} → ${run.tableMap![e]}`).join(', ')}`);
  return { map: Object.fromEntries(known), rejected: ignored.filter(isEntity) };
}

function checkTables(run: DdlRun, model: Model, g: Grader): void {
  const { catalog } = run;
  // A table that a failed statement is about was not created, or lacks what the statement added: its checks are skipped.
  const failedTables = run.statements.filter((s) => !s.ok).flatMap((s) => targetTables(s.sql));
  // A table that an unverified statement created or changed is as the AI copied it, maybe not as the student wrote it.
  const unverifiedTables = run.statements.filter((s) => s.ok && run.unverified?.includes(s.index)).flatMap((s) => targetTables(s.sql));
  const { map: tableMap, rejected } = knownMap(run, model, failedTables, g);
  const tables = mapTables(catalog, model, tableMap);
  /** The entity a table name means: by alias, else by the AI review's map. */
  const entityNamed = (name: string) =>
    byAlias(model, name) ?? model.entities.find((e) => tableMap?.[e.name] !== undefined && same(tableMap[e.name], name));
  /** A subtype kept as columns of its supertype's table lives in that table. */
  const mergedInto = (e: Entity) => {
    const host = e.optionalIfMergedInto ? tables.get(e.optionalIfMergedInto) : undefined;
    return host?.columns.some((c) => e.mergedColumns?.test(c.name)) ? host : undefined;
  };
  const tableOf = new Map(model.entities.map((e) => [e.name, tables.get(e.name) ?? mergedInto(e)]));

  /** The review reason for tables whose checks are skipped, with what the checks find on them as a hint (never deducted). */
  const skipped = (reason: string, names: string[]) => {
    const { findings } = catalogFindings(catalog, model, tableOf, (t) => names.some((name) => same(name, t.name)));
    const hints = findings.map((f) => `(${f.comment.no}) ${f.comment.text}: ${f.items.join(', ')}`);
    return [`${reason}: ${list(names)}`, ...(hints.length ? ['ממצאים אוטומטיים לבדיקה (לא נוכו):', ...hints] : [])].join('\n');
  };
  if (failedTables.length) g.review(skipped('טבלאות שפקודה עליהן נכשלה – המפתחות, האילוצים והטיפוסים שלהן לא נבדקו אוטומטית', failedTables));
  if (unverifiedTables.length) {
    g.review(skipped('טבלאות שפקודה עליהן לא נמצאה מילה במילה בטקסט ה-PDF – המפתחות, האילוצים והטיפוסים שלהן לא נבדקו אוטומטית', unverifiedTables));
  }
  const incomplete = (t: Table) => [...failedTables, ...unverifiedTables].some((name) => same(name, t.name));

  // A supertype mapped as its subtypes' tables only (one of the ISA mappings the lecturer accepts).
  const subtypes = (e: Entity) => model.entities.filter((sub) => sub.optionalIfMergedInto === e.name);
  const splitIntoSubtypes = (e: Entity) => subtypes(e).length > 0 && subtypes(e).every((sub) => tables.has(sub.name));
  const allMissing = model.entities.filter(
    (e) => !tableOf.get(e.name) && !splitIntoSubtypes(e) && !failedTables.some((name) => entityNamed(name) === e),
  );
  // The AI named a table for these that this check could not match: maybe a name it wrote differently.
  const unmapped = allMissing.filter((e) => rejected.includes(e.name));
  if (unmapped.length) g.review(`לא נמצאו טבלאות עבור: ${list(unmapped.map((e) => e.title))}; הטבלה שה-AI מיפה עבורן לא זוהתה – יש לבדוק ידנית`);
  const missing = allMissing.filter((e) => !rejected.includes(e.name));
  // A failed CREATE TABLE whose name matches no entity may be one of the missing tables; so may any failed statement
  // that is not the student's own error (text garbled on its way out of the PDF hides the table and its name).
  const unknownFailed = failedTables.filter((name) => !entityNamed(name) && !catalog.tables.some((t) => same(t.name, name)));
  const notTheirs = run.statements.filter(
    (s) => !s.ok && !isDml(s.sql) && (!trusted(run, s) || run.classification?.[s.index]?.cause !== 'student-error'),
  );
  const unsure = [...unknownFailed, ...notTheirs.map(label)];
  // Without the AI's map, a table whose name matches no alias may be one of them too.
  const mapped = new Set(tables.values());
  const unmatched = tableMap ? [] : catalog.tables.filter((t) => !mapped.has(t)).map((t) => t.name);
  const missingTitles = list(missing.map((e) => e.title));
  if (missing.length && unsure.length) {
    g.review(`לא נמצאו טבלאות עבור: ${missingTitles}; ייתכן שהן בפקודות שנכשלו (${list(unsure)}) – יש לבדוק ידנית`);
  } else if (missing.length && unmatched.length) {
    g.review(`לא נמצאו טבלאות עבור: ${missingTitles}; ייתכן שהן בין הטבלאות ששמן לא זוהה (${list(unmatched)}) – יש לבדוק ידנית`);
  } else if (missing.length) {
    g.flag(C.MISSING_TABLE, missingTitles, { times: missing.length });
  }

  const { findings, reviews } = catalogFindings(catalog, model, tableOf, (t) => !incomplete(t));
  for (const f of findings) g.flag(f.comment, f.items.join(', '), { times: f.items.length });
  for (const reason of reviews) g.review(reason);
}

/** A comment of the catalog checks, with what it was found on (tables, relationships, rules or columns). */
interface Finding {
  comment: Comment;
  items: string[];
}

/**
 * The catalog checks on the tables `include` takes: NO_PK, MISSING_FK (the child table taken), MISSING_CHECK and
 * NO_IDENTITY (the entity's table taken), INEFFICIENT_TYPES; the findings that have items. `reviews`: the rules the
 * check can't decide, for the grader to judge.
 */
function catalogFindings(catalog: Catalog, model: Model, tableOf: Map<string, Table | undefined>, include: (t: Table) => boolean): { findings: Finding[]; reviews: string[] } {
  const tables = catalog.tables.filter(include);
  const taken = (entity: string) => {
    const t = tableOf.get(entity);
    return t && include(t) ? t : undefined;
  };

  const byName = (name: string) => catalog.tables.find((t) => same(t.name, name));
  // A foreign key to the parent, or to a table that has one (the trip → the assignment → the vehicle and the driver).
  const references = (child: Table, parent: Table) =>
    child.fks.some((fk) => same(fk.refTable, parent.name) || byName(fk.refTable)?.fks.some((via) => same(via.refTable, parent.name)));
  const missingFks = model.relationships.flatMap(({ child, parent }) => {
    const [c, p] = [taken(child), tableOf.get(parent)];
    return c && p && c !== p && !references(c, p) ? [`${c.name} → ${p.name}`] : [];
  });

  const unenforced: string[] = [];
  const noIdentity: string[] = [];
  const reviews: string[] = [];
  for (const rule of model.rules) {
    const t = taken(rule.entity);
    if (!t) continue;
    if (rule.kind === 'identity') {
      if (!t.columns.some((c) => c.identity)) noIdentity.push(t.name);
      continue;
    }
    const status = enforcement(rule, t);
    if (status === 'missing') unenforced.push(`${t.name} – ${rule.title}`);
    if (status === 'other-values') reviews.push(`ה-CHECK (${t.name} – ${rule.title}) שונה מהצפוי או שלא זוהו בו הערכים – יש לבדוק ידנית`);
    if (status === 'no-column') reviews.push(`לא נמצאה עמודה של "${rule.title}" בטבלה ${t.name}, ולא זוהה בה CHECK שאוכף אותו – יש לבדוק ידנית`);
  }

  const isKey = (t: Table, c: Column) =>
    c.identity || !!t.pk?.some((k) => same(k, c.name)) || t.fks.some((fk) => fk.columns.some((k) => same(k, c.name)));
  const hits = (t: Table, c: Column) =>
    TYPE_RULES.some((r) => r.type.test(c.type) && (!r.column || r.column.test(c.name)) && !r.unless?.test(c.name) && !(r.skipKeys && isKey(t, c)));
  const findings: Finding[] = [
    { comment: C.NO_PK, items: tables.filter((t) => !t.pk).map((t) => t.name) },
    { comment: C.MISSING_FK, items: missingFks },
    { comment: C.MISSING_CHECK, items: unenforced },
    { comment: C.NO_IDENTITY, items: noIdentity },
    { comment: C.INEFFICIENT_TYPES, items: tables.flatMap((t) => t.columns.filter((c) => hits(t, c)).map((c) => `${t.name}.${c.name} ${c.type}`)) },
  ];
  return { findings: findings.filter((f) => f.items.length), reviews };
}

const STRING = /N?'((?:[^']|'')*)'/g;
const strings = (definition: string) => [...definition.matchAll(STRING)].map((m) => m[1].replace(/''/g, "'"));
/** Numbers outside strings and [column names]. */
const numbers = (definition: string) =>
  (definition.replace(STRING, ' ').replace(/\[[^\]]*\]/g, ' ').match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
/** Values compared without case, spaces or punctuation: 'Tel-Aviv' = 'tel aviv', 'ת"א' = 'תא'. */
const valueKey = (value: string) => normalizeName(value).replace(/[^\p{L}\p{N}]/gu, '');
const valuesIn = (definitions: string[]) => new Set(definitions.flatMap((d) => [...strings(d), ...numbers(d).map(String)]).map(valueKey));

type ValueRule = Extract<Rule, { kind: 'enum' | 'range' }>;

/** The definitions hold the range's bounds (a bound may be written one past it: > 0 for ≥ 1), or two of the enum's values. */
function holds(rule: ValueRule, definitions: string[]): boolean {
  if (rule.kind === 'range') {
    const found = new Set(definitions.flatMap(numbers));
    const has = (...bounds: number[]) => bounds.some((n) => found.has(n));
    return has(rule.min, rule.min - 1) && has(rule.max, rule.max + 1);
  }
  const allowed = new Set(rule.values.map(valueKey));
  return [...valuesIn(definitions)].filter((v) => allowed.has(v)).length >= 2;
}

/**
 * Whether the table enforces the rule, by its CHECK definitions as SQL Server stores them ("([severity]>=(1) AND …)").
 * - enum: CHECKs on the column with at least two of the listed values, or a foreign key on the column (a lookup
 *   table).
 * - range: CHECKs on the column with both bounds.
 * - compare: one CHECK that mentions both columns.
 * Only a rule this check can read is 'missing': a column that matches with no CHECK (or FK) on it, or two compare
 * columns that match with no CHECK on both. CHECKs on the column that don't hold the values or bounds (other values,
 * LIKE '[A-D]', one bound) are 'other-values'. When a column doesn't match the pattern, one CHECK of the table that
 * holds an enum's values or a range's bounds counts, and otherwise it is 'no-column', as it is for a compare rule
 * whose columns don't match. Both are for the grader to judge.
 */
function enforcement(rule: Exclude<Rule, { kind: 'identity' }>, t: Table): 'enforced' | 'missing' | 'other-values' | 'no-column' {
  const columns = (re: RegExp) => t.columns.filter((c) => re.test(c.name)).map((c) => c.name);
  const mentions = (definition: string, cols: string[]) => cols.some((c) => definition.toLowerCase().includes(`[${c.toLowerCase()}]`));
  if (rule.kind === 'compare') {
    const [a, b] = rule.columns.map(columns);
    if (!a.length || !b.length) return 'no-column';
    return t.checks.some((d) => mentions(d, a) && mentions(d, b)) ? 'enforced' : 'missing';
  }
  const cols = columns(rule.column);
  if (!cols.length) return t.checks.some((d) => holds(rule, [d])) ? 'enforced' : 'no-column';
  const definitions = t.checks.filter((d) => mentions(d, cols));
  if (holds(rule, definitions)) return 'enforced';
  if (t.fks.some((fk) => fk.columns.some((c) => cols.some((col) => same(col, c))))) return 'enforced';
  return definitions.length ? 'other-values' : 'missing';
}
