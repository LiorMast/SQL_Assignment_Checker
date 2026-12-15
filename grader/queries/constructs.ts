// What a query is built of, as far as a brief requires or forbids it ("without views or temporary tables", "with an
// outer join", "with set operators"). Pure: regular expressions over the SQL without its strings and comments.
import { withoutComments } from '../sql/split';

export const CONSTRUCTS = ['view', 'temp-table', 'outer-join', 'set-operator'] as const;
export type Construct = (typeof CONSTRUCTS)[number];

/** For the grader and the student (Hebrew). */
export const CONSTRUCT_NAMES: Record<Construct, string> = {
  view: 'תצפית (view)',
  'temp-table': 'טבלה זמנית',
  'outer-join': 'צירוף חיצוני (LEFT/RIGHT/FULL JOIN)',
  'set-operator': 'אופרטור על קבוצות (UNION/INTERSECT/EXCEPT)',
};

const PATTERNS: Record<Construct, RegExp[]> = {
  view: [/\b(?:create|alter)\s+(?:or\s+alter\s+)?view\b/i],
  // A #temp table, SELECT … INTO a new table, or a table variable.
  'temp-table': [/(?:^|[\s,(])#{1,2}[\p{L}_]/u, /(?<!\binsert\s{1,20})\binto\s+[\p{L}_#[]/iu, /\bdeclare\s+@\w+\s+(?:as\s+)?table\b/i],
  'outer-join': [/\b(?:left|right|full)\s+(?:outer\s+)?join\b/i],
  'set-operator': [/\b(?:union|intersect|except)\b/i],
};

/** The SQL without its comments and string literals (their text is no construct). */
const code = (sql: string) => withoutComments(sql).replace(/N?'(?:[^']|'')*'/g, "''");

/** The constructs the SQL uses, in CONSTRUCTS order. */
export function constructsIn(sql: string): Construct[] {
  const text = code(sql);
  return CONSTRUCTS.filter((c) => PATTERNS[c].some((re) => re.test(text)));
}
