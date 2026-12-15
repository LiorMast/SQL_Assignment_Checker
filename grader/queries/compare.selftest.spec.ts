import { expect, test } from '@playwright/test';
import { bestVariant, compareResults, isMatch } from './compare';

const rs = (columns: string[], rows: unknown[][]) => ({ columns, rows });
const EXPECTED = rs(
  ['fleetNo', 'district', 'licensePlate'],
  [
    [1, 'C', '11111111'],
    [2, 'N', '22222222'],
  ],
);

test('the same rows in another order and other column names match', () => {
  const d = compareResults(EXPECTED, rs(['plate', 'fleet', 'dist'], [['22222222', 2, 'N'], ['11111111', 1, 'C']]));
  expect(isMatch(d)).toBe(true);
  expect(d.columnMap).toEqual([1, 2, 0]);
});

test('an extra column costs nothing; a missing one is named and the rows are compared without it', () => {
  const extra = compareResults(EXPECTED, rs(['fleetNo', 'district', 'licensePlate', 'year'], [[1, 'C', '11111111', 2015], [2, 'N', '22222222', 2018]]));
  expect(isMatch(extra)).toBe(true);
  expect(extra.extraColumns).toEqual(['year']);
  const missing = compareResults(EXPECTED, rs(['fleetNo', 'licensePlate'], [[1, '11111111'], [2, '22222222']]));
  expect(isMatch(missing)).toBe(false);
  expect(missing.missingColumns).toEqual(['district']);
  // The sample rows hold the reference columns the result has.
  expect(missing.columns).toEqual(['fleetNo', 'licensePlate']);
  expect([missing.missingCount, missing.extraCount, missing.duplicates]).toEqual([0, 0, 0]);
});

test('missing, extra and duplicate rows are counted apart, with samples', () => {
  const d = compareResults(EXPECTED, rs(EXPECTED.columns, [[1, 'C', '11111111'], [1, 'C', '11111111'], [3, 'J', '33333333']]));
  expect([d.missingCount, d.extraCount, d.duplicates]).toEqual([1, 1, 1]);
  expect(d.missingRows).toEqual([['2', 'N', '22222222']]);
  expect(d.extraRows).toEqual([['3', 'J', '33333333']]);
  expect([d.expectedRows, d.actualRows]).toEqual([2, 3]);
});

test('values compare as SQL Server returns them: char padding, numbers in any type, dates, NULL', () => {
  const day = new Date(Date.UTC(2024, 2, 1));
  const time = new Date(Date.UTC(2024, 2, 1, 8, 30));
  const want = rs(['a', 'b', 'c', 'd', 'e'], [['x', 5, day, time, null]]);
  const d = compareResults(want, rs(['a', 'b', 'c', 'd', 'e'], [['x       ', '5', new Date(Date.UTC(2024, 2, 1)), time, null]]));
  expect(isMatch(d)).toBe(true);
  expect(isMatch(compareResults(want, rs(['a', 'b', 'c', 'd', 'e'], [['x', 5.0000001, day, time, null]])))).toBe(true);
  expect(isMatch(compareResults(want, rs(['a', 'b', 'c', 'd', 'e'], [['x', 5, day, time, 'NULL']])))).toBe(false);
});

test('an empty result keeps its columns by name and misses every row', () => {
  const d = compareResults(EXPECTED, rs(['FleetNo', 'district', 'plate'], []));
  expect(d.columnMap).toEqual([0, 1, -1]);
  expect(d.missingCount).toBe(2);
});

test('the result is compared with every accepted variant: a match with any one is a match, else the closest is reported', () => {
  const alt = rs(EXPECTED.columns, [[1, 'C', '11111111']]);
  const one = rs(EXPECTED.columns, [[1, 'C', '11111111']]);
  expect(bestVariant([EXPECTED, alt], one)).toMatchObject({ variant: 1 });
  expect(isMatch(bestVariant([EXPECTED, alt], one).diff)).toBe(true);
  const near = rs(EXPECTED.columns, [[2, 'N', '22222222'], [9, 'Y', '99999999']]);
  expect(bestVariant([alt, EXPECTED], near).variant).toBe(1);
});
