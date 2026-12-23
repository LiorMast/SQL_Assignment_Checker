import { expect, test } from '@playwright/test';
import { splitStatements } from '../sql/split';
import { unverifiedStatements } from './verbatim';

/** The AI's copy: the SQL as the student wrote it (synthetic). */
const COPY = [
  'CREATE TABLE tblArea (',
  '  areaId INT PRIMARY KEY,',
  "  areaName NVARCHAR(20) NOT NULL CHECK (areaName IN (N'צפון', N'דרום', N'מרכז')),",
  "  areaKind VARCHAR(10) CHECK (areaKind IN ('עיר גדולה', 'כפר'))",
  ');',
  '',
  'CREATE TABLE tblSpot (',
  '  spotId INT PRIMARY KEY,',
  '  -- גובה במטרים',
  '  areaId INT NOT NULL REFERENCES tblArea(areaId),',
  '  height DECIMAL(5,2) CHECK (height BETWEEN 0 AND 120)',
  ');',
].join('\n');

/** The same SQL as pdftotext gives it: Hebrew reversed, quotes and N moved, spacing changed, page numbers anywhere. */
const PAGE = [
  'CREATE TABLE tblArea(',
  '  areaId INT PRIMARY KEY ,',
  "  areaName NVARCHAR(20) NOT NULL CHECK (areaName IN ('ןופצ'N, N'םורד', N''זכרמ)),",
  "  areaKind VARCHAR(10) CHECK (areaKind IN ('רפכ' ,'הלודג ריע'))",
  ');',
  '',
  '                                        2',
  'עמוד 2 מתוך 3',
  'CREATE TABLE tblSpot (',
  '  spotId INT PRIMARY KEY,',
  '- 3 -',
  '  -- םירטמב הבוג',
  '  areaId INT NOT NULL REFERENCES tblArea(areaId),',
  '  height DECIMAL(5,2) CHECK (height BETWEEN 0 AND 120)',
  ');',
  'Page 3 of 3',
].join('\n');

const unverified = (copy: string, page = PAGE) => unverifiedStatements(splitStatements(copy).statements, page);

test('the copy of pdftotext text verifies: reversed Hebrew, moved quotes and N, spacing, page numbers between and inside statements', () => {
  expect(splitStatements(COPY).statements).toHaveLength(2);
  expect(unverified(COPY)).toEqual([]);
  expect(unverified(COPY, COPY)).toEqual([]);
});

test('reversed Hebrew inside a CHECK literal verifies', () => {
  const page = COPY.replace("N'דרום'", "N'םורד'").replace("('עיר גדולה', 'כפר')", "('רפכ' ,'הלודג ריע')");
  expect(unverified(COPY, page)).toEqual([]);
});

test('page numbers between statements verify', () => {
  const [first, second] = COPY.split('\n\n');
  expect(unverified(COPY, `${first}\n\n17\n\n${second}`)).toEqual([]);
  expect(unverified(COPY, `${first}\nPage 2 of 9\n${second}`)).toEqual([]);
  expect(unverified(COPY, `${first}\n- 2 -\nעמוד 3\n${second}`)).toEqual([]);
});

test('a quote or N moved next to a Hebrew literal verifies', () => {
  expect(unverified(COPY, COPY.replace("N'צפון'", "'ןופצ'N"))).toEqual([]);
  expect(unverified(COPY, COPY.replace("N'מרכז'", "N''זכרמ"))).toEqual([]);
});

test('a parenthesis moved to the other side of a Hebrew run verifies, as pdftotext moves it with the run', () => {
  // As pdftotext gives a Hebrew literal closing an IN list: the closing parentheses sit between the N' and the letters.
  expect(unverified(COPY, COPY.replace("N'מרכז')),", "N'))'זכרמ,"))).toEqual([]);
  expect(unverified(COPY, COPY.replace("IN (N'צפון'", "IN N'ןופצ'("))).toEqual([]);
});

test('a parenthesis at a Hebrew run\'s edge still counts: one added, dropped or turned around is caught', () => {
  const page = COPY.replace("N'מרכז')),", "N'))'זכרמ,");
  const changed = (from: string, to: string) => {
    expect(COPY).toContain(from);
    return unverified(COPY.replace(from, to), page);
  };
  expect(changed("N'מרכז')),", "N'מרכז'))),")).toEqual([0]);
  expect(changed("N'מרכז')),", "N'מרכז'),")).toEqual([0]);
  expect(changed("N'מרכז')),", "N'מרכז')(,")).toEqual([0]);
});

