import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../files';
import { writeManifest } from '../manifest';
import { submissionsDir, manualDir, workDir } from '../paths';
import { loadRoster, isLate, type Roster } from '../moodle/roster';
import type { Submission } from '../types';
import { collect, type RawEntry } from './collect';
import { checkTools, convertToPdf, extractPdf } from './pdf';
import { classify, listFiles, unpack } from './unpack';

export interface PrepareReport {
  submissions: Submission[];
  /** Printed by the CLI (English). */
  warnings: string[];
}

export const NO_DOCUMENT = 'לא נמצא מסמך הגשה (PDF/Word)';
const WORD = /\.docx?$/i;
const CONCURRENCY = 3;
/** Student files live here, so they never collide with main.pdf, pages.json and images/. */
const FILES = 'files';

/** A submission whose folder is unpacked, before the PDF work. */
interface Unpacked {
  submission: Submission;
  /** The original main document (PDF or Word) and its hash. */
  main?: string;
  hash?: string;
}

/** Runs `fn` over `items` with at most `limit` in flight; results keep the order of `items`. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

const add = (list: string[] | undefined, value: string) => [...new Set([...(list ?? []), value])];

/** Unpacks the entry's folder(s) into .work/<ex>/<id>/files/ and picks the main document. Any failure becomes the submission's error. */
function unpackEntry(work: string, id: string, entries: RawEntry[]): Unpacked {
  const rootDir = path.join(work, id);
  const manual = entries.some((e) => e.manual);
  const submission: Submission = { id, source: manual ? 'manual' : 'moodle', dept: entries[0].dept, rootDir };
  if (manual) submission.manual = true;
  if (!id.startsWith('m')) submission.uploaders = [id];
  try {
    const filesDir = path.join(rootDir, FILES);
    for (const e of entries) unpack(e.dir, filesDir);
    submission.files = listFiles(filesDir).map((f) => `${FILES}/${f}`);
    const c = classify(submission.files, rootDir);
    if (!c.main) {
      submission.error = NO_DOCUMENT;
      submission.notes = add(submission.notes, 'NOT_PDF');
      return { submission };
    }
    const pdfs = submission.files.filter((f) => /\.pdf$/i.test(f) && !c.approvals.includes(f));
    if (pdfs.length > 1) submission.reviews = [...(submission.reviews ?? []), `נמצאו ${pdfs.length} קבצי PDF – נבחר הגדול ביותר (${c.main})`];
    return { submission, main: c.main, hash: sha256(fs.readFileSync(path.join(rootDir, c.main))) };
  } catch (error) {
    submission.error = 'לא ניתן לפתוח את ההגשה';
    submission.reviews = [...(submission.reviews ?? []), `${submission.error}: ${(error as Error).message}`];
    try {
      submission.files = listFiles(path.join(rootDir, FILES)).map((f) => `${FILES}/${f}`);
    } catch {
      /* nothing readable */
    }
    return { submission };
  }
}

/** Converts Word to PDF if needed, then writes main.pdf, pages.json and images/. Failures become `error` + a review reason. */
async function finish(u: Unpacked, roster: Roster): Promise<void> {
  const { submission: s } = u;
  if (u.main) {
    const rootDir = s.rootDir!;
    try {
      let pdf = path.join(rootDir, u.main);
      if (WORD.test(u.main)) {
        s.notes = add(s.notes, 'NOT_PDF');
        pdf = await convertToPdf(pdf, path.join(rootDir, '.convert'));
      }
      fs.copyFileSync(pdf, path.join(rootDir, 'main.pdf'));
      const pages = await extractPdf(path.join(rootDir, 'main.pdf'), rootDir);
      fs.writeFileSync(path.join(rootDir, 'pages.json'), JSON.stringify(pages, null, 2));
      s.mainPdf = 'main.pdf';
    } catch (error) {
      s.error = 'לא ניתן להמיר/לקרוא את מסמך ההגשה';
      s.reviews = [...(s.reviews ?? []), `${s.error}: ${(error as Error).message}`];
    } finally {
      fs.rmSync(path.join(rootDir, '.convert'), { recursive: true, force: true });
    }
  }
  if (s.manual) s.notes = add(s.notes, 'MANUAL');
  lateness(s, roster);
}

/** LATE when every uploader found in the worksheets is late; an uploader missing from the worksheets is a review reason. */
function lateness(s: Submission, roster: Roster): void {
  if (!roster.students.length) return;
  const rows = (s.uploaders ?? []).map((id) => ({ id, row: roster.byParticipant.get(id) }));
  for (const r of rows.filter((x) => !x.row)) s.reviews = [...(s.reviews ?? []), `משתתף ${r.id} לא נמצא בגיליונות Moodle – לא ניתן לבדוק איחור`];
  const found = rows.filter((x) => x.row);
  if (found.length && found.every((x) => isLate(x.row!))) s.notes = add(s.notes, 'LATE');
}

/**
 * Rebuilds .work/<ex>/: each Moodle folder (or the manual folder replacing it) is unpacked to <id>/, its main
 * document becomes main.pdf with per-page text (OCR where needed) in pages.json and the images in images/;
 * submissions with byte-identical main documents are merged. Writes manifest.json.
 */
export async function prepare(ex: string): Promise<PrepareReport> {
  await checkTools();
  const warnings: string[] = [];
  const entries = collect(ex, warnings);
  if (!entries.length && !fs.existsSync(submissionsDir(ex)) && !fs.existsSync(manualDir(ex))) throw new Error(`Submissions folder not found: ${submissionsDir(ex)}`);
  const work = workDir(ex);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const roster = loadRoster(ex);
  if (!roster.students.length) warnings.push(`no worksheets in exercises/${ex}/moodle: lateness is not checked`);

  const byId = new Map<string, RawEntry[]>();
  for (const e of entries) byId.set(e.id, [...(byId.get(e.id) ?? []), e]);
  const unpacked = await pool([...byId], CONCURRENCY, async ([id, list]) => unpackEntry(work, id, list));

  // Byte-identical main documents (two partners uploading the same file): keep the lowest ID.
  const kept: Unpacked[] = [];
  const byHash = new Map<string, Unpacked>();
  for (const u of unpacked) {
    const first = u.hash ? byHash.get(u.hash) : undefined;
    if (!first) {
      kept.push(u);
      if (u.hash) byHash.set(u.hash, u);
      continue;
    }
    first.submission.uploaders = [...new Set([...(first.submission.uploaders ?? []), ...(u.submission.uploaders ?? [])])];
    first.submission.notes = add(first.submission.notes, 'DUPLICATE_UPLOAD');
    fs.rmSync(u.submission.rootDir!, { recursive: true, force: true });
    warnings.push(`${u.submission.id}: same file as ${first.submission.id}, merged`);
  }

  await pool(kept, CONCURRENCY, (u) => finish(u, roster));
  const submissions = kept.map((u) => u.submission);
  for (const s of submissions) {
    if (s.error) warnings.push(`${s.id}: cannot be graded automatically (${s.error})`);
    for (const r of s.reviews ?? []) warnings.push(`${s.id}: ${r}`);
  }
  writeManifest(ex, submissions);
  return { submissions, warnings };
}
