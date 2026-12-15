import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { pipelines } from '../../exercises/pipelines';
import { exercises, type ExerciseInfo } from '../../exercises/registry';
import { writeFileAtomic } from '../files';
import { busyMessage, tryLock } from '../lock';
import { materialDir, ROOT } from '../paths';
import { copyReferences } from './references';
import { runAi } from './run';

/**
 * The fact sheet: what a correct submission holds, part by part, built once by the AI from the brief and the staff's
 * solution (`npm run facts -- <ex>`) and kept in exercises/<ex>/reference/facts.json for the grader to read and edit.
 * The review checks every submission against it.
 */

/** The exercise's part of the fact sheet (exercises/pipelines.ts). */
export interface FactsSpec {
  /** What the fact sheet is built from, by the name the AI reads it under; a Word source of a `.pdf` name is converted. */
  sources: Record<string, string>;
  /** What a fact can be about (Ex1: entity, relationship, …; a query exercise: column, condition, …). */
  kinds: readonly string[];
}

const enumOf = (values: readonly string[]) => z.enum(values as [string, ...string[]]);

/** A fact's part is one of the exercise's sections (the GUI groups the checklist by them). */
export function factsSchema(info: ExerciseInfo, kinds: readonly string[]) {
  const keys = Object.values(info.comments).filter((c) => c.section).map((c) => c.key);
  return z.object({
    facts: z
      .array(
        z.object({
          id: z.string().regex(/^F\d{2,3}$/),
          part: enumOf(Object.keys(info.sections)),
          kind: enumOf(kinds),
          /** Hebrew: what the submission must hold. */
          text: z.string().min(1),
          /** Hebrew: the variants that count as done; empty when there are none. */
          alternatives: z.string(),
          /** The comment that applies when the fact is missing or wrong. */
          comment: z.enum(keys as [string, ...string[]]),
        }),
      )
      .min(1)
      .refine((facts) => new Set(facts.map((f) => f.id)).size === facts.length, 'fact ids must be unique'),
  });
}
export type FactSheet = z.infer<ReturnType<typeof factsSchema>>;
export type Fact = FactSheet['facts'][number];

export const factsFile = (ex: string) => path.join(materialDir(ex), 'reference', 'facts.json');

/** The exercise's fact sheet, or undefined when there is none or it doesn't validate (a hand edit gone wrong). */
export function loadFacts(ex: string, file = factsFile(ex)): FactSheet | undefined {
  const spec = pipelines[ex]?.facts;
  if (!exercises[ex] || !spec || !fs.existsSync(file)) return undefined;
  try {
    const parsed = factsSchema(exercises[ex], spec.kinds).safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The comments a fact may name, for the prompt. */
function commentsList(info: ExerciseInfo): string {
  return Object.values(info.comments)
    .filter((c) => c.section)
    .map((c) => `- ${c.key} (${info.sections[c.section!].title}, ${c.by === 'ai' ? 'judged by the AI review' : 'decided by the automatic DDL checks'}): "${c.text}"`)
    .join('\n');
}

/**
 * Builds the fact sheet with the AI and writes it to `out` (default facts.json). An existing sheet is kept unless
 * `force`: the grader may have edited it. Throws on a missing source or an AI failure.
 */
export async function buildFacts(ex: string, opts: { force?: boolean; out?: string; refresh?: boolean } = {}): Promise<{ file: string; count: number }> {
  const info = exercises[ex];
  const spec = pipelines[ex]?.facts;
  if (!info || !spec) throw new Error(`exercise ${ex} has no fact sheet`);
  const out = opts.out ?? factsFile(ex);
  if (fs.existsSync(out) && !opts.force) throw new Error(`${path.relative(ROOT, out)} exists (it may hold your edits): pass --force to build it again`);
  const refs = await copyReferences(ex, 'facts-sources', spec.sources);
  if (refs.missing.length) throw new Error(`missing source(s): ${refs.missing.join(', ')}`);
  const schema = factsSchema(info, spec.kinds);
  const r = await runAi({
    ex,
    subId: 'facts',
    name: 'facts',
    promptFile: path.join(materialDir(ex), 'ai', 'facts.md'),
    prompt: [
      'Build the fact sheet, following your instructions.',
      `The sources are in the current folder: ${refs.files.map((f) => path.basename(f)).join(', ')}.`,
      '',
      '## The comments table (facts[].comment)',
      commentsList(info),
    ].join('\n'),
    dirs: [refs.dir],
    cwd: refs.dir,
    schema,
    inputs: refs.files,
    refresh: opts.refresh,
  });
  if (!r.ok) throw new Error(r.reason);
  writeFileAtomic(out, `${JSON.stringify(r.value, null, 2)}\n`);
  return { file: out, count: r.value.facts.length };
}

/** Built when needed: exercises/pipelines.ts may still be loading when this module is (they import each other). */
const usage = () => `Usage: npm run facts -- <exercise> [--force] [--refresh-ai]

  Builds exercises/<exercise>/reference/facts.json with the AI, from the brief and the staff's solution: the
  facts a correct submission holds (ERD, tables in 3NF, DDL). The AI review checks every submission against it.
  Read it and edit it before grading. An existing file is kept unless --force; --refresh-ai ignores the cached answer.

  exercises: ${Object.keys(pipelines).filter((k) => pipelines[k].facts).join(', ')}`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const [ex] = args.filter((a) => !a.startsWith('--'));
  if (!ex || !pipelines[ex]?.facts) {
    console.error(usage());
    return 1;
  }
  const lock = tryLock(ex, 'facts');
  if ('heldBy' in lock) {
    console.error(busyMessage(ex, lock.heldBy));
    return 1;
  }
  try {
    const { file, count } = await buildFacts(ex, { force: args.includes('--force'), refresh: args.includes('--refresh-ai') });
    console.log(`${count} facts written to ${path.relative(process.cwd(), file)}: read them before grading.`);
    return 0;
  } finally {
    lock.release();
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
