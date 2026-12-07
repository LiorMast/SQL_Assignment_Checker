import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { pipelines } from '../../exercises/pipelines';
import { exercises, type ExerciseInfo } from '../../exercises/registry';
import type { Comment } from '../comments';
import { sha256, writeFileAtomic } from '../files';
import { firstLine } from '../grader';
import { cacheDir, materialDir, ROOT, workDir } from '../paths';
import { runPool } from '../pool';
import type { Submission } from '../types';
import { AI_UNAVAILABLE, extractFile, loadExtract } from './extract';
import { AI_CONCURRENCY, runAi } from './run';

/** How the review explains a statement that failed on SQL Server; only 'student-error' may cost points. */
export const FAILURE_CAUSES = ['student-error', 'pdf-artifact', 'other-dialect'] as const;
export type FailureCause = (typeof FAILURE_CAUSES)[number];

/** The review's answer for an exercise: `key` is one of the comments the AI may suggest (by: 'ai'). Text fields are Hebrew. */
export function reviewSchema(info: ExerciseInfo) {
  const keys = Object.values(info.comments).filter((c) => c.by === 'ai').map((c) => c.key);
  return z.object({
    suggestions: z.array(
      z.object({
        key: z.enum(keys as [string, ...string[]]),
        times: z.number().int().min(1).optional(),
        detail: z.string(),
        evidence: z.string(),
        page: z.number().int().optional(),
        reason: z.string(),
      }),
    ),
    /** Entity → the student's table for it, for the entities no table name matched. */
    tableMap: z.record(z.string(), z.string()),
    failedStatements: z.array(z.object({ index: z.number().int(), cause: z.enum(FAILURE_CAUSES), note: z.string() })),
    reviewNotes: z.array(z.string()),
  });
}
export type ReviewResult = z.infer<ReturnType<typeof reviewSchema>>;

/**
 * .work/<ex>/<id>/review.json: the AI's answer, with the sha256 of each exercise input it read (by file name; see
 * readSameInputs) and review reasons about the review itself (a missing reference file); or none (ai: false) with the
 * reason in `reviews` (none when the run skipped the AI).
 */
export type ReviewFile = ({ ai: true; inputs?: Record<string, string>; reviews?: string[] } & ReviewResult) | { ai: false; reviews?: string[] };

/** Each existing file's sha256, by its name. */
const inputHashes = (files: string[]): Record<string, string> =>
  Object.fromEntries(files.filter((f) => fs.existsSync(f)).map((f) => [path.basename(f), sha256(fs.readFileSync(f))]));

/** Whether the review read these files as they are now. A review.json written before the hashes were kept did not. */
export function readSameInputs(review: { inputs?: Record<string, string> }, files: string[]): boolean {
  if (!review.inputs) return false;
  const [now, then] = [inputHashes(files), review.inputs];
  return [...new Set([...Object.keys(now), ...Object.keys(then)])].every((name) => now[name] === then[name]);
}

/** An exercise's part of the review (exercises/pipelines.ts). */
export interface ReviewSpec {
  /** Files the review reads besides the submission (the brief, the reference solution), by the name it reads them under. */
  references: Record<string, string>;
  /** What the exercise tells the AI about the submission (e.g. how its SQL ran), and the files that comes from (cache key). */
  context(sub: Submission): { prompt: string; inputs: string[] };
}

export const reviewFile = (ex: string, id: string) => path.join(workDir(ex), id, 'review.json');

