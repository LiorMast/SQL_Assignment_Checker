import { defineConfig } from '@playwright/test';
import path from 'node:path';
import { DATA_ROOT } from './grader/paths';

/** Set by `npm run grade -- <exercise>`; unset when running the self-tests. */
const exercise = process.env.GRADER_EXERCISE;

export default defineConfig({
  testDir: './exercises',
  outputDir: path.join(DATA_ROOT, 'test-results'),
  timeout: 120_000,
  retries: 0,
  fullyParallel: true,
  reporter: exercise
    ? [['./grader/reporter.ts'], ['html', { open: 'never', outputFolder: path.join(DATA_ROOT, 'results', exercise, 'playwright-report') }]]
    : [['list'], ['html', { open: 'never', outputFolder: path.join(DATA_ROOT, 'results', 'selftest-report') }]],
  use: {
    browserName: 'chromium',
    // The browser is used only by the GUI tests.
    locale: 'he-IL',
    timezoneId: 'Asia/Jerusalem',
    colorScheme: 'light',
  },
  projects: [
    { name: 'ex1', testDir: './exercises', testMatch: 'ex1/grade.spec.ts' },
    { name: 'ex2', testDir: './exercises', testMatch: 'ex2/grade.spec.ts' },
    { name: 'selftest', testDir: '.', testMatch: /(exercises\/[^/]+\/selftest|grader\/.+\.selftest|gui\/(?:[^/]+\/)?[^/]+\.selftest)\.spec\.ts$/ },
  ],
});
