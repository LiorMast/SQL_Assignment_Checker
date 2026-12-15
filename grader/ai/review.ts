import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { pipelines } from '../../exercises/pipelines';
import { exercises, type ExerciseInfo } from '../../exercises/registry';
import { renderDir, renderPage } from '../../gui/doc/render';
import type { Comment } from '../comments';
import { sha256, writeFileAtomic } from '../files';
import { firstLine, type Grader } from '../grader';
import { materialDir, workDir } from '../paths';
import { runPool } from '../pool';
import type { Submission } from '../types';
import { AI_UNAVAILABLE, extractFile, loadExtract } from './extract';
import { loadFacts } from './facts';
import { copyReferences, type References } from './references';
import { AI_CONCURRENCY, runAi } from './run';

export { FAILURE_CAUSES, type FailureCause } from './failure-causes';

/** How the review finds a fact of the fact sheet in the submission. */
export const FACT_STATUSES = ['done', 'missing', 'wrong', 'unclear'] as const;
export type FactStatus = (typeof FACT_STATUSES)[number];

/**
 * The review's answer for an exercise: `key` is one of the comments the AI may suggest (by: 'ai'). Text fields are
 * Hebrew. Each suggestion has a place per item: the point of the page it is about (fractions of the page image), with
 * the text there when it is text, and the facts it is about. `extra` adds the exercise's own fields (ReviewSpec.schema),
 * before reviewNotes: Ex1's answer keeps its exact shape, and so its cached answers (the schema is part of the key).
 */
export function reviewSchema(info: ExerciseInfo, extra: z.ZodRawShape = {}) {
  const { suggestions, checklist, reviewNotes } = baseSchema(info).shape;
  return z.object({ suggestions, checklist, ...extra, reviewNotes });
}

/** The fields every exercise's review answer holds. */
function baseSchema(info: ExerciseInfo) {
  const keys = Object.values(info.comments).filter((c) => c.by === 'ai').map((c) => c.key);
  return z.object({
    suggestions: z.array(
      z.object({
        key: z.enum(keys as [string, ...string[]]),
        detail: z.string(),
        evidence: z.string(),
        reason: z.string(),
        places: z
          .array(
            z.object({
              page: z.number().int().min(1),
              x: z.number().min(0).max(1),
              y: z.number().min(0).max(1),
              quote: z.string().optional(),
              detail: z.string(),
              facts: z.array(z.string()),
            }),
          )
          .min(1),
      }),
    ),
    /** One entry per fact of the fact sheet: what the submission did with it. */
    checklist: z.array(z.object({ fact: z.string(), status: z.enum(FACT_STATUSES), note: z.string(), page: z.number().int().min(1).optional() })),
    reviewNotes: z.array(z.string()),
  });
}
/** What every exercise's review answer holds. */
export type ReviewResult = z.infer<ReturnType<typeof baseSchema>>;

/**
 * .work/<ex>/<id>/review.json: the AI's answer (with the exercise's own fields X), with the sha256 of each exercise
 * input it read (by file name; see readSameInputs) and review reasons about the review itself (a missing reference
 * file); or none (ai: false) with the reason in `reviews` (none when the run skipped the AI).
 */
export type ReviewFile<X = {}> = ({ ai: true; inputs?: Record<string, string>; reviews?: string[] } & ReviewResult & X) | { ai: false; reviews?: string[] };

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
  /** The exercise's own fields of the answer (Ex1: tableMap, failedStatements). */
  schema?: z.ZodRawShape;
}

export const reviewFile = (ex: string, id: string) => path.join(workDir(ex), id, 'review.json');

