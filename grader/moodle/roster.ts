import fs from 'node:fs';
import path from 'node:path';
import { moodleDir } from '../paths';
import { parseWorksheet, type RosterStudent } from './worksheet';

export type { RosterStudent };

export interface Roster {
  students: RosterStudent[];
  byParticipant: Map<string, RosterStudent>;
}

/** Reads every exercises/<ex>/moodle/*.csv; dept = the file's base name. A missing folder gives an empty roster. */
export function loadRoster(ex: string): Roster {
  const dir = moodleDir(ex);
  const students: RosterStudent[] = [];
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.csv')).sort()) {
      students.push(...parseWorksheet(fs.readFileSync(path.join(dir, f), 'utf8'), path.basename(f, path.extname(f))));
    }
  }
  return { students, byParticipant: new Map(students.map((s) => [s.participantId, s])) };
}

/** True only when Moodle's status reports a late submission (not a not-submitted row that is overdue). */
export const isLate = (r: RosterStudent): boolean => /מאוחר|\blate\b/i.test(r.status ?? '');
