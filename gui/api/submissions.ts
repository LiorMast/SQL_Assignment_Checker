import fs from 'node:fs';
import path from 'node:path';
import { pipelines } from '../../exercises/pipelines';
import { loadManifest } from '../../grader/manifest';
import { workDir } from '../../grader/paths';
import { PROCEDURE_C } from '../../grader/procedure-comments';
import type { SubmissionDetails } from '../shared/submission';
import { SUBMISSION_ID } from '../files';
import { exerciseParam, HttpError, sendJson, type Router } from '../http';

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
export function registerSubmissionsApi(router: Router): void {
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
}
