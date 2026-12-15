/** Splits a student's T-SQL script into batches (on GO lines) and then into top-level statements, so each
 *  statement runs and fails on its own. When in doubt it keeps text together: SQL Server runs two statements
 *  sent as one just as well, while a statement cut in the wrong place becomes a syntax error. */

/** A line of GO, an optional count, an optional ';' and an optional -- comment, all on that line (the comment on the
 *  next line stays with its statement). `GO 2` runs its batch twice in SSMS; here it is only a separator, so the batch
 *  runs once (a student's DDL has no reason to repeat a batch). */
const GO_LINE = /^\s*GO(?:[ \t]+\d+)?[ \t]*;?[ \t]*(?:--.*)?$/im;

/** Words that start a new statement when they begin a line at depth 0. */
const STARTERS = new Set(['CREATE', 'ALTER', 'INSERT', 'DROP', 'UPDATE', 'DELETE', 'USE', 'IF']);
/** Words that open the body of an IF / WHILE / ELSE, ending its header. */
const BODY = new Set([...STARTERS, 'SELECT', 'PRINT', 'EXEC', 'EXECUTE', 'SET', 'DECLARE', 'RETURN', 'RAISERROR', 'THROW', 'BEGIN', 'TRUNCATE', 'WAITFOR', 'MERGE', 'WITH']);
/** ALTER TABLE clauses that may start a line: ALTER TABLE T⏎ALTER COLUMN …, ALTER TABLE T⏎DROP CONSTRAINT …. */
const CLAUSES: Record<string, string[]> = { ALTER: ['COLUMN'], DROP: ['COLUMN', 'CONSTRAINT', 'PERIOD'] };
/** BEGIN followed by these opens a transaction or a dialog, not a BEGIN … END block. */
const NOT_BLOCK = new Set(['TRAN', 'TRANSACTION', 'DISTRIBUTED', 'DIALOG', 'CONVERSATION']);
/** Procedures, functions, triggers and views take the rest of their batch. */
const MODULE = /^(CREATE|ALTER)( OR ALTER)? (PROC|PROCEDURE|FUNCTION|TRIGGER|VIEW)$/;
/** Statements that set up the student's own database; the sandbox replaces them. */
const DATABASE_SETUP = /^USE\b|\b(CREATE|ALTER|DROP) DATABASE\b/;

interface Chunk {
  text: string;
  /** Every word outside strings, quoted names and comments, upper-cased. */
  words: string[];
}

export function splitStatements(sql: string): { statements: string[]; removed: string[] } {
  const statements: string[] = [];
  const removed: string[] = [];
  for (const batch of sql.split(GO_LINE)) {
    for (const chunk of splitBatch(batch)) (DATABASE_SETUP.test(chunk.words.join(' ')) ? removed : statements).push(chunk.text);
  }
  return { statements, removed };
}

/** The script's batches as SSMS runs them, split on GO lines only (a DECLARE stays with the statements that use it),
 *  without the statements that set up the student's own database. */
export function splitBatches(sql: string): { batches: string[]; removed: string[] } {
  const batches: string[] = [];
  const removed: string[] = [];
  for (let batch of sql.split(GO_LINE)) {
    for (const chunk of splitBatch(batch)) {
      if (!DATABASE_SETUP.test(chunk.words.join(' '))) continue;
      removed.push(chunk.text);
      batch = batch.replace(chunk.text, '');
    }
    if (batch.trim()) batches.push(batch.trim());
  }
  return { batches, removed };
}

