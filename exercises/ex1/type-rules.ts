/**
 * Column types that count as inefficient (the brief: "ירדו נקודות על סוגי נתונים לא יעילים"). A column hits a rule
 * when its type matches `type`, its name matches `column` (if given) and does not match `unless`, and with `skipKeys`
 * it is not a key column; each column hit is one unit of INEFFICIENT_TYPES. Types are written as the catalog reads
 * them: nvarchar(max), bigint…
 */
export interface TypeRule {
  type: RegExp;
  column?: RegExp;
  unless?: RegExp;
  /** Not for primary key, identity or foreign key columns (a foreign key must match the type of the key it references). */
  skipKeys?: boolean;
}

export const TYPE_RULES: TypeRule[] = [
  // Unbounded text for a short value; free text and pictures may be long.
  { type: /^(n?varchar\(max\)|n?text)$/, unless: /desc|note|comment|remark|picture|photo|image|url/i },
  // Eight bytes for a small number.
  { type: /^bigint$/, column: /year|seat|severity|count|level|num/i, skipKeys: true },
];
