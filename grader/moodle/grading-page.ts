import type { MoodleClient } from './client';
import { attrs, tags, text } from './html';

/**
 * Reads an assignment's grading page (Moodle 4.5, `view.php?id=<cmid>&action=grading`) with quick grading on: each
 * row's user, name, current grade and feedback, and the quick-grading form's own fields. Pages are read through the
 * paging bar's own links; nothing is sent that changes a preference (no perpage, filter, sort or quickgrading param).
 */

/** One student's row. */
export interface GradingRow {
  userid: number;
  /** The full name as the row shows it: the same text as the worksheet's "שם מלא". */
  name: string;
  /** `grademodified_<uid>`, posted back as read: Moodle refuses the save if the grade changed since. */
  modified: string;
  /** `gradeattempt_<uid>`, posted back as read. */
  attempt: string;
  /** The grade as the quick-grading field shows it ("85.00"), '' when there is none. */
  grade: string;
  /** The feedback comment exactly as Moodle stores it (HTML), '' when there is none. */
  comments: string;
  /** The names of the row's feedback files. */
  feedbackFiles: string[];
}

export interface GradingPage {
  /** The quick-grading form's hidden fields (id, action, lastpage, sesskey, _qf__…); undefined when quick grading is off. */
  form?: Record<string, string>;
  rows: GradingRow[];
  /** The page numbers (0-based) the paging bar links to. */
  pages: number[];
  /** Whether the "Notify students" box next to the save button starts checked. */
  notifyChecked: boolean;
}

const ROW = /<tr\b[^>]*\bid="mod_assign_grading-\d+_r\d+"[^>]*>/g;

function parseRow(html: string): GradingRow | undefined {
  const inputs = tags(html, 'input');
  const select = inputs.find((i) => /^grademodified_\d+$/.test(i.name ?? ''));
  if (!select) return undefined;
  const userid = Number(select.name.slice('grademodified_'.length));
  const value = (name: string) => inputs.find((i) => i.name === name)?.value ?? '';
  const link = new RegExp(`<a\\b[^>]*href="[^"]*/user/view\\.php\\?id=${userid}\\b[^"]*"[^>]*>([\\s\\S]*?)</a>`).exec(html);
  const name = link ? text(link[1].replace(/<span\b[^>]*\buserinitials\b[^>]*>[\s\S]*?<\/span>/g, '')) : '';
  const comments = new RegExp(`<textarea\\b[^>]*\\bname="quickgrade_comments_${userid}"[^>]*>([\\s\\S]*?)</textarea>`).exec(html)?.[1] ?? '';
  const feedbackFiles = [...html.matchAll(/href="[^"]*\/assignfeedback_file\/feedback_files\/\d+\/([^"?]+)/g)].map((m) => decodeURIComponent(m[1]).split('/').pop()!);
  return { userid, name, modified: value(select.name), attempt: value(`gradeattempt_${userid}`), grade: value(`quickgrade_${userid}`), comments, feedbackFiles };
}

/** The quick-grading form's hidden fields: the form whose hidden `action` is `quickgrade`. */
function parseForm(html: string): Record<string, string> | undefined {
  for (const m of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/div>/g)) {
    const hidden = tags(m[1], 'input').filter((i) => i.type === 'hidden' && i.name);
    if (hidden.some((i) => i.name === 'action' && i.value === 'quickgrade')) return Object.fromEntries(hidden.map((i) => [i.name, i.value ?? '']));
  }
  return undefined;
}

export function parseGradingPage(html: string): GradingPage {
  const starts = [...html.matchAll(ROW)].map((m) => m.index!);
  const rows = starts.map((start, i) => parseRow(html.slice(start, starts[i + 1] ?? html.indexOf('</table>', start)))).filter((r): r is GradingRow => !!r);
  const pages = new Set<number>();
  for (const nav of html.matchAll(/<nav\b[^>]*\bpagination\b[^>]*>([\s\S]*?)<\/nav>/g)) {
    for (const a of tags(nav[1], 'a')) {
      const page = /[?&]page=(\d+)/.exec(a.href ?? '');
      if (page && /[?&]action=grading\b/.test(a.href)) pages.add(Number(page[1]));
    }
  }
  const notify = tags(html, 'input').find((i) => i.type === 'checkbox' && i.name === 'sendstudentnotifications');
  return { form: parseForm(html), rows, pages: [...pages].sort((a, b) => a - b), notifyChecked: !!notify && 'checked' in notify };
}

export interface GradingTable {
  form: Record<string, string>;
  rows: GradingRow[];
  notifyChecked: boolean;
}

/** Every row of the assignment's grading table, page by page. Throws when quick grading is off. */
export async function readGradingTable(client: MoodleClient, cmid: number): Promise<GradingTable> {
  const url = (page: number) => `/mod/assign/view.php?action=grading&id=${cmid}${page ? `&page=${page}` : ''}`;
  const first = parseGradingPage((await client.get(url(0))).body.toString('utf8'));
  if (!first.form) throw new Error('quick grading is off: turn on "Quick grading" under the grading table in Moodle (a setting of yours, set once)');
  const rows = new Map(first.rows.map((r) => [r.userid, r]));
  const seen = new Set([0]);
  const queue = [...first.pages];
  for (let page = queue.shift(); page !== undefined; page = queue.shift()) {
    if (seen.has(page)) continue;
    seen.add(page);
    const next = parseGradingPage((await client.get(url(page))).body.toString('utf8'));
    for (const r of next.rows) if (!rows.has(r.userid)) rows.set(r.userid, r);
    queue.push(...next.pages);
  }
  return { form: first.form, rows: [...rows.values()], notifyChecked: first.notifyChecked };
}