function splitBatch(batch: string): Chunk[] {
  const chunks: Chunk[] = [];
  let start = 0;
  let words: string[] = [];
  let top: string[] = []; // the chunk's words at depth 0
  let hasCode = false; // anything besides whitespace, comments and ';'
  let depth = 0; // parentheses plus BEGIN … END and CASE … END
  let lineStart = true;
  let header = false; // inside an IF / WHILE / ELSE whose body hasn't started yet
  let inModule = false;

  const cut = (at: number) => {
    if (hasCode) chunks.push({ text: batch.slice(start, at).trim(), words });
    start = at;
    words = [];
    top = [];
    hasCode = false;
    header = false;
  };

  let i = 0;
  while (i < batch.length) {
    const c = batch[i];
    const pair = batch.slice(i, i + 2);
    if (c === '\n') {
      lineStart = true;
      i++;
    } else if (/\s/.test(c)) {
      i++;
    } else if (pair === '--') {
      const lineEnd = batch.indexOf('\n', i);
      i = lineEnd === -1 ? batch.length : lineEnd;
    } else if (pair === '/*') {
      i = endOfBlockComment(batch, i);
      lineStart = false;
    } else if (c === ';') {
      i++;
      lineStart = false;
      if (depth === 0 && !inModule) cut(i);
    } else if (c === "'" || c === '"' || c === '[') {
      i = endOfQuoted(batch, i, c === '[' ? ']' : c);
      hasCode = true;
      lineStart = false;
    } else if (/[A-Za-z_@#]/.test(c)) {
      let end = i + 1;
      while (end < batch.length && /[\w@#$]/.test(batch[end])) end++;
      const word = batch.slice(i, end).toUpperCase();
      if (depth === 0 && !inModule) {
        const clause = CLAUSES[word]?.includes(nextWord(batch, end) ?? '');
        if (STARTERS.has(word) && lineStart && hasCode && !header && !clause) cut(i);
        if ((word === 'IF' || word === 'WHILE') && (top.length === 0 || header || top.at(-1) === 'ELSE')) header = true;
        else if (word === 'ELSE') header = true;
        else if (header && BODY.has(word)) header = false;
        top.push(word);
        if (top.length <= 4 && MODULE.test(top.join(' '))) inModule = true;
      }
      if ((word === 'BEGIN' && !NOT_BLOCK.has(nextWord(batch, end) ?? '')) || word === 'CASE') depth++;
      else if (word === 'END') depth = Math.max(0, depth - 1);
      words.push(word);
      hasCode = true;
      lineStart = false;
      i = end;
    } else {
      if (c === '(') depth++;
      else if (c === ')') depth = Math.max(0, depth - 1);
      hasCode = true;
      lineStart = false;
      i++;
    }
  }
  cut(batch.length);
  return chunks;
}

function nextWord(text: string, from: number): string | undefined {
  const re = /\s*([A-Za-z_]\w*)/y;
  re.lastIndex = from;
  return re.exec(text)?.[1].toUpperCase();
}

/** Index after a /* … *\/ comment; T-SQL comments nest. */
function endOfBlockComment(text: string, from: number): number {
  let nesting = 0;
  for (let i = from; i < text.length - 1; i++) {
    if (text[i] === '/' && text[i + 1] === '*') {
      nesting++;
      i++;
    } else if (text[i] === '*' && text[i + 1] === '/') {
      nesting--;
      i++;
      if (nesting === 0) return i + 1;
    }
  }
  return text.length;
}

/** Index after a '…' string, "…" name or […] name; a doubled closing character is an escape. */
function endOfQuoted(text: string, from: number, close: string): number {
  for (let i = from + 1; i < text.length; i++) {
    if (text[i] !== close) continue;
    if (text[i + 1] !== close) return i + 1;
    i++;
  }
  return text.length;
}

/** SQL text with its /* … *\/ and -- comments replaced by a space. */
export const withoutComments = (sql: string): string => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

const NAME = '(?:\\[[^\\]]+\\]|"[^"]+"|`[^`]+`|[\\p{L}\\p{N}_#@$]+)';
const TARGET = new RegExp(`\\b(?:create|alter)\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:${NAME}\\s*\\.\\s*)*(${NAME})`, 'giu');
const QUALIFIED = new RegExp(`^\\s*(?:${NAME}\\s*\\.\\s*)*(${NAME})\\s*$`, 'u');
const unquote = (name: string) => name.replace(/^[[`"]|[\]`"]$/g, '');

/**
 * The tables a CREATE / ALTER TABLE statement is about, without their schema or quotes. Usually one; a statement the
 * splitter kept together (text taken out of a PDF, statements on one line) may hold several.
 */
export function targetTables(sql: string): string[] {
  return [...withoutComments(sql).matchAll(TARGET)].map((m) => unquote(m[1]));
}

/** A table name without its schema or quotes: "[dbo].[tblSensor]", "dbo.tblSensor" → "tblSensor". */
export function bareName(name: string): string {
  const m = QUALIFIED.exec(name);
  return m ? unquote(m[1]) : name.trim();
}

/** "פקודה 5 (tblSensor)": statements are numbered from 1 for the grader and the student. */
export function statementLabel(index: number, sql: string): string {
  const [table] = targetTables(sql);
  return `פקודה ${index + 1}${table ? ` (${table})` : ''}`;
}

/** A statement that reads or changes data (INSERT, UPDATE, DELETE, SELECT, EXEC, MERGE, a CTE) rather than the schema. */
export function isDml(sql: string): boolean {
  return /^\s*(?:insert|update|delete|select|exec|execute|merge|with)\b/i.test(withoutComments(sql));
}
