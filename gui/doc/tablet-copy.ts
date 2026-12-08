// The copy handwritten on the tablet (annotations/<id>.tablet.pdf), however it came back: pulled over adb, or shared
// from Samsung Notes to the tablet app. It becomes the document view's background layer and the export's base.
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../grader/files';
import { tabletCopyFile } from '../../grader/paths';
import { HttpError } from '../http';
import { readablePages } from './doc-info';
import { loadMarks, setTablet } from './marks';

/** A temp file next to `file` (same folder, so a rename moves it in place). */
export function tempNear(file: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return `${file}.${process.pid}-${Date.now()}.tmp`;
}

/**
 * Makes `temp` (written by `tempNear(tabletCopyFile(ex, id))`) the submission's tablet copy and records when, with its
 * hash. A file poppler can't read is refused (400): the temp file is removed and the copy before it stays.
 */
export async function storeTabletCopy(ex: string, id: string, temp: string): Promise<{ pulledAt: string }> {
  const file = tabletCopyFile(ex, id);
  try {
    if (!(await readablePages(temp))) throw new HttpError(400, 'הקובץ מהטאבלט אינו PDF תקין');
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  const pulledAt = new Date().toISOString();
  const { tablet } = loadMarks(ex, id);
  setTablet(ex, id, { pushedAt: tablet?.pushedAt ?? pulledAt, pulledAt, sha256: sha256(fs.readFileSync(file)) });
  return { pulledAt };
}
