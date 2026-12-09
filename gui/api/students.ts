import { loadStudents, type StudentsOverview } from '../../grader/students';
import { HttpError, sendJson, type Router } from '../http';

/** The students page's data: every exercise's groups and their problems. Read only. */
export function registerStudentsApi(router: Router): void {
  router.add('GET', '/api/students', (_req, res) => {
    let overview: StudentsOverview;
    try {
      overview = loadStudents();
    } catch (error) {
      console.error('the students overview failed:', error);
      throw new HttpError(500, 'קובצי ההגשות פגומים (manifest.json או extract.json), ולכן אי אפשר להציג את רשימת הסטודנטים');
    }
    sendJson(res, 200, overview);
  });
}