export function loadReview(ex: string, id: string): ReviewFile | undefined {
  const file = reviewFile(ex, id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

/**
 * Fresh copies of only the exercise's reference files in .cache/ai/<ex>/reference/, the one folder the review reads
 * besides the submission's: exercises/<ex>/ holds every student's submission and the worksheets, so it is never given.
 */
interface References {
  dir: string;
  files: string[];
  /** The names of the reference files that are missing: the AI reviews without them. */
  missing: string[];
}

function copyReferences(ex: string, references: Record<string, string>): References {
  const dir = path.join(cacheDir, 'ai', ex, 'reference');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  const missing: string[] = [];
  for (const [name, source] of Object.entries(references)) {
    if (!fs.existsSync(source)) {
      console.warn(`  ! review: ${path.relative(ROOT, source)} is missing; the AI reviews without it`);
      missing.push(name);
      continue;
    }
    fs.copyFileSync(source, path.join(dir, name));
    files.push(path.join(dir, name));
  }
  return { dir, files, missing };
}

/** The comments the AI may suggest, with their text and points, then those the automatic checks decide. */
function commentsPrompt(info: ExerciseInfo): string {
  const comments = Object.values(info.comments).filter((c) => c.section);
  const points = (c: Comment) => (c.perUnit ? `${c.points} points per item (times)${c.max === undefined ? '' : `, at most ${c.max}`}` : `${c.points} points`);
  const section = (c: Comment) => info.sections[c.section!];
  return [
    '## The comments you may suggest (suggestions[].key)',
    ...comments.filter((c) => c.by === 'ai').map((c) => `- ${c.key}: "${c.text}" – ${points(c)}; section "${section(c).title}" (at most ${section(c).points} points in all)`),
    '',
    '## Decided by the automatic checks: never suggest these',
    ...comments.filter((c) => c.by !== 'ai').map((c) => `- ${c.key}: "${c.text}"`),
  ].join('\n');
}

/** Where the extract found each part of the document. */
function partsPrompt(ex: string, id: string): string {
  const extract = loadExtract(ex, id);
  if (!extract?.ai) return 'No map of the parts is available: find them yourself.';
  const parts = extract.sections.map((s) => `${s.kind} ${s.pages.join(', ')}`).join('; ');
  return `Pages of each part, as the extract found them: ${parts || '(none)'}. The constraints section lists ${extract.constraintsListed} constraint(s).`;
}

type Suggestion = ReviewResult['suggestions'][number];

/** One suggestion per key (a comment counts once): a repeated key's items are added to the first. */
function mergeByKey(suggestions: Suggestion[]): Suggestion[] {
  const byKey = new Map<string, Suggestion>();
  for (const s of suggestions) {
    const first = byKey.get(s.key);
    if (!first) {
      byKey.set(s.key, { ...s });
      continue;
    }
    first.times = (first.times ?? 1) + (s.times ?? 1);
    first.detail = `${first.detail}; ${s.detail}`;
    first.evidence = `${first.evidence}; ${s.evidence}`;
    first.reason = `${first.reason} ${s.reason}`;
  }
  return [...byKey.values()];
}

/**
 * One AI review per submission (ERD, normalisation, constraints, consistency, the table map and the classification
 * of failed statements), written to .work/<ex>/<id>/review.json with the hashes of the exercise's inputs it read.
 * Its cache key covers main.pdf, images/, extract.json, the reference copies, the exercise's inputs (Ex1:
 * ddl-run.json), the prompt file and the prompt. A missing reference file, an AI failure, or a throw for one
 * submission is a review reason in that submission's review.json; `skipAi` writes `{ ai: false }`. Submissions
 * without a main PDF are skipped.
 */
export async function reviewAll(ex: string, subs: Submission[], opts: { refresh?: boolean; skipAi?: boolean } = {}): Promise<void> {
  const info = exercises[ex];
  const spec = pipelines[ex].review;
  const schema = reviewSchema(info);
  const promptFile = path.join(materialDir(ex), 'ai', 'review.md');
  const references = opts.skipAi ? undefined : copyReferences(ex, spec.references);

  const reviewOne = async (sub: Submission, references: References): Promise<ReviewFile> => {
    const dir = path.join(workDir(ex), sub.id);
    const imagesDir = path.join(dir, 'images');
    const images = fs.existsSync(imagesDir) ? fs.readdirSync(imagesDir).sort() : [];
    const pages = (JSON.parse(fs.readFileSync(path.join(dir, 'pages.json'), 'utf8')) as unknown[]).length;
    const extract = extractFile(ex, sub.id);
    const context = spec.context(sub);
    const inputs = inputHashes(context.inputs);
    const names = references.files.map((f) => path.basename(f));
    const prompt = [
      'Review this submission, following your instructions.',
      `main.pdf has ${pages} pages.`,
      images.length ? `Images from the PDF: ${images.map((f) => `images/${f}`).join(', ')}.` : 'The PDF has no extracted images.',
      partsPrompt(ex, sub.id),
      names.length ? `The reference folder: ${references.dir} (${names.join(', ')}).` : 'There are no reference files.',
      '',
      commentsPrompt(info),
      '',
      context.prompt,
    ].join('\n');
    const r = await runAi({
      ex,
      subId: sub.id,
      name: 'review',
      promptFile,
      prompt,
      dirs: [dir, references.dir],
      schema,
      inputs: [path.join(dir, sub.mainPdf!), ...images.map((f) => path.join(imagesDir, f)), ...(fs.existsSync(extract) ? [extract] : []), ...references.files, ...context.inputs],
      refresh: opts.refresh,
    });
    if (!r.ok) return { ai: false, reviews: [`${AI_UNAVAILABLE} (סקירה): ${r.reason}`] };
    const reviews = references.missing.map((name) => `סקירת ה-AI נעשתה בלי קובץ הייחוס ${name}, שחסר – יש לבדוק ידנית את הסקירה`);
    return { ai: true, inputs, ...(reviews.length && { reviews }), ...r.value, suggestions: mergeByKey(r.value.suggestions) };
  };

  await runPool(
    subs.filter((s) => s.mainPdf && !s.error),
    AI_CONCURRENCY,
    async (sub) => {
      let out: ReviewFile;
      try {
        out = references ? await reviewOne(sub, references) : { ai: false };
      } catch (error) {
        out = { ai: false, reviews: [`סקירת ה-AI נכשלה: ${firstLine(error)} – יש לבדוק ידנית`] };
      }
      writeFileAtomic(reviewFile(ex, sub.id), JSON.stringify(out, null, 2));
      console.log(`review ${sub.id}: ${opts.skipAi ? 'skipped (no AI)' : out.ai ? `${out.suggestions.length} suggestion(s)` : 'AI unavailable'}`);
    },
  );
}
