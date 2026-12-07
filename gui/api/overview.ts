import fs from 'node:fs';
import path from 'node:path';
import { resultsDir } from '../../grader/paths';
import { EventHub } from '../events';
import { exerciseParam, sendJson, type Router } from '../http';
import { overview } from '../status';

/** The generated files the reports tab lists, relative to results/<ex>/. */
const REPORT_FILES = ['summary.html', 'grades.xlsx', 'playwright-report/index.html'];

/** `GET /api/overview`, `/api/exercises/:ex/reports` and `GET /api/events` (the change stream). */
export function registerOverviewApi(router: Router, hub: EventHub): void {
  router.add('GET', '/api/overview', (_req, res) => sendJson(res, 200, { exercises: overview() }));
  router.add('GET', '/api/exercises/:ex/reports', (_req, res, params) => {
    const dir = resultsDir(exerciseParam(params.ex));
    const files = REPORT_FILES.flatMap((name) => {
      try {
        const stat = fs.statSync(path.join(dir, name));
        return stat.isFile() ? [{ name, mtime: stat.mtimeMs }] : [];
      } catch {
        return [];
      }
    });
    sendJson(res, 200, { files });
  });
  router.add('GET', '/api/events', (_req, res) => hub.connect(res));
}
