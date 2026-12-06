import fs from 'node:fs';
import { manifestPath } from './paths';
import type { Submission } from './types';

/** The submissions `prepare` wrote for the exercise (.work/<ex>/manifest.json); empty when it has not run. */
export function loadManifest(exercise: string): Submission[] {
  const file = manifestPath(exercise);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
}
