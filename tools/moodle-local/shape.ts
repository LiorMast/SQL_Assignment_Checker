import { parseGradingPage } from '../../grader/moodle/grading-page';
import { tags, text } from '../../grader/moodle/html';

/** The part of a grading page the publisher depends on, to compare the mirror's page with the live one. */
export interface PageShape {
  /** Each column as "<key>: <header text>" (`fullname`, `grade`, `plugin2`, …; the select column has no key). */
  columns: string[];
  /** The quick-grading form's hidden fields. */
  form: string[];
  /** The first row's field names, its user id written as <uid>. */
  row: string[];
  notifyChecked: boolean;
  perpage: string;
}

export function pageShape(html: string): PageShape {
  const columns = [...html.matchAll(/<th\b[^>]*\bheader\b[^>]*>([\s\S]*?)<\/th>/g)].map(([, th]) => {
    const key = /data-column="([^"]+)"/.exec(th)?.[1] ?? '';
    return `${key}: ${text(th.replace(/<span\b[^>]*\b(?:accesshide|sr-only)\b[^>]*>[\s\S]*?<\/span>/g, ''))}`;
  });
  const page = parseGradingPage(html);
  const start = html.search(/<tr\b[^>]*\bid="mod_assign_grading-\d+_r0"/);
  const end = html.search(/<tr\b[^>]*\bid="mod_assign_grading-\d+_r1"/);
  const first = start < 0 ? '' : html.slice(start, end > start ? end : html.indexOf('</table>', start));
  const uid = String(page.rows[0]?.userid ?? '');
  const row = [...tags(first, 'input'), ...tags(first, 'textarea')].map((a) => a.name).filter(Boolean).map((n) => (uid ? n.split(uid).join('<uid>') : n));
  const perpage = /<select\b[^>]*\bname="perpage"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '';
  return {
    columns,
    form: Object.keys(page.form ?? {}),
    row,
    notifyChecked: page.notifyChecked,
    perpage: tags(perpage, 'option').find((o) => 'selected' in o)?.value ?? '',
  };
}
