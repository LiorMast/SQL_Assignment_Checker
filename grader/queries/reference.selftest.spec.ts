import { expect, test } from '@playwright/test';
import { parseReferenceQueries } from './reference';

test('each @key block is a reference query; @key alt: blocks are accepted variants with their reason', () => {
  const text = [
    '-- The staff solution, corrected.',
    '-- @q1a',
    'select 1 as a',
    '',
    '-- @q1a alt: an open trip counts too',
    'select 1 as a',
    'union all select 2',
    '-- @q2',
    'select 2 as b -- trailing comment stays',
  ].join('\n');
  expect(parseReferenceQueries(text)).toEqual({
    q1a: [{ sql: 'select 1 as a' }, { sql: 'select 1 as a\nunion all select 2', note: 'an open trip counts too' }],
    q2: [{ sql: 'select 2 as b -- trailing comment stays' }],
  });
});

test('an alt before its query, or an empty block, is an error', () => {
  expect(() => parseReferenceQueries('-- @q1 alt: x\nselect 1')).toThrow(/q1/);
  expect(() => parseReferenceQueries('-- @q1\n-- @q2\nselect 2')).toThrow(/q1/);
});
