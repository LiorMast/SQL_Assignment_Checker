import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../files';
import { firstLine } from '../grader';
import { pipelines } from '../../exercises/pipelines';
import { materialDir, workDir } from '../paths';
import { runPool } from '../pool';
import type { PageText } from '../prepare/pdf';
import { splitStatements, statementLabel } from '../sql/split';
import type { Submission } from '../types';
import { copyReferences, type References } from './references';
import { AI_CONCURRENCY, runAi } from './run';
import { PAGE_NUMBER, unverifiedStatements } from './verbatim';

/** What the extract asks of one exercise (exercises/pipelines.ts). */
export interface ExtractSpec {
  /** The parts of the document mapped to pages (sections[].kind), besides 'other'. */
  parts: readonly string[];
  /** The answer keys: 'ddl' (Ex1), or one per question. Only a 'ddl' answer has the CREATE TABLE fallbacks. */
  answers: readonly string[];
  /** Ex1: count the constraints the constraints section lists. */
  constraints?: boolean;
  /** Query exercises: map the student's table and column names to the reference schema's. */
  names?: boolean;
  /** Files the extract reads besides the submission (the reference schema, for the name map), by the name it reads them under. */
  references?: Record<string, string>;
}

/** A name in the student's SQL that the reference schema calls otherwise: a table (`means` is a table) or, with
 *  `table`, a column of that reference table. */
export interface NameMapEntry {
  name: string;
  table?: string;
  means: string;
}

export interface ExtractResult {
  submitters: { name: string; id?: string }[];
  approval: { found: boolean; page?: number; quote?: string };
  sections: { kind: string; pages: number[] }[];
  /** Ex1 only: how many constraints the constraints section lists. */
  constraintsListed?: number;
  answers: { key: string; sql: string; page: number }[];
  /** Query exercises only (ExtractSpec.names). */
  names?: NameMapEntry[];
}

const enumOf = (values: readonly string[]) => z.enum(values as [string, ...string[]]);

/**
 * The AI's answer for an exercise: its parts, and the constraint count or the name map it asks for. Answer keys are
 * checked in `finish` (a schema of Ex1's exact shape keeps its cached answers valid: the schema is part of the key).
 */
export function extractSchema(spec: ExtractSpec) {
  return z.object({
    submitters: z.array(z.object({ name: z.string(), id: z.string().optional() })),
    approval: z.object({ found: z.boolean(), page: z.number().int().optional(), quote: z.string().optional() }),
    sections: z.array(z.object({ kind: enumOf([...spec.parts, 'other']), pages: z.array(z.number().int()) })),
    ...(spec.constraints ? { constraintsListed: z.number().int() } : {}),
    answers: z.array(z.object({ key: z.string(), sql: z.string(), page: z.number().int() })),
    ...(spec.names ? { names: z.array(z.object({ name: z.string().min(1), table: z.string().optional(), means: z.string().min(1) })) } : {}),
  });
}

/** Where an answer's SQL comes from: the AI's copy, the page text, an attached .sql file, or OCR'd pages. */
export type SqlSource = 'ai' | 'pages' | 'file' | 'ocr';
/** As the grades tab shows them. */
export const SQL_SOURCE_NAMES: Record<SqlSource, string> = { ai: 'הועתק מהמסמך על ידי AI', pages: 'טקסט המסמך', file: 'קובץ SQL מצורף', ocr: 'זיהוי טקסט מתמונה (OCR)' };

/** .work/<ex>/<id>/extract.json */
export type Extract = ExtractResult & {
  /** false when the AI extract failed or was skipped: names, approval and constraintsListed are then unknown. */
  ai: boolean;
  /** Per answer key: the AI's SQL was found verbatim in the PDF text, every statement of it. */
  verified: Record<string, boolean>;
  sqlSource: Record<string, SqlSource>;
  /** Per answer key whose AI copy runs: the statements (indexes into splitStatements(sql).statements) that were not
   *  found verbatim in the PDF text. They run as the AI copied them, with a review reason naming them. */
  unverified?: Record<string, number[]>;
  /** The attached .sql used for the `ddl` answer when sqlSource.ddl is 'file' (relative to the work dir). */
  sqlFile?: string;
  reviews?: string[];
};

