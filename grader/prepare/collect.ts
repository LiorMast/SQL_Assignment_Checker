import fs from 'node:fs';
import path from 'node:path';
import { manualDir, submissionsDir } from '../paths';
import { JUNK } from './unpack';

export interface RawEntry {
  /** Moodle participant ID, or 'm' + the 9 digits of a manual student ID. */
  id: string;
  dept?: string;
  uploaderName?: string;
  dir: string;
  manual: boolean;
}

/** A folder of Moodle's "Download all submissions": <Full name>_<participantId>_assignsubmission_<file|onlinetext>. */
export const MOODLE_FOLDER = /^(.*)_(\d+)_assignsubmission_(file|onlinetext)$/;
const subdirs = (dir: string) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && !JUNK.has(e.name.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name))
    : [];

/**
 * The folders to prepare: exercises/<ex>/הגשות/<dept>/<name>_<id>_assignsubmission_<file|onlinetext>, with
 * manual-submissions/<ex>/<id>/ replacing the Moodle entry of that participant ID, and a 9-digit folder adding
 * an entry 'm<digits>'. Problems are appended to `warnings`.
 */
export function collect(ex: string, warnings: string[] = []): RawEntry[] {
  const entries: RawEntry[] = [];
  const root = submissionsDir(ex);
  const add = (dept: string | undefined, e: fs.Dirent) => {
    const m = MOODLE_FOLDER.exec(e.name);
    if (!m) warnings.push(`${e.name}: not a Moodle submission folder, ignored`);
    else entries.push({ id: m[2], dept, uploaderName: m[1], dir: path.join(root, ...(dept ? [dept] : []), e.name), manual: false });
  };
  for (const d of subdirs(root)) {
    if (MOODLE_FOLDER.test(d.name)) add(undefined, d);
    else for (const e of subdirs(path.join(root, d.name))) add(d.name, e);
  }
  const manualRoot = manualDir(ex);
  for (const e of fs.existsSync(manualRoot) ? fs.readdirSync(manualRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)) : []) {
    if (e.name.startsWith('.') || e.name === 'pairs.json' || e.name === 'grade-edits.json' || e.name === 'annotations') continue;
    if (!e.isDirectory() || !/^\d+$/.test(e.name)) {
      warnings.push(`manual-submissions/${ex}/${e.name}: ignored (expected a folder named after a participant ID or a 9-digit ID number)`);
      continue;
    }
    const dir = path.join(manualRoot, e.name);
    if (e.name.length === 9) {
      entries.push({ id: `m${e.name}`, dir, manual: true });
      continue;
    }
    const replaced = entries.filter((x) => x.id === e.name && !x.manual);
    if (replaced.length) warnings.push(`${e.name}: using the manual submission instead of the Moodle one`);
    const rest = entries.filter((x) => x.id !== e.name || x.manual);
    entries.length = 0;
    entries.push(...rest, { id: e.name, dept: replaced[0]?.dept, uploaderName: replaced[0]?.uploaderName, dir, manual: true });
  }
  return entries.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}
