import { expect, test } from '@playwright/test';
import { evidenceSegments, placeAnchors, tokens } from './anchors';
import type { Line } from './render';

const line = (y: number, words: string[], x1 = 0.8): Line => ({ x0: 0.1, y0: y, x1, y1: y + 0.02, words });

test.describe('anchors', () => {
  test('segments by page marker', () => {
    expect(evidenceSegments(`עמ' 4: "x y"; עמ' 2: "z w"`, 4)).toEqual([
      { page: 4, text: '"x y"' },
      { page: 2, text: '"z w"' },
    ]);
  });

  test('text before any marker gets the suggestion page; "; " splits', () => {
    expect(evidenceSegments('first part; second part', 3)).toEqual([
      { page: 3, text: 'first part' },
      { page: 3, text: 'second part' },
    ]);
    expect(evidenceSegments('no page at all', undefined)).toEqual([{ page: 1, text: 'no page at all' }]);
    expect(evidenceSegments(`ראו בעמ' 5: "abc def"`, 2)).toEqual([
      { page: 2, text: 'ראו' },
      { page: 5, text: '"abc def"' },
    ]);
  });

  test('gershayim inside words', () => {
    expect(tokens('מספר יצרן (מ"ז)')).toEqual(['מספר', 'יצרן', 'מז']);
    expect(tokens('CREATE TABLE Trip(tripID int)')).toEqual(['create', 'table', 'trip', 'tripid', 'int']);
  });

  test('English DDL quote finds its line', () => {
    const lines = [line(0.1, ['CREATE', 'TABLE', 'Driver']), line(0.2, ['CREATE', 'TABLE', 'Trip', '(tripID', 'int'], 0.6)];
    const anchors = placeAnchors([{ no: 7, item: 0, segments: evidenceSegments(`עמ' 7: "CREATE TABLE Trip"`, 7) }], (p) => (p === 7 ? lines : undefined));
    expect(anchors['7']).toEqual([{ page: 7, x: 0.61, y: 0.2, found: true, item: 0 }]);
  });

  test('Hebrew evidence, visual word order', () => {
    const lines = [line(0.3, ['אחר', 'משהו']), line(0.5, ['נסיעה', 'טבלת'])];
    const anchors = placeAnchors([{ no: 3, item: 0, segments: [{ page: 2, text: 'טבלת נסיעה חסרה' }] }], () => lines);
    expect(anchors['3'][0]).toMatchObject({ page: 2, y: 0.5, found: true });
  });

  test('one shared word is not enough', () => {
    const lines = [line(0.3, ['CREATE', 'TABLE', 'Driver'])];
    const anchors = placeAnchors([{ no: 3, item: 0, segments: [{ page: 1, text: 'Trip table is missing columns entirely now' }] }], () => lines);
    expect(anchors['3'][0].found).toBe(false);
  });

  test('no match → stacked margin', () => {
    const lines = [line(0.3, ['nothing', 'here'])];
    const anchors = placeAnchors(
      [
        { no: 1, item: 0, segments: [{ page: 2, text: 'alpha beta' }] },
        { no: 2, item: 0, segments: [{ page: 2, text: 'gamma delta' }] },
      ],
      () => lines,
    );
    expect(anchors['1']).toEqual([{ page: 2, x: 0.97, y: 0.05, found: false, item: 0 }]);
    expect(anchors['2']).toEqual([{ page: 2, x: 0.97, y: 0.12, found: false, item: 0 }]);
  });

  test('OCR page (no lines) → margin', () => {
    const anchors = placeAnchors([{ no: 9, item: 0, segments: [{ page: 4, text: 'CREATE TABLE Trip' }] }], () => undefined);
    expect(anchors['9']).toEqual([{ page: 4, x: 0.97, y: 0.05, found: false, item: 0 }]);
  });

  test('second segment used when the first fails', () => {
    const page2 = [line(0.4, ['רכב', 'בנזין', 'סוג', 'השמן'])];
    const anchors = placeAnchors(
      [{ no: 5, item: 0, segments: evidenceSegments(`עמ' 4: "nothing matches"; עמ' 2: "רכב בנזין" עם סוג השמן`, 4) }],
      (p) => (p === 2 ? page2 : []),
    );
    expect(anchors['5'][0]).toMatchObject({ page: 2, y: 0.4, found: true });
  });

  test('one anchor per item: a quote found snaps to its line, else the AI point, else the margin', () => {
    const lines = [line(0.2, ['CREATE', 'TABLE', 'Trip'], 0.5)];
    const anchors = placeAnchors(
      [
        { no: 1, item: 0, segments: [{ page: 3, text: 'CREATE TABLE Trip' }], at: { x: 0.1, y: 0.9 }, label: 'נסיעה', facts: ['F30'] },
        { no: 1, item: 1, segments: [{ page: 3, text: '' }], at: { x: 0.4, y: 0.6 }, label: 'מקטע' },
        { no: 1, item: 2, segments: [{ page: 3, text: 'nothing matches here' }], at: { x: 0.99, y: 0.3 } },
        { no: 2, item: 0, segments: [{ page: 3, text: 'nothing matches here' }] },
      ],
      () => lines,
    );
    expect(anchors['1']).toEqual([
      { page: 3, x: 0.51, y: 0.2, found: true, item: 0, label: 'נסיעה', facts: ['F30'] },
      { page: 3, x: 0.4, y: 0.6, found: false, item: 1, label: 'מקטע' },
      // An AI point past the margin column stays on the page.
      { page: 3, x: 0.97, y: 0.3, found: false, item: 2 },
    ]);
    // Points take no margin slot: the first comment in the margin is at the top.
    expect(anchors['2']).toEqual([{ page: 3, x: 0.97, y: 0.05, found: false, item: 0 }]);
  });
});