test('each change of the copy is caught, in its own statement only', () => {
  const changed = (from: string, to: string) => {
    expect(COPY).toContain(from);
    return unverified(COPY.replace(from, to));
  };
  // A keyword, a name, a number.
  expect(changed('spotId INT PRIMARY KEY', 'spotId INT UNIQUE')).toEqual([1]);
  expect(changed('NOT NULL CHECK (areaName', 'NULL CHECK (areaName')).toEqual([0]);
  expect(changed('CHECK (height', 'CHECK (hight')).toEqual([1]);
  expect(changed('BETWEEN 0 AND 120', 'BETWEEN 0 AND 12')).toEqual([1]);
  expect(changed('DECIMAL(5,2)', 'DECIMAL(5,3)')).toEqual([1]);
  // A comma added or removed, outside Hebrew and between Hebrew literals.
  expect(changed('areaId INT PRIMARY KEY,', 'areaId INT PRIMARY KEY')).toEqual([0]);
  expect(changed('NVARCHAR(20) NOT NULL', 'NVARCHAR(20), NOT NULL')).toEqual([0]);
  expect(changed("'עיר גדולה', 'כפר'", "'עיר גדולה' 'כפר'")).toEqual([0]);
  // A parenthesis outside Hebrew.
  expect(changed("N'מרכז')),", "N'מרכז'),")).toEqual([0]);
  // A Hebrew letter changed, added or dropped.
  expect(changed("N'דרום'", "N'דרוס'")).toEqual([0]);
  expect(changed("'כפר'", "'כפרר'")).toEqual([0]);
  expect(changed("'עיר גדולה'", "'עיר גדול'")).toEqual([0]);
});

test('statements in another order than the page\'s are caught: the one moved is unverified', () => {
  const [first, second] = COPY.split('\n\n');
  expect(unverified(`${second}\n\n${first}`)).toEqual([1]);
});

test('a number-only line counts in the copy: only the page\'s are taken for page numbers', () => {
  const wrapped = COPY.replace('BETWEEN 0 AND 120)', 'BETWEEN 0 AND\n120\n)');
  expect(unverified(wrapped.replace('\n120\n', '\n130\n'), wrapped)).toEqual([1]);
});

test('a statement the page does not hold is caught', () => {
  const extra = `${COPY}\n\nCREATE TABLE tblExtra (extraId INT PRIMARY KEY);`;
  expect(unverified(extra)).toEqual([2]);
});

/** A query as the student wrote it (synthetic), and the same query as pdftotext gives it from a right-to-left paragraph. */
const QUERY = [
  'SELECT v.licensePlate, v.licenseType AS requiredLicense,',
  'd.ID, d.licenseType',
  'FROM tblAssociateTo AS a JOIN tblDriver AS d ON a.ID = d.ID',
  'WHERE d.licenseType < v.licenseType',
  '   OR (d.ID IS NULL AND a.ID > 0)',
  'ORDER BY d.ID;',
].join('\n');
const RTL_PAGE = [
  ',SELECT v.licensePlate, v.licenseType AS requiredLicense',
  'd.ID, d.licenseType',
  'FROM tblAssociateTo AS a JOIN tblDriver AS d ON a.ID = d.ID',
  'WHERE d.licenseType < v.licenseType',
  '   )OR (d.ID IS NULL AND a.ID > 0',
  ';ORDER BY d.ID',
].join('\n');

test("a line's last punctuation that a right-to-left paragraph moved to the line's start verifies", () => {
  expect(unverified(QUERY, RTL_PAGE)).toEqual([]);
});

test('punctuation at a line\'s start still counts: one added, dropped or moved to another line is caught', () => {
  expect(unverified(QUERY.replace('requiredLicense,', 'requiredLicense'), RTL_PAGE)).toEqual([0]);
  expect(unverified(QUERY.replace('requiredLicense,\nd.ID', 'requiredLicense\n,d.ID'), RTL_PAGE)).toEqual([0]);
  // A missing comma the AI added: the page has none.
  expect(unverified(QUERY, RTL_PAGE.replace(',SELECT', 'SELECT'))).toEqual([0]);
});

/** A query as the student wrote it (synthetic), with an operator, an empty pair and a parenthesis at line edges. */
const EDGES = [
  'SELECT D.ID, D.licenseType,',
  'DATEDIFF(YEAR, D.dateOfbirth, GETDATE()) -',
  'CASE WHEN DATEADD(YEAR, 1,',
  'D.dateOfbirth) > GETDATE()',
  'THEN 1 ELSE 0 END AS age',
  'FROM tblDriver D',
  'WHERE CASE D.licenseType WHEN 1 THEN 1 END',
  '<',
  'CASE D.licenseType WHEN 2 THEN 2 END',
  'AND NOT EXISTS (',
  'SELECT 1 FROM tblTrip T WHERE T.ID = D.ID',
  ');',
].join('\n');
/** The same from a right-to-left paragraph, as pdftotext gave it in two Ex2 submissions: a line's last operator or
 *  parentheses at its start, a lone comparison mirrored, a lone ");" turned around. */