export const AI_UNAVAILABLE = 'בדיקת AI לא זמינה';
const CREATE_TABLE = /\bcreate\s+table\b/gi;
const countTables = (sql: string) => sql.match(CREATE_TABLE)?.length ?? 0;
const countStatements = (sql: string) => sql.match(/\b(?:create|alter)\s+table\b/gi)?.length ?? 0;

export const extractFile = (ex: string, id: string) => path.join(workDir(ex), id, 'extract.json');

export function loadExtract(ex: string, id: string): Extract | undefined {
  const file = extractFile(ex, id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

/** Text of a .sql file: UTF-16 (SSMS) or UTF-8, without a BOM. */
export function readSql(file: string): string {
  const buf = fs.readFileSync(file);
  const text = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8');
  return text.replace(/^\uFEFF/, '');
}

/** The page's text without a page-number line at its top or bottom: pdftotext puts the footer between the SQL of
 *  two pages, and the fallback to the page text would hold the numbers. */
function pageBody(text: string): string {
  const lines = text.split('\n');
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first >= 0 && PAGE_NUMBER.test(lines[first])) lines.splice(first, 1);
  let last = lines.length - 1;
  while (last >= 0 && lines[last].trim() === '') last--;
  if (last >= 0 && PAGE_NUMBER.test(lines[last])) lines.splice(last, 1);
  return lines.join('\n');
}

const tablePages = (pages: PageText[]) => pages.filter((p) => countTables(p.text) > 0).map((p) => p.page);
const joinPages = (pages: PageText[], numbers: number[]) => pages.filter((p) => numbers.includes(p.page)).map((p) => p.text).join('\n');

/** The pages an answer sits on: its section's pages (kind === key), else its own page, else the pages with CREATE TABLE. */
function answerPages(r: ExtractResult, key: string, page: number, pages: PageText[]): number[] {
  const listed = r.sections.filter((s) => s.kind === key).flatMap((s) => s.pages);
  const known = new Set(pages.map((p) => p.page));
  const on = [...new Set(listed.length ? listed : [page])].filter((p) => known.has(p)).sort((a, b) => a - b);
  return on.length ? on : tablePages(pages);
}

const hasDdl = (spec: ExtractSpec) => spec.answers.includes('ddl');

/** Without the AI: the pages that hold CREATE TABLE are the DDL, in an exercise that has one; else nothing is known. */
export function withoutAi(pages: PageText[], spec: ExtractSpec): ExtractResult {
  const ddl = hasDdl(spec) ? tablePages(pages) : [];
  return {
    submitters: [],
    approval: { found: false },
    sections: ddl.length ? [{ kind: 'ddl', pages: ddl }] : [],
    ...(spec.constraints ? { constraintsListed: 0 } : {}),
    answers: ddl.length ? [{ key: 'ddl', sql: joinPages(pages, ddl), page: ddl[0] }] : [],
  };
}

/**
 * Checks each AI answer against the PDF text and picks the SQL to run: the AI's copy when it holds every CREATE/ALTER
 * TABLE of its pages, else the text of its pages (+ a review reason); 'ocr' when those pages were OCR'd; an attached
 * .sql when its CREATE TABLE count equals the DDL's, or, when the document has no DDL, the attached .sql with the most
 * CREATE TABLE (+ a review reason). Each statement of the AI's copy is looked for in the PDF text (see comparable);
 * the ones not found still run, and are listed in `unverified` and named in a review reason.
 */
export function finish(r: ExtractResult, ai: boolean, pages: PageText[], sub: Submission, dir: string, reviews: string[], spec: ExtractSpec): Extract {
  const unknown = r.answers.filter((a) => !spec.answers.includes(a.key));
  if (unknown.length) reviews.push(`ה-AI החזיר תשובות למפתחות שאינם בתרגיל (${unknown.map((a) => a.key).join(', ')}) – לא נלקחו בחשבון`);
  let answers = r.answers.filter((a) => spec.answers.includes(a.key));
  // The AI missed DDL that the pages hold: use the pages rather than report it missing.
  const fallback = withoutAi(pages, spec).answers;
  if (ai && !answers.some((a) => a.key === 'ddl') && fallback.length) {
    answers = [...answers, ...fallback];
    reviews.push(`ה-AI לא החזיר DDL, אך בעמוד ${fallback[0].page} יש CREATE TABLE – נלקח טקסט העמודים`);
  }
  const all = pages.map((p) => p.text).join('\n');
  const out: Extract = { ...r, answers: [], ai, verified: {}, sqlSource: {} };
  const unverified: { key: string; indexes: number[]; labels: string[] }[] = [];
  for (const a of answers) {
    const on = answerPages(r, a.key, a.page, pages);
    const fromAi = ai && r.answers.includes(a);
    const { statements } = splitStatements(a.sql);
    // The DDL's copy may be cut short (a missed last page, a dropped statement): it must hold every CREATE/ALTER TABLE
    // of its pages. A query's page may hold the student's own DDL too: that is no part of the query.
    const [have, want] = a.key === 'ddl' ? [countStatements(a.sql), countStatements(joinPages(pages, on))] : [0, 0];
    const complete = statements.length > 0 && have >= want;
    let sql = a.sql;
    if (fromAi && !complete) {
      sql = joinPages(pages, on);
      const where = on.join(', ') || '(אין)';
      reviews.push(
        statements.length
          ? `ה-SQL שחולץ (${a.key}) חלקי: ${have} מתוך ${want} פקודות CREATE/ALTER TABLE שבעמודים ${where} – נלקח טקסט העמודים`
          : `ה-SQL שחולץ (${a.key}) ריק – נלקח טקסט העמודים ${where}`,
      );
    }
    const missing = fromAi && complete ? unverifiedStatements(statements, all) : [];
    if (missing.length) unverified.push({ key: a.key, indexes: missing, labels: missing.map((i) => statementLabel(i, statements[i])) });
    out.verified[a.key] = fromAi && complete && !missing.length;
    out.sqlSource[a.key] = pages.some((p) => on.includes(p.page) && p.source === 'ocr') ? 'ocr' : fromAi && complete ? 'ai' : 'pages';
    out.answers.push({ ...a, sql });
  }
  const sqlFiles = (sub.files ?? []).filter((f) => /\.sql$/i.test(f));
  if (sqlFiles.length && !hasDdl(spec)) reviews.push(`קובץ SQL מצורף (${sqlFiles.join(', ')}) לא הורץ: התשובות נלקחות מהמסמך – יש לבדוק ידנית אם הוא שונה ממנו`);
  else if (sqlFiles.length) {
    const ddl = out.answers.find((a) => a.key === 'ddl');
    const want = ddl ? countTables(ddl.sql) : 0;
    const counts = sqlFiles.map((file) => ({ file, tables: countTables(readSql(path.join(dir, file))) }));
    // The document has DDL: the file must hold as many CREATE TABLE. It has none: the file with the most.
    const match = want > 0 ? counts.find((c) => c.tables === want) : counts.filter((c) => c.tables > 0).sort((a, b) => b.tables - a.tables)[0];
    if (match) {
      out.sqlSource.ddl = 'file';
      out.sqlFile = match.file;
      if (want === 0) reviews.push(`במסמך לא נמצא DDL – הורץ הקובץ המצורף ${match.file}`);
    } else {
      reviews.push(
        want > 0
          ? `קובץ SQL מצורף (${sqlFiles.join(', ')}) לא נבחר: מספר ה-CREATE TABLE בו שונה מזה שבמסמך (${want})`
          : `קובץ SQL מצורף (${sqlFiles.join(', ')}) לא נבחר: אין בו CREATE TABLE`,
      );
    }
  }
  // The statements of an AI copy that runs (an attached file runs instead of it) and was not found verbatim. An OCR'd
  // answer gets no reason of its own here: the exercise's grading sends every one of them to manual review.
  for (const { key, indexes, labels } of unverified.filter((u) => out.sqlSource[u.key] !== 'file')) {
    (out.unverified ??= {})[key] = indexes;
    if (out.sqlSource[key] !== 'ocr') reviews.push(`פקודות ב-SQL שחולץ (${key}) שלא נמצאו מילה במילה בטקסט ה-PDF והורצו כפי שה-AI העתיק אותן – יש לבדוק ידנית: ${labels.join(', ')}`);
  }
  if (reviews.length) out.reviews = reviews;
  return out;
}

const extractPrompt = (sub: Submission, pages: PageText[], images: string[], refs: References | undefined) =>
  [
    'Extract this submission, following your instructions.',
    `main.pdf has ${pages.length} pages.`,
    images.length ? `Images from the PDF: ${images.map((f) => `images/${f}`).join(', ')}.` : 'The PDF has no extracted images.',
    sub.files?.length ? `The student's original files: ${sub.files.join(', ')}.` : '',
    refs?.files.length ? `The reference folder: ${refs.dir} (${refs.files.map((f) => path.basename(f)).join(', ')}).` : '',
  ]
    .filter(Boolean)
    .join('\n');

interface ExtractRun {
  spec: ExtractSpec;
  promptFile: string;
  /** The exercise's reference files for the extract, copied once for every submission. */
  refs?: References;
  opts: { refresh?: boolean; skipAi?: boolean };
}

/** One submission's extract: the AI's (or, without it, the pages with CREATE TABLE), checked against the PDF text. */
async function extractOne(ex: string, sub: Submission, { spec, promptFile, refs, opts }: ExtractRun): Promise<void> {
  const dir = path.join(workDir(ex), sub.id);
  const pages = (JSON.parse(fs.readFileSync(path.join(dir, 'pages.json'), 'utf8')) as PageText[]).map((p) => ({ ...p, text: pageBody(p.text) }));
  const imagesDir = path.join(dir, 'images');
  const images = fs.existsSync(imagesDir) ? fs.readdirSync(imagesDir).sort() : [];
  const reviews: string[] = [];
  let result: ExtractResult | undefined;
  if (opts.skipAi) {
    reviews.push(`${AI_UNAVAILABLE} – ההרצה הייתה ללא AI`);
  } else {
    if (refs?.missing.length) reviews.push(`החילוץ נעשה בלי קובץ הייחוס ${refs.missing.join(', ')}, שחסר – יש לבדוק ידנית את מיפוי השמות`);
    const r = await runAi({
      ex,
      subId: sub.id,
      name: 'extract',
      promptFile,
      prompt: extractPrompt(sub, pages, images, refs),
      dirs: [dir, ...(refs ? [refs.dir] : [])],
      schema: extractSchema(spec),
      inputs: [path.join(dir, sub.mainPdf!), ...(sub.files ?? []).map((f) => path.join(dir, f)), ...(refs?.files ?? [])],
      refresh: opts.refresh,
    });
    if (r.ok) result = r.value as ExtractResult;
    else reviews.push(`${AI_UNAVAILABLE} (חילוץ): ${r.reason}`);
  }
  const out = finish(result ?? withoutAi(pages, spec), !!result, pages, sub, dir, reviews, spec);
  writeFileAtomic(extractFile(ex, sub.id), JSON.stringify(out, null, 2));
  console.log(`extract ${sub.id}: ${opts.skipAi ? 'skipped (no AI)' : result ? 'ok' : 'AI unavailable'}`);
}

/**
 * One AI extract per submission (who submitted, the pages of each section, the DDL verbatim), checked against the
 * PDF text; writes .work/<ex>/<id>/extract.json. An AI failure, or `skipAi`, falls back to the pages that hold
 * CREATE TABLE and adds the review reason "בדיקת AI לא זמינה". A submission that throws (a missing pages.json, a corrupt
 * cache file) gets an extract.json with no answers and the reason as a review; the others go on. Submissions without a
 * main PDF are skipped.
 */
export async function extractAll(ex: string, subs: Submission[], opts: { refresh?: boolean; skipAi?: boolean } = {}): Promise<void> {
  const spec = pipelines[ex].extract;
  const promptFile = path.join(materialDir(ex), 'ai', 'extract.md');
  const refs = spec.references && !opts.skipAi ? await copyReferences(ex, 'extract-reference', spec.references) : undefined;
  const run: ExtractRun = { spec, promptFile, ...(refs && { refs }), opts };
  await runPool(
    subs.filter((s) => s.mainPdf && !s.error),
    AI_CONCURRENCY,
    async (sub) => {
      try {
        await extractOne(ex, sub, run);
      } catch (error) {
        const message = firstLine(error);
        const out: Extract = { ...withoutAi([], spec), ai: false, verified: {}, sqlSource: {}, reviews: [`חילוץ ההגשה נכשל: ${message} – יש לבדוק ידנית`] };
        writeFileAtomic(extractFile(ex, sub.id), JSON.stringify(out, null, 2));
        console.log(`extract ${sub.id}: failed – ${message}`);
      }
    },
  );
}
