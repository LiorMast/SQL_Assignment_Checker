import { moodleEntries } from '../../grader/moodle/entries';
import { loadRoster } from '../../grader/moodle/roster';
import { exerciseParam, sendJson, type Router } from '../http';

/** The Moodle page's data and the roster names the members editor offers. Both only read: nothing here contacts Moodle. */
export function registerMoodleApi(router: Router): void {
  router.add('GET', '/api/exercises/:ex/moodle', (_req, res, params) => sendJson(res, 200, moodleEntries(exerciseParam(params.ex))));
  router.add('GET', '/api/exercises/:ex/roster', (_req, res, params) => {
    const students = loadRoster(exerciseParam(params.ex)).students.map(({ participantId, name, dept }) => ({ participantId, name, dept }));
    sendJson(res, 200, { students });
  });
}
