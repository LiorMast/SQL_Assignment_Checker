import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../files';
import { firstLine } from '../grader';
import { materialDir, workDir } from '../paths';
import { runPool } from '../pool';
import type { PageText } from '../prepare/pdf';
import { normalizeSql } from '../text';
import type { Submission } from '../types';
import { AI_CONCURRENCY, runAi } from './run';

export const ExtractResult = z.object({
  submitters: z.array(z.object({ name: z.string(), id: z.string().optional() })),
  approval: z.object({ found: z.boolean(), page: z.number().int().optional(), quote: z.string().optional() }),
  sections: z.array(z.object({ kind: z.enum(['assumptions', 'erd', 'constraints', 'tables', 'ddl', 'other']), pages: z.array(z.number().int()) })),
  constraintsListed: z.number().int(),
  answers: z.array(z.object({ key: z.string(), sql: z.string(), page: z.number().int() })),
});
export type ExtractResult = z.infer<typeof ExtractResult>;

/** Where an answer's SQL comes from: the AI's verified copy, the page text, an attached .sql file, or OCR'd pages. */
export type SqlSource = 'ai' | 'pages' | 'file' | 'ocr';

/** .work/<ex>/<id>/extract.json */
export type Extract = ExtractResult & {
  /** false when the AI extract failed or was skipped: names, approval and constraintsListed are then unknown. */
  ai: boolean;
  /** Per answer key: the AI's SQL was found verbatim in the PDF text. */
  verified: Record<string, boolean>;
  sqlSource: Record<string, SqlSource>;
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

/** A line that is only a page number: "3", "- 3 -", "Page 3 of 8", "עמוד 3 מתוך 8". */
const PAGE_NUMBER = /^\s*(?:-\s*)?(?:(?:page|עמוד)\s*)?\d{1,3}(?:\s*(?:of|מתוך|\/)\s*\d{1,3})?(?:\s*-)?\s*$/i;

/**
 * The page's text without a page-number line at its top or bottom. pdftotext puts the footer between the SQL of
 * two pages, so the AI's verbatim copy would not be found and the fallback would hold the numbers.
 */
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

/** Without the AI: the pages that hold CREATE TABLE are the DDL. */
function withoutAi(pages: PageText[]): ExtractResult {
  const ddl = tablePages(pages);
  return {
    submitters: [],
    approval: { found: false },
    sections: ddl.length ? [{ kind: 'ddl', pages: ddl }] : [],
    constraintsListed: 0,
    answers: ddl.length ? [{ key: 'ddl', sql: joinPages(pages, ddl), page: ddl[0] }] : [],
  };
}

/**
 * Checks each AI answer against the PDF text and picks the SQL to run: the AI's copy when it is found verbatim and
 * holds every CREATE/ALTER TABLE of its pages, else the text of its pages (+ a review reason); 'ocr' when those
 * pages were OCR'd; an attached .sql when its CREATE TABLE count equals the DDL's, or, when the document has no
 * DDL, the attached .sql with the most CREATE TABLE (+ a review reason).
 */
function finish(r: ExtractResult, ai: boolean, pages: PageText[], sub: Submission, dir: string, reviews: string[]): Extract {
  let answers = r.answers;
  // The AI missed DDL that the pages hold: use the pages rather than report it missing.
  const fallback = withoutAi(pages).answers;
  if (ai && !answers.some((a) => a.key === 'ddl') && fallback.length) {
    answers = [...answers, ...fallback];
    reviews.push(`ה-AI לא החזיר DDL, אך בעמוד ${fallback[0].page} יש CREATE TABLE – נלקח טקסט העמודים`);
  }
  const all = normalizeSql(pages.map((p) => p.text).join('\n'));
  const out: Extract = { ...r, answers: [], ai, verified: {}, sqlSource: {} };
  for (const a of answers) {
    const on = answerPages(r, a.key, a.page, pages);
    const fromAi = ai && r.answers.includes(a);
    const verbatim = fromAi && normalizeSql(a.sql) !== '' && all.includes(normalizeSql(a.sql));
    // A verbatim copy may still be cut short (a missed last page): it must hold every CREATE/ALTER TABLE of its pages.
    const [have, want] = [countStatements(a.sql), countStatements(joinPages(pages, on))];
    const verified = verbatim && have >= want;
    let sql = a.sql;
    if (fromAi && !verified) {
      sql = joinPages(pages, on);
      const where = on.join(', ') || '(אין)';
      reviews.push(
        verbatim
          ? `ה-SQL שחולץ (${a.key}) חלקי: ${have} מתוך ${want} פקודות CREATE/ALTER TABLE שבעמודים ${where} – נלקח טקסט העמודים`
          : `ה-SQL שחולץ (${a.key}) לא נמצא מילה במילה בטקסט ה-PDF – נלקח טקסט העמודים ${where}`,
      );
    }
    out.verified[a.key] = verified;
    out.sqlSource[a.key] = pages.some((p) => on.includes(p.page) && p.source === 'ocr') ? 'ocr' : verified ? 'ai' : 'pages';
    out.answers.push({ ...a, sql });
  }
  const sqlFiles = (sub.files ?? []).filter((f) => /\.sql$/i.test(f));
  if (sqlFiles.length) {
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
  if (reviews.length) out.reviews = reviews;
  return out;
}

const extractPrompt = (sub: Submission, pages: PageText[], images: string[]) =>
  [
    'Extract this submission, following your instructions.',
    `main.pdf has ${pages.length} pages.`,
    images.length ? `Images from the PDF: ${images.map((f) => `images/${f}`).join(', ')}.` : 'The PDF has no extracted images.',
    sub.files?.length ? `The student's original files: ${sub.files.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join('\n');

/** One submission's extract: the AI's (or, without it, the pages with CREATE TABLE), checked against the PDF text. */
async function extractOne(ex: string, sub: Submission, promptFile: string, opts: { refresh?: boolean; skipAi?: boolean }): Promise<void> {
  const dir = path.join(workDir(ex), sub.id);
  const pages = (JSON.parse(fs.readFileSync(path.join(dir, 'pages.json'), 'utf8')) as PageText[]).map((p) => ({ ...p, text: pageBody(p.text) }));
  const imagesDir = path.join(dir, 'images');
  const images = fs.existsSync(imagesDir) ? fs.readdirSync(imagesDir).sort() : [];
  const reviews: string[] = [];
  let result: ExtractResult | undefined;
  if (opts.skipAi) {
    reviews.push(`${AI_UNAVAILABLE} – ההרצה הייתה ללא AI`);
  } else {
    const r = await runAi({
      ex,
      subId: sub.id,
      name: 'extract',
      promptFile,
      prompt: extractPrompt(sub, pages, images),
      dirs: [dir],
      schema: ExtractResult,
      inputs: [path.join(dir, sub.mainPdf!), ...(sub.files ?? []).map((f) => path.join(dir, f))],
      refresh: opts.refresh,
    });
    if (r.ok) result = r.value;
    else reviews.push(`${AI_UNAVAILABLE} (חילוץ): ${r.reason}`);
  }
  const out = finish(result ?? withoutAi(pages), !!result, pages, sub, dir, reviews);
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
  const promptFile = path.join(materialDir(ex), 'ai', 'extract.md');
  await runPool(
    subs.filter((s) => s.mainPdf && !s.error),
    AI_CONCURRENCY,
    async (sub) => {
      try {
        await extractOne(ex, sub, promptFile, opts);
      } catch (error) {
        const message = firstLine(error);
        const out: Extract = { ...withoutAi([]), ai: false, verified: {}, sqlSource: {}, reviews: [`חילוץ ההגשה נכשל: ${message} – יש לבדוק ידנית`] };
        writeFileAtomic(extractFile(ex, sub.id), JSON.stringify(out, null, 2));
        console.log(`extract ${sub.id}: failed – ${message}`);
      }
    },
  );
}
