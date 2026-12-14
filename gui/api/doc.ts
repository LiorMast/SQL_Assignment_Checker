// The document view's API: a submission's pages and anchors, the page images, and the grader's marks.
import path from 'node:path';
import { lockedBy } from '../../grader/lock';
import { loadManifest, SUBMISSION_ID } from '../../grader/manifest';
import { resultsDir } from '../../grader/paths';
import { docInfo, layerPdf } from '../doc/doc-info';
import { exportAnnotated } from '../doc/export';
import { deleteMark, upsertMark } from '../doc/marks';
import { renderDir, renderPage } from '../doc/render';
import { loadDocSettings, saveDocSettings } from '../doc/settings';
import type { EventHub } from '../events';
import { serveFile } from '../files';
import { EXERCISE_BUSY, exerciseParam, HttpError, readJson, sendJson, type Router } from '../http';
import { isTextSize, markProblem, type DocSettings, type Layer, type Mark } from '../shared/doc';

const NO_SUBMISSION = 'אין הגשה כזו';
const NO_PAGE = 'אין עמוד כזה';

/** The exercise and a submission of its manifest (404 otherwise). */
export function submissionParams(params: Record<string, string>): { ex: string; id: string } {
  const ex = exerciseParam(params.ex);
  if (!SUBMISSION_ID.test(params.id) || !loadManifest(ex).some((s) => s.id === params.id)) throw new HttpError(404, NO_SUBMISSION);
  return { ex, id: params.id };
}

export function registerDocApi(router: Router, hub: EventHub): void {
  const marksChanged = (ex: string, id: string) => hub.broadcast({ type: 'changed', what: 'marks', exercise: ex, id });

  // The exercise's settings of the document view (the written comments' size), the same on every device.
  router.add('GET', '/api/exercises/:ex/doc-settings', (_req, res, params) => {
    sendJson(res, 200, loadDocSettings(exerciseParam(params.ex)));
  });
  router.add('PUT', '/api/exercises/:ex/doc-settings', async (req, res, params) => {
    const ex = exerciseParam(params.ex);
    const body = await readJson<Partial<DocSettings>>(req);
    if (!isTextSize(body?.textSize)) throw new HttpError(400, 'גודל הכיתוב אינו תקין');
    const settings: DocSettings = { textSize: body.textSize };
    saveDocSettings(ex, settings);
    hub.broadcast({ type: 'changed', what: 'doc-settings', exercise: ex });
    sendJson(res, 200, settings);
  });

  router.add('GET', '/api/exercises/:ex/submissions/:id/doc', async (_req, res, params) => {
    const { ex, id } = submissionParams(params);
    sendJson(res, 200, await docInfo(ex, id));
  });

  router.add('GET', '/api/exercises/:ex/submissions/:id/pages/:layer/:file', async (_req, res, params) => {
    const { ex, id } = submissionParams(params);
    const [, page, sharp] = /^(\d{1,4})(@2x)?\.png$/.exec(params.file) ?? [];
    if (!page || (params.layer !== 'main' && params.layer !== 'tablet')) throw new HttpError(404, NO_PAGE);
    const pdf = layerPdf(ex, id, params.layer as Layer);
    if (!pdf) throw new HttpError(404, NO_PAGE);
    let png: string;
    try {
      png = await renderPage(pdf, renderDir(ex, id), params.layer as Layer, Number(page), sharp ? 2 : 1);
    } catch {
      throw new HttpError(404, NO_PAGE);
    }
    serveFile(res, png);
  });

  router.add('PUT', '/api/exercises/:ex/submissions/:id/marks/:markId', async (req, res, params) => {
    const { ex, id } = submissionParams(params);
    const mark = await readJson<Mark>(req);
    const problem = markProblem(mark);
    if (problem) throw new HttpError(400, `סימון לא תקין: ${problem}`);
    if (mark.id !== params.markId) throw new HttpError(400, 'מזהה הסימון אינו תואם לכתובת');
    const file = upsertMark(ex, id, mark);
    marksChanged(ex, id);
    sendJson(res, 200, { marks: file.marks });
  });

  // The annotated PDF for the student: written under results/<ex>/annotated/, downloaded through /files/results/.
  router.add('POST', '/api/exercises/:ex/submissions/:id/annotated', async (_req, res, params) => {
    const { ex, id } = submissionParams(params);
    if (lockedBy(ex)) throw EXERCISE_BUSY;
    const file = await exportAnnotated(ex, id);
    sendJson(res, 200, { file: path.relative(resultsDir(ex), file).split(path.sep).join('/') });
  });

  router.add('DELETE', '/api/exercises/:ex/submissions/:id/marks/:markId', (_req, res, params) => {
    const { ex, id } = submissionParams(params);
    const file = deleteMark(ex, id, params.markId);
    marksChanged(ex, id);
    sendJson(res, 200, { marks: file.marks });
  });
}
