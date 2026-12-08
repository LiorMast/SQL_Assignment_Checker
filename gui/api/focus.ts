import type { EventHub } from '../events';
import { exerciseParam, HttpError, readJson, sendJson, type Router } from '../http';
import { loadAutomaticResults } from '../rebuild';
import type { Focus } from '../shared/focus';

/**
 * The group open on the PC, kept in memory: the PC announces it (PUT), every page hears it as a 'focus' event, and the
 * tablet app asks for it (GET) when it starts or reconnects.
 */
export function registerFocusApi(router: Router, hub: EventHub): void {
  let focus: Focus | null = null;

  router.add('GET', '/api/focus', (_req, res) => {
    sendJson(res, 200, { focus });
  });

  router.add('PUT', '/api/focus', async (req, res) => {
    const body = await readJson<{ exercise?: unknown; group?: unknown }>(req);
    if (!body || typeof body !== 'object' || typeof body.exercise !== 'string' || typeof body.group !== 'string') {
      throw new HttpError(400, 'גוף הבקשה אינו תקין');
    }
    const exercise = exerciseParam(body.exercise);
    const group = body.group;
    if (!loadAutomaticResults(exercise).some((r) => (r.group ?? r.id) === group)) throw new HttpError(404, 'אין קבוצה כזו');
    focus = { exercise, group, at: new Date().toISOString() };
    hub.broadcast({ type: 'focus', exercise, group });
    sendJson(res, 200, { focus });
  });
}
