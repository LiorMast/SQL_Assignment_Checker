// The tablet round trip: send a submission's clean PDF to Samsung Notes, pull the handwritten copy back (it becomes
// the background layer and the export's base), or drop it.
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../grader/files';
import { tabletCopyFile } from '../../grader/paths';
import { basePdf, readablePages } from '../doc/doc-info';
import { loadMarks, setTablet } from '../doc/marks';
import type { EventHub } from '../events';
import { HttpError, sendJson, type Router } from '../http';
import type { TabletState } from '../shared/doc';
import { CA_REMOTE, deviceState, findSaved, pull, pushAndOpen, pushFile } from '../tablet';
import { caFile, NO_CA } from '../tls';
import { submissionParams } from './doc';

/** A temp file next to the tablet copy (same folder, so a rename moves it in place). */
const tempNear = (file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return `${file}.${process.pid}-${Date.now()}.tmp`;
};

/** Samsung Notes saved over the pushed file since the push, and that save is not the copy pulled last (by content). */
async function unpulledSave(ex: string, id: string, tablet: TabletState): Promise<boolean> {
  const remote = await findSaved(ex, id, new Date(tablet.pushedAt));
  if (!remote) return false;
  if (!tablet.sha256) return true;
  const temp = tempNear(tabletCopyFile(ex, id));
  try {
    await pull(remote, temp);
    return sha256(fs.readFileSync(temp)) !== tablet.sha256;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function registerTabletApi(router: Router, hub: EventHub): void {
  const changed = (ex: string, id: string) => hub.broadcast({ type: 'changed', what: 'marks', exercise: ex, id });

  router.add('GET', '/api/tablet', async (_req, res) => {
    sendJson(res, 200, await deviceState());
  });

  // The local CA to the tablet's Download folder, for its one-time install.
  router.add('POST', '/api/tablet/ca', async (_req, res) => {
    if (!fs.existsSync(caFile())) throw new HttpError(404, NO_CA);
    await pushFile(caFile(), CA_REMOTE);
    sendJson(res, 200, { path: CA_REMOTE });
  });

  router.add('POST', '/api/exercises/:ex/submissions/:id/tablet/push', async (_req, res, params) => {
    const { ex, id } = submissionParams(params);
    // The clean main.pdf; once a copy was pulled, that copy, so the next round of handwriting adds to the first.
    const base = basePdf(ex, id);
    if (!base || !(await readablePages(base.file))) throw new HttpError(404, 'אין קובץ PDF להגשה זו');
    // Pushing writes over the file Samsung Notes saves to: never over handwriting that wasn't pulled.
    const { tablet } = loadMarks(ex, id);
    if (tablet?.pushedAt && (await unpulledSave(ex, id, tablet))) throw new HttpError(409, 'בטאבלט יש עותק עם כתב יד שעוד לא נמשך – יש למשוך אותו קודם');
    const sent = await pushAndOpen(ex, id, base.file);
    setTablet(ex, id, { ...tablet, pushedAt: sent.pushedAt });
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
    const temp = tempNear(file);
    try {
      await pull(remote, temp);
      if (!(await readablePages(temp))) throw new HttpError(400, 'הקובץ מהטאבלט אינו PDF תקין');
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
