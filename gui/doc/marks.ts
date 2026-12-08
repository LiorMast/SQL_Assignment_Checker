// A submission's marks file (manual-submissions/<ex>/annotations/<id>.json): the grader's pins, boxes and ink on its
// pages, and the tablet round trip's state. Each change reads, changes and writes the file in one synchronous step, so
// two requests (two devices) never overwrite each other's marks.
import fs from 'node:fs';
import { writeFileAtomic } from '../../grader/files';
import { marksFile } from '../../grader/paths';
import { HttpError } from '../http';
import { markProblem, type Mark, type MarksFile, type TabletState } from '../shared/doc';

const CORRUPT = 'קובץ הסימונים פגום';

/** The submission's marks; an empty file when there are none. A file that can't be read is a 500. */
export function loadMarks(ex: string, id: string): MarksFile {
  const file = marksFile(ex, id);
  if (!fs.existsSync(file)) return { version: 1, marks: [] };
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new HttpError(500, CORRUPT);
  }
  const d = data as Partial<MarksFile> | null;
  if (!d || d.version !== 1 || !Array.isArray(d.marks) || d.marks.some((m) => markProblem(m) !== undefined)) throw new HttpError(500, CORRUPT);
  return d as MarksFile;
}

function change(ex: string, id: string, edit: (file: MarksFile) => void): MarksFile {
  const file = loadMarks(ex, id);
  edit(file);
  if (!file.tablet) delete file.tablet;
  writeFileAtomic(marksFile(ex, id), `${JSON.stringify(file, null, 2)}\n`);
  return file;
}

/** Adds the mark, or replaces the one with its id (in place, so the drawing order stays). */
export function upsertMark(ex: string, id: string, mark: Mark): MarksFile {
  return change(ex, id, (file) => {
    const at = file.marks.findIndex((m) => m.id === mark.id);
    if (at >= 0) file.marks[at] = mark;
    else file.marks.push(mark);
  });
}

export function deleteMark(ex: string, id: string, markId: string): MarksFile {
  return change(ex, id, (file) => {
    file.marks = file.marks.filter((m) => m.id !== markId);
  });
}

/** Sets (or, with undefined, clears) the tablet round trip's state. */
export function setTablet(ex: string, id: string, tablet: TabletState | undefined): MarksFile {
  return change(ex, id, (file) => {
    file.tablet = tablet;
  });
}
