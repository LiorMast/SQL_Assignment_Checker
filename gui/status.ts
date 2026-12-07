import fs from 'node:fs';
import path from 'node:path';
import { exercises } from '../exercises/registry';
import { applyEdits, loadEdits } from '../grader/edits';
import { loadManifest } from '../grader/manifest';
import { resultsDir } from '../grader/paths';
import type { StudentResult } from '../grader/types';

/** What the overview card of an exercise shows. */
export interface ExerciseStatus {
  /** Submissions the last `prepare` found. */
  submissions: number;
  /** Results that got a grade. */
  graded: number;
  /** Results that need the grader's eye and are not marked checked. */
  review: number;
  /** Results the grader marked as checked. */
  checked: number;
  /** When results.json was last written (ISO). */
  gradedAt?: string;
  /** AI suggestions with no decision yet. */
  aiPending: number;
}

export interface ExerciseOverview extends ExerciseStatus {
  key: string;
  title: string;
  /** Set (in Hebrew) when this exercise's data could not be read; the counts are then zero. */
  error?: string;
}

const EMPTY: ExerciseStatus = { submissions: 0, graded: 0, review: 0, checked: 0, aiPending: 0 };

/** The exercise keys the GUI lists. */
export const exerciseKeys = (): string[] => Object.keys(exercises);

/** results.json as `grade` wrote it, a damaged row dropped; undefined when there is none. Throws on a file that isn't JSON. */
export function readRawResults(exercise: string): StudentResult[] | undefined {
  const file = path.join(resultsDir(exercise), 'results.json');
  if (!fs.existsSync(file)) return undefined;
  const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(data)) return undefined;
  return data
    .filter((r): r is StudentResult => !!r && typeof r === 'object' && typeof r.id === 'string')
    .map((r) => ({ ...r, flags: Array.isArray(r.flags) ? r.flags : [], review: Array.isArray(r.review) ? r.review : [], graded: r.graded === true }));
}

/** Counts for the exercise's card, from the manifest, results.json and the grader's edits. */
export function exerciseStatus(exercise: string): ExerciseStatus {
  const submissions = loadManifest(exercise).length;
  const raw = readRawResults(exercise);
  if (!raw) return { ...EMPTY, submissions };
  const results = applyEdits(raw, exercises[exercise].comments, loadEdits(exercise)).results;
  const pending = (r: StudentResult) => (r.suggestions ?? []).filter((s) => s.status !== 'accepted' && s.status !== 'rejected').length;
  return {
    submissions,
    graded: results.filter((r) => r.graded).length,
    review: results.filter((r) => !r.checked && (!r.graded || r.review.length > 0)).length,
    checked: results.filter((r) => r.checked).length,
    gradedAt: fs.statSync(path.join(resultsDir(exercise), 'results.json')).mtime.toISOString(),
    aiPending: results.reduce((n, r) => n + pending(r), 0),
  };
}

/** One entry per exercise; an exercise whose files can't be read gets an error line instead of failing the page. */
export function overview(): ExerciseOverview[] {
  return exerciseKeys().map((key) => {
    const base = { key, title: exercises[key].title };
    try {
      return { ...base, ...exerciseStatus(key) };
    } catch (error) {
      console.error(`reading the status of ${key} failed:`, error);
      return { ...base, ...EMPTY, error: 'קובצי התרגיל פגומים' };
    }
  });
}
