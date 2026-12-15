import { expect, test } from '@playwright/test';
import { constructsIn } from './constructs';

test('finds views, temporary tables, outer joins and set operators', () => {
  expect(constructsIn('CREATE VIEW v AS SELECT 1 AS a')).toEqual(['view']);
  expect(constructsIn('create or alter view v as select 1 a')).toEqual(['view']);
  expect(constructsIn('SELECT a INTO #t FROM x; SELECT * FROM #t')).toEqual(['temp-table']);
  expect(constructsIn('SELECT a INTO helper FROM x')).toEqual(['temp-table']);
  expect(constructsIn('DECLARE @t TABLE (a int)')).toEqual(['temp-table']);
  expect(constructsIn('SELECT * FROM a LEFT OUTER JOIN b ON a.x = b.x')).toEqual(['outer-join']);
  expect(constructsIn('SELECT * FROM a right join b ON a.x = b.x')).toEqual(['outer-join']);
  expect(constructsIn('SELECT x FROM a EXCEPT SELECT x FROM b')).toEqual(['set-operator']);
});

test('plain joins, INSERT INTO, and words inside strings or comments are none of them', () => {
  expect(constructsIn('SELECT * FROM a INNER JOIN b ON a.x = b.x JOIN c ON 1 = 1')).toEqual([]);
  expect(constructsIn('INSERT INTO t VALUES (1)')).toEqual([]);
  expect(constructsIn("SELECT 'left join #t union' AS s -- create view\n/* except */ FROM a")).toEqual([]);
});
