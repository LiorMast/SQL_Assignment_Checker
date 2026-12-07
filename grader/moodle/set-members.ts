import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../files';
import { loadManifest } from '../manifest';
import { pairsFile, resultsDir } from '../paths';
import { readRawResults } from '../results';
import type { StudentResult } from '../types';
import { loadPairs, resolveMembers } from './members';
import { applyMembers, staleIds } from './result-members';

const isResult = (r: unknown): r is StudentResult => !!r && typeof r === 'object' && typeof (r as StudentResult).id === 'string' && Array.isArray((r as StudentResult).review);

/**
 * The grader's members for a submission (participant IDs of the roster): pairs.json gets them, the manifest is
 * resolved again, and results.json's copy of the members follows. Nothing is re-graded: results.json is patched as
 * it is on disk, member fields only. Returns the submissions whose results are now older than their members.
 * The caller validates the IDs and holds the exercise lock.
 */
export function setMembers(ex: string, id: string, ids: string[]): { stale: string[] } {
  const file = path.join(resultsDir(ex), 'results.json');
  // Read before anything is written: a damaged file stops the change.
  const raw: unknown = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
  writeFileAtomic(pairsFile(ex), JSON.stringify({ ...loadPairs(ex), [id]: ids }, null, 2));
  const subs = resolveMembers(ex, loadManifest(ex));
  if (Array.isArray(raw)) {
    const byId = new Map(subs.map((s) => [s.id, s]));
    for (const r of raw.filter(isResult)) {
      const sub = byId.get(r.id);
      if (sub) applyMembers(r, sub);
    }
    writeFileAtomic(file, JSON.stringify(raw, null, 2));
  }
  return { stale: staleIds(subs, readRawResults(ex) ?? []) };
}