const EDGES_PAGE = [
  ',SELECT D.ID, D.licenseType',
  '- DATEDIFF(YEAR, D.dateOfbirth, GETDATE())',
  ',CASE WHEN DATEADD(YEAR, 1',
  ')(D.dateOfbirth) > GETDATE',
  'THEN 1 ELSE 0 END AS age',
  'FROM tblDriver D',
  'WHERE CASE D.licenseType WHEN 1 THEN 1 END',
  '>',
  'CASE D.licenseType WHEN 2 THEN 2 END',
  '( AND NOT EXISTS',
  'SELECT 1 FROM tblTrip T WHERE T.ID = D.ID',
  ';)',
].join('\n');

test("a line's last operator or parentheses that a right-to-left paragraph moved, and a lone comparison it mirrored, verify", () => {
  expect(unverified(EDGES, EDGES_PAGE)).toEqual([]);
  // A line's first operator at its end ("CASE -" for "- CASE").
  expect(unverified('SELECT a\n- CASE WHEN b = 1 THEN 1 END\nFROM t;', 'SELECT a\nCASE WHEN b = 1 THEN 1 END -\nFROM t;')).toEqual([]);
});

test('an operator or a parenthesis at a line\'s edge still counts: one dropped or changed is caught', () => {
  expect(unverified(EDGES.replace(') -', ')'), EDGES_PAGE)).toEqual([0]);
  expect(unverified(EDGES.replace(') -', ') +'), EDGES_PAGE)).toEqual([0]);
  expect(unverified(EDGES.replace('GETDATE()\nTHEN', 'GETDATE\nTHEN'), EDGES_PAGE)).toEqual([0]);
  expect(unverified(EDGES.replace('EXISTS (', 'EXISTS'), EDGES_PAGE)).toEqual([0]);
  // A comparison with more on its line keeps its direction.
  expect(unverified('SELECT a FROM t WHERE a < b;', 'SELECT a FROM t WHERE a > b;')).toEqual([0]);
});

test('a parenthesis after EXISTS that a right-to-left paragraph moved and mirrored verifies; one that closes the line before does not count as moved', () => {
  const query = 'SELECT a FROM t\nWHERE (b > 1)\nAND NOT EXISTS (\nSELECT 1 FROM s WHERE s.a = t.a\n);';
  expect(unverified(query, query.replace('AND NOT EXISTS (', ') AND NOT EXISTS').replace(');', ';('))).toEqual([]);
  // The next line opens the parenthesis: the one before AND closes a condition.
  const closing = 'SELECT a FROM t\nWHERE (b > 1\n) AND EXISTS\n(SELECT 1 FROM s);';
  expect(unverified(closing, closing)).toEqual([]);
  expect(unverified(closing.replace('\n) AND', '\nAND'), closing)).toEqual([0]);
  // The AI wrote both forms of it.
  expect(unverified(query.replace('AND NOT', ') AND NOT'), query.replace('AND NOT EXISTS (', ') AND NOT EXISTS'))).toEqual([0]);
});

test("a semicolon that the page shows before the line's comparison verifies at the line's end", () => {
  const query = 'SELECT a FROM t\nWHERE a < 1\nOR a > t.b;';
  expect(unverified(query, query.replace('OR a > t.b;', 'OR a  ; > t.b'))).toEqual([]);
  expect(unverified(query.replace('a > t.b', 'a < t.b'), query.replace('OR a > t.b;', 'OR a  ; > t.b'))).toEqual([0]);
});

test('a long line the page wraps verifies when the copy has it whole, also where the page goes on with a comparison or a parenthesis', () => {
  const line = 'CREATE TABLE tblSensor (installDate DATE, makeDate DATE, CHECK (installDate IS NULL OR installDate >= makeDate), CHECK (year(makeDate) >= 1900));';
  expect(unverified(line, line.replace('installDate >=', 'installDate\n>=').replace('CHECK (year', 'CHECK\n(year'))).toEqual([]);
});

test('a leading comma written by the student verifies, on its own line as on the page', () => {
  const leading = 'SELECT a\n,b\n, c\nFROM t;';
  expect(unverified(leading, leading)).toEqual([]);
});

test('a parenthesis that ends a query verifies when Hebrew text follows it on a later line', () => {
  const query = 'SELECT a FROM t\nWHERE (a > 1)';
  expect(unverified(query, `${query}\n\nשאלה 2: הסבר\n`)).toEqual([]);
});

test('a zero-width space in place of a space verifies', () => {
  const query = 'SELECT DISTINCT F.fleetNo, F.district FROM tblVehicleFleet F;';
  expect(unverified(query, query.replace('DISTINCT F', 'DISTINCT​F').replace(', F.d', ',​F.d'))).toEqual([]);
});
