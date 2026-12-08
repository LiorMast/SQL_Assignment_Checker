import fs from 'node:fs';
import { writeFileAtomic } from './files';
import { manifestPath } from './paths';
import type { Submission } from './types';

/** A submission's ID, the name of its folder .work/<ex>/<id>/: a Moodle participant ID, or m + digits for a hand-added one. */
export const SUBMISSION_ID = /^m?\d{3,9}$/;

/** The submissions `prepare` wrote for the exercise (.work/<ex>/manifest.json); empty when it has not run. */
export function loadManifest(exercise: string): Submission[] {
  const file = manifestPath(exercise);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
}

/** Writes the manifest `prepare` produces (atomic, so a reader never sees half a file). */
export function writeManifest(exercise: string, submissions: Submission[]): void {
  writeFileAtomic(manifestPath(exercise), JSON.stringify(submissions, null, 2));
}
