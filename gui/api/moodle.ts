import { loadDryRun } from '../../grader/moodle/dry-run';
import { moodleEntries, type MoodleEntries } from '../../grader/moodle/entries';
import { loadLog, loadPlan } from '../../grader/moodle/publish';
import { loadRoster, rosterName } from '../../grader/moodle/roster';
import { exerciseParam, HttpError, sendJson, type Router } from '../http';

/** The local Moodle mirror as a page may link to it: its address for the device asking, and its teacher login. */
export interface MirrorLink {
  url: string;
  username: string;
  password: string;
}

/**
 * The Moodle page's data, the publish plan and the roster names the members editor offers. All only read: nothing
 * here contacts Moodle. `mirror(host)`: the local mirror for a request with this Host header, null when there is none.
 */
export function registerMoodleApi(router: Router, deps: { mirror(host: string | undefined): MirrorLink | null }): void {
  router.add('GET', '/api/exercises/:ex/moodle', (_req, res, params) => {
    const ex = exerciseParam(params.ex);
    let entries: MoodleEntries;
    try {
      entries = moodleEntries(ex);
    } catch (error) {
      // A list with every student "not graded" would be wrong data to type into Moodle: the page says what is wrong.
      console.error(`the Moodle list of ${ex} failed:`, error);
      throw new HttpError(500, 'קובצי התרגיל פגומים (results.json, manifest.json או grade-edits.json), ולכן אי אפשר להציג את הרשימה');
    }
    sendJson(res, 200, entries);
  });
  // The latest publish preview and, once published, its log; its dry run's report (results/<ex>/moodle-publish/), with
  // the local mirror its links go to.
  router.add('GET', '/api/exercises/:ex/moodle/plan', (req, res, params) => {
    const ex = exerciseParam(params.ex);
    const plan = loadPlan(ex);
    const dryRun = (plan && loadDryRun(ex, plan.id)) ?? null;
    sendJson(res, 200, { plan: plan ?? null, log: (plan && loadLog(ex, plan.id)) ?? null, dryRun, mirror: dryRun ? deps.mirror(req.headers.host) : null });
  });
  router.add('GET', '/api/exercises/:ex/roster', (_req, res, params) => {
    sendJson(res, 200, { students: loadRoster(exerciseParam(params.ex)).students.map(rosterName) });
  });
}
