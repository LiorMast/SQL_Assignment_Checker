// The tablet round trip: send a submission's clean PDF to Samsung Notes, pull the handwritten copy back (it becomes
// the background layer and the export's base), or drop it.
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../grader/files';
import { tabletCopyFile } from '../../grader/paths';
import { layerPdf } from '../doc/doc-info';
import { loadMarks, setTablet } from '../doc/marks';
import { pdfPages } from '../doc/render';
import type { EventHub } from '../events';
import { HttpError, sendJson, type Router } from '../http';
import { deviceState, findSaved, pull, pushAndOpen } from '../tablet';
import { submissionParams } from './doc';

export function registerTabletApi(router: Router, hub: EventHub): void {
  const changed = (ex: string, id: string) => hub.broadcast({ type: 'changed', what: 'marks', exercise: ex, id });

  router.add('GET', '/api/tablet', async (_req, res) => {
    sendJson(res, 200, await deviceState());
  });

  router.add('POST', '/api/exercises/:ex/submissions/:id/tablet/push', async (_req, res, params) => {
    const { ex, id } = submissionParams(params);
    const pdf = layerPdf(ex, id, 'main');
    if (!pdf) throw new HttpError(404, 'אין קובץ PDF להגשה זו');
    const sent = await pushAndOpen(ex, id, pdf);
    // A copy pulled earlier stays until the next pull.
    setTablet(ex, id, { ...loadMarks(ex, id).tablet, pushedAt: sent.pushedAt });
    changed(ex, id);
    sendJson(res, 200, { opened: sent.opened, path: sent.path });
  });

  router.add('POST', '/api/exercises/:ex/submissions/:id/tablet/pull', async (_req, res, params) => {
    const { ex, id } = submissionParams(params);
    const { tablet } = loadMarks(ex, id);
    if (!tablet?.pushedAt) throw new HttpError(409, 'ההגשה עוד לא נשלחה לטאבלט');
    const remote = await findSaved(ex, id, new Date(tablet.pushedAt));
    if (!remote) throw new HttpError(404, 'לא נמצא בטאבלט קובץ שנשמר אחרי השליחה');
    const file = tabletCopyFile(ex, id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}-${Date.now()}.tmp`;
    try {
      await pull(remote, temp);
      try {
        await pdfPages(temp);
      } catch {
        throw new HttpError(400, 'הקובץ מהטאבלט אינו PDF תקין');
      }
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    const pulledAt = new Date().toISOString();
    setTablet(ex, id, { pushedAt: tablet.pushedAt, pulledAt, sha256: sha256(fs.readFileSync(file)) });
    changed(ex, id);
    sendJson(res, 200, { pulledAt, from: remote });
  });

  router.add('DELETE', '/api/exercises/:ex/submissions/:id/tablet', (_req, res, params) => {
    const { ex, id } = submissionParams(params);
    fs.rmSync(tabletCopyFile(ex, id), { force: true });
    const { tablet } = loadMarks(ex, id);
    setTablet(ex, id, tablet ? { pushedAt: tablet.pushedAt } : undefined);
    changed(ex, id);
    sendJson(res, 200, {});
  });
}
