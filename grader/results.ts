import fs from 'node:fs';
import path from 'node:path';
import { resultsDir } from './paths';
import type { StudentResult } from './types';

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
