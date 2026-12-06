import { expect, test } from '@playwright/test';
import { cleanText } from './text';
import { findIsraeliIds, israeliIdValid, sameName } from './text';
import { runPool } from './pool';

test('cleanText strips bidi marks', () => {
  expect(cleanText("N'‫צפון‬'")).toBe("N'צפון'");
});

test('cleanText maps smart quotes and NBSP, trims trailing spaces per line', () => {
  expect(cleanText('‘a’ “b” c  \nd \t')).toBe("'a' \"b\" c\nd");
});

test('israeliIdValid', () => {
  expect(israeliIdValid('000000018')).toBe(true);
  expect(israeliIdValid('123456782')).toBe(true);
  expect(israeliIdValid('123456789')).toBe(false);
});

test('findIsraeliIds keeps only valid 8-9 digit numbers, in order', () => {
  expect(findIsraeliIds('ת"ז 123456782 ו-204060800 טל 0501234567 מספר 123456789')).toEqual(['123456782', '204060800']);
});

test('sameName ignores double spaces', () => {
  expect(sameName('דנה  לוי', 'דנה לוי')).toBe(true);
});

test('sameName rejects same first name with different surname', () => {
  expect(sameName('דנה לוי', 'דנה כהן')).toBe(false);
});

test('sameName ignores geresh', () => {
  expect(sameName('גיא ג׳ורג׳', 'גיא גורג')).toBe(true);
});

test('runPool keeps order and never exceeds limit', async () => {
  let active = 0;
  let maxActive = 0;
  const items = [5, 1, 4, 2, 3, 0, 6, 2];
  const out = await runPool(items, 2, async (ms) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, ms));
    active--;
    return ms * 10;
  });
  expect(out).toEqual(items.map((ms) => ms * 10));
  expect(maxActive).toBe(2);
});
