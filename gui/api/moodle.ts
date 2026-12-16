import { loadDryRun } from '../../grader/moodle/dry-run';
import { moodleEntries, type MoodleEntries } from '../../grader/moodle/entries';
import { loadLog, loadPlan } from '../../grader/moodle/publish';
import { loadRoster, rosterName } from '../../grader/moodle/roster';
import { exerciseParam, HttpError, sendJson, type Router } from '../http';

/** The Moodle page's data, the publish plan and the roster names the members editor offers. All only read: nothing here contacts Moodle. */
export function registerMoodleApi(router: Router): void {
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
  // The latest publish preview and, once published, its log; its dry run's report (results/<ex>/moodle-publish/).
  router.add('GET', '/api/exercises/:ex/moodle/plan', (_req, res, params) => {
    const ex = exerciseParam(params.ex);
    const plan = loadPlan(ex);
    sendJson(res, 200, { plan: plan ?? null, log: (plan && loadLog(ex, plan.id)) ?? null, dryRun: (plan && loadDryRun(ex, plan.id)) ?? null });
  });
  router.add('GET', '/api/exercises/:ex/roster', (_req, res, params) => {
    sendJson(res, 200, { students: loadRoster(exerciseParam(params.ex)).students.map(rosterName) });
  });
}
