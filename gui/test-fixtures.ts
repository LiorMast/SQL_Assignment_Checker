import fs from 'node:fs';
import path from 'node:path';
import { C } from '../exercises/ex1/comments';
import { ROOT } from '../grader/paths';
import type { StudentResult, Submission } from '../grader/types';

/** The synthetic submission every GUI test uses. */
export const SUB_ID = '123456';

const flag = (key: keyof typeof C, points?: number, detail?: string) =>
  ({ key, no: C[key].no, text: C[key].text, points: points ?? C[key].points, ...(detail ? { detail } : {}) }) as StudentResult['flags'][number];

/** One graded ex1 result with a deduction and two pending AI suggestions. A fresh copy on each call. */
export function ex1Results(): StudentResult[] {
  return [
    {
      id: SUB_ID,
      graded: true,
      flags: [flag('DDL_ERRORS', undefined, 'CREATE TABLE Trip')],
      suggestions: [
        { ...flag('ERD_ISA', 0), evidence: 'ISA arrow missing', reason: 'the ISA is not drawn', page: 1 },
        { ...flag('ERD_MISSING_ENTITY', 0), evidence: 'no Truck box', reason: 'Truck is missing', page: 1 },
      ],
      review: ['נראה כמו פתרון של השנה שעברה'],
    },
  ];
}

/** A one-page PDF, written by hand (a header, one page object, an xref and a trailer). */
export function tinyPdf(): Uint8Array {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/**
 * Writes a small data root for the GUI tests (pass it as GRADER_DATA_ROOT): ex1's manifest with one
 * submission, its work folder (`main.pdf`, a student file under `files/`), results.json (`ex1Results()`),
 * a worksheet, and a secret file above the work folder that no route may serve.
 */
export function makeDataRoot(dir: string): string {
  const root = path.resolve(dir);
  if (root === ROOT) throw new Error('makeDataRoot: refusing to write into the project root');
  const write = (rel: string, data: string | Uint8Array) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const submission: Submission = { id: SUB_ID, source: 'Test Student_654321_assignsubmission_file', dept: 'A', mainPdf: 'files/solution.pdf', files: ['files/solution.pdf'] };
  write('.work/ex1/manifest.json', JSON.stringify([submission], null, 2));
  write(`.work/ex1/${SUB_ID}/main.pdf`, tinyPdf());
  write(`.work/ex1/${SUB_ID}/pages.json`, '[{"page":1}]');
  write(`.work/ex1/${SUB_ID}/files/solution.pdf`, tinyPdf());
  write(`.work/ex1/${SUB_ID}/files/page.html`, '<script>fetch("/api/overview")</script>');
  write('.work/ex1/secret.txt', 'not for the browser');
  write('results/ex1/results.json', JSON.stringify(ex1Results(), null, 2));
  write('exercises/ex1/moodle/A.csv', 'id,name\n');
  return root;
}
