import fs from 'node:fs';
import path from 'node:path';
import { pipelines } from '../../exercises/pipelines';
import { writeFileAtomic } from '../../grader/files';
import { lockedBy, tryLock } from '../../grader/lock';
import { loadManifest } from '../../grader/manifest';
import { applyMembersToResults, loadPairs, resolveMembers } from '../../grader/moodle/members';
import { loadRoster } from '../../grader/moodle/roster';
import { pairsFile, resultsDir, workDir } from '../../grader/paths';
import { PROCEDURE_C } from '../../grader/procedure-comments';
import type { SubmissionDetails } from '../shared/submission';
import { SUBMISSION_ID } from '../files';
import { EXERCISE_BUSY, exerciseParam, HttpError, readJson, sendJson, type Router } from '../http';
import { readRawResults } from '../status';
import type { Rebuilder } from '../rebuild';

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const NOTES = new Map(Object.values(PROCEDURE_C).map((c) => [c.key, c.text]));

/** pages.json as {page, source}: the page text stays on the server. A missing or damaged file is no pages. */
function readPages(dir: string): SubmissionDetails['pages'] {
  try {
    const pages = JSON.parse(fs.readFileSync(path.join(dir, 'pages.json'), 'utf8')) as { page?: unknown; source?: unknown }[];
    return pages.map((p, i) => ({ page: typeof p.page === 'number' ? p.page : i + 1, source: p.source === 'ocr' ? 'ocr' : 'text' }));
  } catch {
    return [];
  }
}

function readImages(dir: string): string[] {
  try {
    return fs.readdirSync(path.join(dir, 'images')).filter((f) => IMAGE.test(f)).sort();
  } catch {
    return [];
  }
}

/** The submission panel of the grades tab: members, the student's files, the PDF's pages and images, and how the SQL ran. */
export function registerSubmissionsApi(router: Router, rebuilder: Rebuilder): void {
  router.add('GET', '/api/exercises/:ex/submissions/:id', (_req, res, params) => {
    const ex = exerciseParam(params.ex);
    const sub = SUBMISSION_ID.test(params.id) ? loadManifest(ex).find((s) => s.id === params.id) : undefined;
    if (!sub) throw new HttpError(404, 'אין הגשה כזו');
    const dir = path.join(workDir(ex), sub.id);
    const sql = pipelines[ex]?.submissionSql?.(sub.id);
    const details: SubmissionDetails = {
      members: sub.members ?? [],
      notes: (sub.notes ?? []).map((key) => NOTES.get(key) ?? key),
      files: sub.files ?? [],
      pdf: fs.existsSync(path.join(dir, 'main.pdf')),
      images: readImages(dir),
      pages: readPages(dir),
      ...(sql ? { sql } : {}),
    };
    sendJson(res, 200, details);
  });
  /**
   * The grader fixes a group's members (partners found in the PDF): pairs.json replaces them, the manifest and results.json
   * get the new members, and the reports are rebuilt. Nothing is re-graded, so procedure notes that depend on the group
   * (its size) and review reasons about partners keep their old text: `regrade` tells the page to say so.
   * The list can't be empty: a submission without members has no row in Moodle and no ID in grades.xlsx.
   */
  router.add('PUT', '/api/exercises/:ex/submissions/:id/members', async (req, res, params) => {
    const ex = exerciseParam(params.ex);
    const body = await readJson<{ participantIds?: unknown }>(req);
    const ids = body && Array.isArray(body.participantIds) && body.participantIds.every((x) => typeof x === 'string') ? [...new Set(body.participantIds as string[])] : undefined;
    if (!ids) throw new HttpError(400, 'גוף הבקשה אינו תקין');
    if (!ids.length) throw new HttpError(400, 'להגשה חייב להיות לפחות חבר/ה אחד/ת');
    const { byParticipant } = loadRoster(ex);
    const unknown = ids.filter((id) => !byParticipant.has(id));
    if (unknown.length) throw new HttpError(400, `משתתפים שאינם ברשימת Moodle: ${unknown.join(', ')}`);
    await rebuilder.settled(ex);
    if (lockedBy(ex)) throw EXERCISE_BUSY;
    const lock = tryLock(ex, 'members');
    if ('heldBy' in lock) throw EXERCISE_BUSY;
    let regrade: boolean;
    try {
      const before = loadManifest(ex);
      if (!(SUBMISSION_ID.test(params.id) && before.some((s) => s.id === params.id))) throw new HttpError(404, 'אין הגשה כזו');
      writeFileAtomic(pairsFile(ex), JSON.stringify({ ...loadPairs(ex), [params.id]: ids }, null, 2));
      const after = resolveMembers(ex, before);
      const results = readRawResults(ex);
      if (results) {
        applyMembersToResults(results, after);
        writeFileAtomic(path.join(resultsDir(ex), 'results.json'), JSON.stringify(results, null, 2));
      }
      const texts = (s: { notes?: string[]; reviews?: string[] }) => JSON.stringify([s.notes ?? [], s.reviews ?? []]);
      regrade = after.some((s) => texts(s) !== texts(before.find((b) => b.id === s.id) ?? {}));
    } finally {
      lock.release();
    }
    if ((await rebuilder.runNow(ex)) === 'busy') rebuilder.schedule(ex);
    sendJson(res, 200, { regrade });
  });
}