export function loadReview<X = {}>(ex: string, id: string): ReviewFile<X> | undefined {
  const file = reviewFile(ex, id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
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
  const constraints = extract.constraintsListed === undefined ? '' : ` The constraints section lists ${extract.constraintsListed} constraint(s).`;
  return `Pages of each part, as the extract found them: ${parts || '(none)'}.${constraints}`;
}

type Suggestion = ReviewResult['suggestions'][number];

/**
 * The review's notes become review reasons and its suggestions the grade's suggestions (they cost nothing until the
 * grader accepts them). review.json may come from another version of the comments table: a key that is no AI comment
 * of `comments` is a review reason.
 */
export function suggestFromReview(review: ReviewResult, comments: Record<string, Comment>, g: Grader): void {
  for (const note of review.reviewNotes) g.review(note);
  for (const { key, ...suggestion } of review.suggestions) {
    // A comment counted per item counts its places, one per item; a review.json from before places has `times`.
    const { places, times } = suggestion as { places?: unknown[]; times?: number };
    const items = places?.length || times || 1;
    if (comments[key]?.by === 'ai') g.suggest(comments[key], { ...suggestion, times: comments[key].perUnit ? items : undefined });
    else g.review(`הצעת AI להערה שאינה בטבלה (${key}) לא נלקחה בחשבון`);
  }
}

/** One suggestion per key (a comment counts once): a repeated key's places are added to the first. */
function mergeByKey(suggestions: Suggestion[]): Suggestion[] {
  const byKey = new Map<string, Suggestion>();
  for (const s of suggestions) {
    const first = byKey.get(s.key);
    if (!first) {
      byKey.set(s.key, { ...s, places: [...s.places] });
      continue;
    }
    first.places.push(...s.places);
    first.detail = `${first.detail}; ${s.detail}`;
    first.evidence = `${first.evidence}; ${s.evidence}`;
    first.reason = `${first.reason} ${s.reason}`;
  }
  return [...byKey.values()];
}

/**
 * The answer kept within the submission: places on a page the PDF doesn't have are dropped (with a review reason), a
 * checklist entry keeps its page only when the PDF has it, and entries of facts the sheet doesn't have (or a fact's
 * second entry) are ignored. Pure.
 */
export function withinSubmission<R extends ReviewResult>(r: R, pages: number, factIds: Set<string>, reviews: string[]): R {
  const dropped: string[] = [];
  const suggestions = mergeByKey(r.suggestions).map((s) => {
    const places = s.places.filter((p) => p.page <= pages);
    if (places.length < s.places.length) dropped.push(s.key);
    return { ...s, places };
  });
  if (dropped.length) reviews.push(`ה-AI מיקם הערות בעמוד שאינו קיים בהגשה (${[...new Set(dropped)].join(', ')}) – המיקום הושמט`);
  const seen = new Set<string>();
  const checklist = r.checklist
    .filter((c) => factIds.has(c.fact) && !seen.has(c.fact) && seen.add(c.fact))
    .map(({ page, ...c }) => (page !== undefined && page <= pages ? { ...c, page } : c));
  return { ...r, suggestions, checklist };
}

/** Each page of the PDF as an image (the document view's own renders), for placing the comments; none when poppler fails. */
async function pageImages(pdf: string, ex: string, id: string, pages: number): Promise<string[]> {
  try {
    const images: string[] = [];
    for (let page = 1; page <= pages; page++) images.push(await renderPage(pdf, renderDir(ex, id), 'main', page));
    return images;
  } catch {
    return [];
  }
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
  const schema = reviewSchema(info, spec.schema ?? {});
  const promptFile = path.join(materialDir(ex), 'ai', 'review.md');
  const references = opts.skipAi ? undefined : await copyReferences(ex, 'reference', spec.references);
  const facts = references && loadFacts(ex, path.join(references.dir, 'facts.json'));

  const reviewOne = async (sub: Submission, references: References): Promise<ReviewFile> => {
    const dir = path.join(workDir(ex), sub.id);
    const imagesDir = path.join(dir, 'images');
    const images = fs.existsSync(imagesDir) ? fs.readdirSync(imagesDir).sort() : [];
    const pages = (JSON.parse(fs.readFileSync(path.join(dir, 'pages.json'), 'utf8')) as unknown[]).length;
    const pageFiles = await pageImages(path.join(dir, sub.mainPdf!), ex, sub.id, pages);
    const extract = extractFile(ex, sub.id);
    const context = spec.context(sub);
    const inputs = inputHashes(context.inputs);
    const names = references.files.map((f) => path.basename(f));
    const prompt = [
      'Review this submission, following your instructions.',
      `main.pdf has ${pages} pages.`,
      pageFiles.length
        ? `Each page as an image, for placing the comments (x and y are fractions of the image): ${pageFiles.map((f, i) => `page ${i + 1}: ${path.relative(dir, f)}`).join(', ')}.`
        : 'There are no page images: give x and y as fractions of the PDF page as you see it.',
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
    const value = withinSubmission(r.value, pages, new Set(facts?.facts.map((f) => f.id)), reviews);
    return { ai: true, inputs, ...(reviews.length && { reviews }), ...value };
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
