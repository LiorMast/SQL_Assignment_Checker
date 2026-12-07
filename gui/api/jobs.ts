import { JOB_KINDS, type JobOptions, type JobRunner } from '../jobs';
import { HttpError, readJson, sendJson, type Router } from '../http';
import type { JobKind } from '../events';

/** `POST /api/jobs` starts a step, `GET /api/jobs[/:id]` lists them with their output, `POST /api/jobs/:id/stop` stops one. */
export function registerJobsApi(router: Router, runner: JobRunner): void {
  router.add('POST', '/api/jobs', async (req, res) => {
    const body = await readJson<{ kind?: unknown; exercise?: unknown; options?: unknown }>(req);
    if (!body || typeof body !== 'object') throw new HttpError(400, 'גוף הבקשה אינו תקין');
    if (typeof body.kind !== 'string' || !JOB_KINDS.includes(body.kind as JobKind)) throw new HttpError(400, 'סוג פעולה לא מוכר');
    if (body.exercise !== undefined && typeof body.exercise !== 'string') throw new HttpError(400, 'שם תרגיל לא תקין');
    const options = body.options && typeof body.options === 'object' && !Array.isArray(body.options) ? (body.options as JobOptions) : {};
    sendJson(res, 202, runner.start(body.kind as JobKind, body.exercise, options));
  });
  router.add('GET', '/api/jobs', (_req, res) => sendJson(res, 200, { jobs: runner.list() }));
  router.add('GET', '/api/jobs/:id', (_req, res, { id }) => sendJson(res, 200, runner.get(id)));
  router.add('POST', '/api/jobs/:id/stop', (_req, res, { id }) => {
    runner.stop(id);
    sendJson(res, 200, runner.get(id));
  });
}
