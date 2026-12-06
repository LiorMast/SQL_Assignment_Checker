export interface RosterStudent {
  participantId: string;
  name: string;
  email?: string;
  dept: string;
  status?: string;
  /** ISO 8601 with the Asia/Jerusalem offset. */
  submittedAt?: string;
}

/** RFC 4180 reader: quoted fields with commas, doubled quotes and newlines; strips a BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

const COLUMNS = {
  id: ['Identifier', 'מזהה'],
  name: ['Full name', 'שם מלא'],
  email: ['Email address', 'כתובת דואר אלקטרוני'],
  status: ['Status', 'מצב'],
  submitted: ['Last modified (submission)', 'עדכון אחרון (הגשה)'],
};

const MONTHS = [
  ['january', 'ינואר'], ['february', 'פברואר'], ['march', 'מרץ'], ['april', 'אפריל'],
  ['may', 'מאי'], ['june', 'יוני'], ['july', 'יולי'], ['august', 'אוגוסט'],
  ['september', 'ספטמבר'], ['october', 'אוקטובר'], ['november', 'נובמבר'], ['december', 'דצמבר'],
];

const jerusalem = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** Offset in hours (+2 or +3) that Asia/Jerusalem has at the given wall-clock time. */
function jerusalemOffset(y: number, mo: number, d: number, h: number, mi: number): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  for (const off of [2, 3]) {
    const p = Object.fromEntries(jerusalem.formatToParts(new Date(wall - off * 3600_000)).map((x) => [x.type, x.value]));
    if (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) === wall) return off;
  }
  return 2;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "יום ראשון, 29 נובמבר 2026, 7:46 PM" / "Sunday, 29 November 2026, 11:58 PM" -> ISO with offset; "-" or unknown -> undefined. */
export function parseMoodleDate(s: string): string | undefined {
  const m = s.trim().match(/(\d{1,2})\s+(\S+)\s+(\d{4}),?\s+(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!m) return undefined;
  const mo = MONTHS.findIndex((names) => names.includes(m[2].toLowerCase())) + 1;
  if (!mo) return undefined;
  let h = +m[4];
  const ap = m[6]?.toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  const [d, y, mi] = [+m[1], +m[3], +m[5]];
  const off = jerusalemOffset(y, mo, d, h, mi);
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:00+${pad(off)}:00`;
}

export function parseWorksheet(csv: string, dept: string): RosterStudent[] {
  const [header, ...rows] = parseCsv(csv);
  if (!header) return [];
  const heads = header.map((h) => h.trim());
  const col = (names: string[], fallback = -1) => {
    const i = heads.findIndex((h) => names.includes(h));
    return i >= 0 ? i : fallback;
  };
  const idCol = col(COLUMNS.id, 0);
  const nameCol = col(COLUMNS.name, 1);
  const [emailCol, statusCol, submittedCol] = [col(COLUMNS.email), col(COLUMNS.status), col(COLUMNS.submitted)];
  const students: RosterStudent[] = [];
  for (const r of rows) {
    const participantId = (r[idCol] ?? '').replace(/\D/g, '');
    if (!participantId) continue;
    const cell = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
    const s: RosterStudent = { participantId, name: cell(nameCol), dept };
    if (cell(emailCol)) s.email = cell(emailCol);
    if (cell(statusCol)) s.status = cell(statusCol);
    const at = parseMoodleDate(cell(submittedCol));
    if (at) s.submittedAt = at;
    students.push(s);
  }
  return students;
}
