import fs from 'node:fs';
import path from 'node:path';
import { exercises } from '../../exercises/registry';
import { sha256 } from '../../grader/files';
import { readExcelChanges } from '../../grader/excel-import';
import { changesToEdits, isEmptyChanges, type SheetChanges } from '../../grader/sheet-changes';
import { lockedBy } from '../../grader/lock';
import { editsProblem, loadEdits, saveEdits, type GradeEdits } from '../../grader/edits';
import { coursesOf } from '../../grader/courses';
import { loadManifest } from '../../grader/manifest';
import { staleIds } from '../../grader/moodle/result-members';
import { GRADES_HASH_FILE, type OutputReport } from '../../grader/output';
import { resultsDir } from '../../grader/paths';
import { mergeEditsPatch, type EditsPatch } from '../shared/edits-patch';
import type { EventHub } from '../events';
import { serveFile } from '../files';
import { EXERCISE_BUSY as BUSY, exerciseParam, HttpError, readJson, sendJson, type Router } from '../http';
import { loadAutomaticResults, type Rebuilder } from '../rebuild';

/** Writing over grades.xlsx while Excel has it open (`~$grades.xlsx`) would fail or be lost when Excel saves. */
function refuseWhileOpen(key: string): void {
  if (fs.existsSync(path.join(resultsDir(key), '~$grades.xlsx'))) throw new HttpError(409, 'grades.xlsx פתוח ב-Excel. סגרו אותו ונסו שוב.');
}

function exerciseOf(key: string) {
  const info = exercises[exerciseParam(key)];
  if (!info) throw new HttpError(404, 'אין תרגיל כזה');
  return info;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const emptyEdits = (): GradeEdits => ({ version: 1 });

function currentEdits(key: string): GradeEdits {
  try {
    return loadEdits(key) ?? emptyEdits();
  } catch {
    throw new HttpError(500, 'קובץ העריכות הידניות פגום');
  }
}

/** Excel state of grades.xlsx: open in Excel, and (only when its hash differs from the last one written) what was changed there. */
async function excelState(key: string, automatic: ReturnType<typeof loadAutomaticResults>, edits: GradeEdits): Promise<{ open: boolean; changes: SheetChanges | null }> {
  const dir = resultsDir(key);
  const file = path.join(dir, 'grades.xlsx');
  const open = fs.existsSync(path.join(dir, '~$grades.xlsx'));
  if (!fs.existsSync(file)) return { open, changes: null };
  const hashFile = path.join(dir, GRADES_HASH_FILE);
  const known = fs.existsSync(hashFile) ? fs.readFileSync(hashFile, 'utf8').trim() : undefined;
  if (known === sha256(fs.readFileSync(file))) return { open, changes: null };
  try {
    const changes = await readExcelChanges(file, exercises[key], automatic, edits);
    return { open, changes: isEmptyChanges(changes) && !changes.warnings.length ? null : changes };
  } catch {
    return { open, changes: { groups: [], comments: [], warnings: ['לא ניתן לקרוא את grades.xlsx'] } };
  }
}

/** The grades tab's API: load, save per-group patches, rebuild, import Excel changes, the workbook download. */
export function registerGradesApi(router: Router, hub: EventHub, rebuilder: Rebuilder): void {
  router.add('GET', '/api/exercises/:ex/grades', async (_req, res, params) => {
    const info = exerciseOf(params.ex);
    const results = loadAutomaticResults(info.key);
    const edits = currentEdits(info.key);
    const manifest = loadManifest(info.key);
    const base = {
      meta: { exercise: info.key, title: info.title, sheetName: info.sheetName, gradeHeader: info.gradeHeader, commentsVersion: String(info.commentsVersion) },
      comments: info.comments,
      results,
      stale: staleIds(manifest, results),
      courses: coursesOf(manifest),
    };
    sendJson(res, 200, { base, edits, excel: await excelState(info.key, results, edits) });
  });

  router.add('PATCH', '/api/exercises/:ex/edits', async (req, res, params) => {
    const info = exerciseOf(params.ex);
    const body = await readJson<{ patch?: unknown; base?: unknown }>(req);
    if (!isObject(body) || !isObject(body.patch) || !isObject(body.base)) throw new HttpError(400, 'גוף הבקשה אינו תקין');
    const merged = mergeEditsPatch(currentEdits(info.key), body.patch as EditsPatch, body.base as EditsPatch);
    if ('conflicts' in merged) {
      sendJson(res, 409, { conflicts: merged.conflicts });
      return;
    }
    // Only a content problem is the caller's (400); disk errors are internal (500, logged).
    if (editsProblem(merged.edits)) throw new HttpError(400, 'העריכה אינה תקינה');
    saveEdits(info.key, merged.edits);
    sendJson(res, 200, { ok: true });
    hub.broadcast({ type: 'changed', what: 'edits', exercise: info.key });
    rebuilder.schedule(info.key);
  });

  const summary = (report: OutputReport | 'busy') => {
    if (report === 'busy') throw BUSY;
    return { failed: report.failed.map((f) => f.split(':')[0]), ...(report.excelBlocked ? { excelBlocked: report.excelBlocked } : {}) };
  };

  router.add('POST', '/api/exercises/:ex/excel-import', async (_req, res, params) => {
    const info = exerciseOf(params.ex);
    await rebuilder.settled(info.key);
    if (lockedBy(info.key)) throw BUSY;
    refuseWhileOpen(info.key);
    const results = loadAutomaticResults(info.key);
    const edits = currentEdits(info.key);
    const state = await excelState(info.key, results, edits);
    if (state.changes && (state.changes.groups.length || state.changes.comments.length)) {
      let imported: GradeEdits;
      try {
        imported = changesToEdits(state.changes, edits, results);
      } catch {
        throw new HttpError(400, 'השינויים מאקסל אינם תקינים');
      }
      saveEdits(info.key, imported);
      hub.broadcast({ type: 'changed', what: 'edits', exercise: info.key });
    }
    const report = await rebuilder.runNow(info.key, { overwriteExcel: true });
    if (report === 'busy') {
      rebuilder.schedule(info.key);
      throw new HttpError(409, 'השינויים מאקסל נשמרו, והדוחות יתעדכנו כשהתרגיל יתפנה. אם grades.xlsx עדיין ייחסם, ייבאו שוב.');
    }
    sendJson(res, 200, summary(report));
  });

  router.add('POST', '/api/exercises/:ex/rebuild', async (req, res, params) => {
    const info = exerciseOf(params.ex);
    const body = await readJson<{ overwriteExcel?: unknown }>(req);
    const overwriteExcel = isObject(body) && body.overwriteExcel === true;
    if (overwriteExcel) refuseWhileOpen(info.key);
    sendJson(res, 200, summary(await rebuilder.runNow(info.key, { overwriteExcel })));
  });

  router.add('GET', '/api/exercises/:ex/grades.xlsx', (_req, res, params) => {
    const info = exerciseOf(params.ex);
    serveFile(res, path.join(resultsDir(info.key), 'grades.xlsx'), { download: 'grades.xlsx' });
  });
}
