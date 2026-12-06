import { test as base } from '@playwright/test';
import { firstLine, Grader } from './grader';
import type { Submission } from './types';

/** `submission` is set per test by defineGradeSpec; `g` collects its comments and attaches the result. */
export const test = base.extend<{ submission: Submission; g: Grader }>({
  submission: [{ id: '', source: '' }, { option: true }],

  g: async ({ submission }, use, info) => {
    const g = new Grader(info);
    await use(g);
    if (!g.completed) {
      const why = info.errors[0]?.message ? firstLine(info.errors[0].message) : info.status;
      g.review(`הבדיקה האוטומטית לא הושלמה: ${why}`, { fatal: true });
    }
    await info.attach('grader-result', { body: JSON.stringify(g.result(submission)), contentType: 'application/json' });
  },
});

export { expect } from '@playwright/test';
