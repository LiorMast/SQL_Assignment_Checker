import { test, expect } from '@playwright/test';
import { spawn, spawnSync, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EventHub, type GuiEvent } from './events';
import { HttpError } from './http';
import { JobRunner, jobArgs } from './jobs';
import { startTestServer } from './test-server';
import { makeDataRoot } from './test-fixtures';

// The test process must never lock or write under the real project root: every lock is taken by a
// child process whose GRADER_DATA_ROOT is a temp folder.
const ROOT = path.resolve(__dirname, '..');
const TSX = require.resolve('tsx/cli');
const LOCK_MODULE = path.join(ROOT, 'grader', 'lock').replace(/\\/g, '/');

const envFor = (dataRoot: string) => ({ ...process.env, GRADER_DATA_ROOT: dataRoot });
const tsxEval = (dataRoot: string, code: string) =>
  execFileSync(process.execPath, [TSX, '-e', code], { env: envFor(dataRoot), encoding: 'utf8' });

/** Starts a child that takes the lock and keeps it (until killed, or 2 minutes: longer than a slow server start); resolves when it prints "locked". */
async function holdLock(dataRoot: string, exercise: string): Promise<ChildProcess> {
  const code = `const { tryLock } = require('${LOCK_MODULE}'); const l = tryLock('${exercise}', 'grade'); console.log('then' in l ? 'x' : ('heldBy' in l ? 'busy' : 'locked')); setTimeout(() => {}, 120000);`;
  const child = spawn(process.execPath, [TSX, '-e', code], { env: envFor(dataRoot), stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', () => reject(new Error('lock holder exited early')));
    child.stdout!.on('data', (d) => (String(d).includes('locked') ? resolve() : reject(new Error(`holder said ${d}`))));
  });
  return child;
}

test.describe('exercise lock', () => {
  test('a second lock is refused while the first is held', async ({}, testInfo) => {
    const root = path.join(testInfo.outputPath(), 'data');
    const holder = await holdLock(root, 'ex1');
    try {
      const out = tsxEval(root, `const { tryLock } = require('${LOCK_MODULE}'); const l = tryLock('ex1', 'report'); console.log(JSON.stringify(l.heldBy ?? null));`);
      const info = JSON.parse(out.trim());
      expect(info.pid).toBeGreaterThan(0);
      expect(info.kind).toBe('grade');
    } finally {
      holder.kill();
    }
  });

  test('a lock left by a dead process is taken over', async ({}, testInfo) => {
    const root = path.join(testInfo.outputPath(), 'data');
    fs.mkdirSync(path.join(root, 'results', 'ex1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'results', 'ex1', '.lock'), JSON.stringify({ pid: 999999, kind: 'grade', at: new Date().toISOString() }));
    const out = tsxEval(root, `const { tryLock, lockedBy } = require('${LOCK_MODULE}'); const l = tryLock('ex1', 'report'); console.log(('release' in l) + ' ' + lockedBy('ex1')?.kind); l.release(); console.log(String(lockedBy('ex1')));`);
    expect(out.trim().split(/\r?\n/)).toEqual(['true report', 'undefined']);
  });

  test('npm run report refuses while the exercise is locked', async ({}, testInfo) => {
    const root = path.join(testInfo.outputPath(), 'data');
    const holder = await holdLock(root, 'ex1');
    try {
      const run = spawnSync(process.execPath, [TSX, path.join(ROOT, 'grader', 'report.ts'), 'ex1'], { env: envFor(root), encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('is busy');
    } finally {
      holder.kill();
    }
  });

  test('racing processes against a stale lock: exactly one wins', async ({}, testInfo) => {
    const root = path.join(testInfo.outputPath(), 'data');
    fs.mkdirSync(path.join(root, 'results', 'ex1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'results', 'ex1', '.lock'), JSON.stringify({ pid: 999999, kind: 'grade', at: new Date().toISOString() }));
    // Each child waits for the start time, tries once, and keeps a won lock for a while.
    const start = Date.now() + 3000;
    const code = `const { tryLock } = require('${LOCK_MODULE}'); setTimeout(() => { const l = tryLock('ex1', 'race'); console.log('heldBy' in l ? 'lost' : 'won'); setTimeout(() => {}, 1500); }, ${start} - Date.now());`;
    const runs = Array.from({ length: 6 }, () =>
      new Promise<string>((resolve) => {
        const child = spawn(process.execPath, [TSX, '-e', code], { env: envFor(root), stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        child.stdout!.on('data', (d) => (out += d));
        child.on('exit', () => resolve(out.replace(/\x1b\[[0-9;]*m/g, '').trim()));
      }),
    );
    const results = await Promise.all(runs);
    expect(results.filter((r) => r === 'won')).toHaveLength(1);
    expect(results.filter((r) => r === 'lost')).toHaveLength(5);
  });
});

test.describe('job command lines', () => {
  test('jobArgs builds the command lines', () => {
    expect(jobArgs('grade', 'ex1', {}).args).toEqual(['ex1']);
    expect(jobArgs('grade', 'ex1', { student: '123456', refreshAi: true }).args).toEqual(['ex1', '--student', '123456', '--refresh-ai']);
    expect(jobArgs('grade', 'ex1', { student: 'm1234', skipAi: true, refreshAi: false }).args).toEqual(['ex1', '--student', 'm1234', '--skip-ai']);
    expect(jobArgs('grade', 'ex1', {}).script).toBe(path.join(ROOT, 'grader', 'cli.ts'));
    expect(jobArgs('report', 'ex1', {})).toEqual({ script: path.join(ROOT, 'grader', 'report.ts'), args: ['ex1'] });
    expect(jobArgs('fetch', 'ex2', {})).toEqual({ script: path.join(ROOT, 'grader', 'fetch.ts'), args: ['ex2'] });
    expect(jobArgs('publish', 'ex2', { mode: 'comments' })).toEqual({ script: path.join(ROOT, 'grader', 'publish.ts'), args: ['ex2', '--mode', 'comments'] });
    expect(jobArgs('publish', 'ex2', { planId: '0a1b2c3d', groups: ['111111', 'm1234'] }).args).toEqual(['ex2', '--confirm', '0a1b2c3d', '--groups', '111111,m1234']);
    expect(jobArgs('publish', 'ex2', { planId: '0a1b2c3d', groups: ['111111'], dryRun: true }).args).toEqual(['ex2', '--confirm', '0a1b2c3d', '--groups', '111111', '--dry-run']);
    expect(jobArgs('publish', 'ex2', { planId: '0a1b2c3d', groups: ['111111'], dryRun: true, rebuild: true }).args).toEqual([
      'ex2',
      '--confirm',
      '0a1b2c3d',
      '--groups',
      '111111',
      '--dry-run',
      '--rebuild',
    ]);
    const selftest = jobArgs('selftest', undefined, {});
    expect(selftest.script).toContain('playwright');
    expect(selftest.args).toEqual(['test', '--project=selftest']);
  });

  test('jobArgs rejects unknown student id and anything off the allowlist', () => {
    const status = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return error instanceof HttpError ? error.status : `other: ${error}`;
      }
      return 'no error';
    };
    for (const student of ['12', '1234567890', 'x123456', '123456 --x', '123456;rm', 'm', '../1234']) {
      expect(status(() => jobArgs('grade', 'ex1', { student })), student).toBe(400);
    }
    expect(status(() => jobArgs('grade', 'ex1', { student: 123456 as never }))).toBe(400);
    expect(status(() => jobArgs('format' as never, 'ex1', {}))).toBe(400);
    // A publish is a preview by mode, or a plan's id with the groups the grader chose: never both, never neither.
    for (const options of [
      {},
      { mode: 'all' },
      { mode: 'comments', planId: '0a1b2c3d', groups: ['111111'] },
      { planId: '0a1b2c3d' },
      { planId: '0a1b2c3d', groups: [] },
      { planId: '0a1b2c3d', groups: '111111' },
      { planId: '0a1b2c3d', groups: ['111111;rm'] },
      { planId: '0a1b2c3d', groups: ['--groups'] },
      { planId: '../plan', groups: ['111111'] },
      { mode: 'grade', groups: ['111111'] },
      // A dry run is of a chosen plan, and a rebuild only of a dry run.
      { mode: 'grade', dryRun: true },
      { planId: '0a1b2c3d', groups: ['111111'], rebuild: true },
      { planId: '0a1b2c3d', groups: ['111111'], dryRun: 'yes' },
      { planId: '0a1b2c3d', groups: ['111111'], dryRun: true, rebuild: 1 },
    ]) {
      expect(status(() => jobArgs('publish', 'ex1', options as never)), JSON.stringify(options)).toBe(400);
    }
    expect(status(() => jobArgs('fetch', 'ex9', {}))).toBe(400); // the GUI fetches only registered exercises
    expect(status(() => jobArgs('grade', 'ex9', {}))).toBe(400); // not in the registry
    expect(status(() => jobArgs('report', '../ex1', {}))).toBe(400);
    expect(status(() => jobArgs('report', undefined, {}))).toBe(400);
  });
});

test.describe('job runner', () => {
  const ticker = () => ({ file: process.execPath, args: ['-e', "let i=0;setInterval(()=>console.log('line '+i++),50)"] });
  const waitFor = async (cond: () => boolean, what: string) => {
    const until = Date.now() + 15_000;
    while (!cond()) {
      if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  test('a job streams its lines and can be stopped', async ({}, testInfo) => {
    const hub = new EventHub();
    const events: GuiEvent[] = [];
    hub.broadcast = (e) => void events.push(e);
    const logs = testInfo.outputPath('logs');
    const runner = new JobRunner(hub, ticker, { logsDir: () => logs });
    const job = runner.start('selftest', undefined, {});
    try {
      expect(job.status).toBe('running');
      await waitFor(() => runner.get(job.id).lines.length >= 3, 'three lines');
      const pid = (runner as unknown as { jobs: { child: { pid: number } }[] }).jobs[0].child.pid;
      runner.stop(job.id);
      await runner.close();
      const done = runner.get(job.id);
      expect(done.status).toBe('stopped');
      expect(done.lines.slice(0, 3)).toEqual(['line 0', 'line 1', 'line 2']);
      expect(() => process.kill(-pid, 0)).toThrow();
      expect(events.filter((e) => e.type === 'job-line').length).toBeGreaterThanOrEqual(3);
      expect(events.filter((e) => e.type === 'job').map((e) => (e as { job: { status: string } }).job.status)).toEqual(['running', 'stopped']);
      // The output also went to a log file under the injected folder.
      const files = fs.readdirSync(logs);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^\d{8}-\d{6}-selftest\.log$/);
      expect(fs.readFileSync(path.join(logs, files[0]), 'utf8')).toContain('line 2');
    } finally {
      await runner.close();
    }
  });

  test('a finished job reports its exit code', async ({}, testInfo) => {
    const ok = new JobRunner(new EventHub(), () => ({ file: process.execPath, args: ['-e', "console.log('hi')"] }), { logsDir: () => testInfo.outputPath('logs') });
    const a = ok.start('selftest', undefined, {});
    await waitFor(() => ok.get(a.id).status !== 'running', 'the job to end');
    expect(ok.get(a.id)).toMatchObject({ status: 'done', exitCode: 0, lines: ['hi'] });
    const failing = new JobRunner(new EventHub(), () => ({ file: process.execPath, args: ['-e', 'process.exit(3)'] }), { logsDir: () => testInfo.outputPath('logs') });
    const b = failing.start('selftest', undefined, {});
    await waitFor(() => failing.get(b.id).status !== 'running', 'the job to end');
    expect(failing.get(b.id)).toMatchObject({ status: 'failed', exitCode: 3 });
  });

  test('start rejects a malformed exercise for every kind', async ({}, testInfo) => {
    const logs = testInfo.outputPath('logs');
    const runner = new JobRunner(new EventHub(), ticker, { logsDir: () => logs });
    try {
      for (const kind of ['grade', 'report', 'selftest'] as const) {
        for (const exercise of ['../../x', 'ex1/..', 'EX1', '']) {
          expect(() => runner.start(kind, exercise, {}), `${kind} ${exercise}`).toThrow(HttpError);
        }
      }
      expect(runner.list()).toHaveLength(0);
      expect(fs.existsSync(logs)).toBe(false);
    } finally {
      await runner.close();
    }
  });

  test('only one job at a time', async ({}, testInfo) => {
    const runner = new JobRunner(new EventHub(), ticker, { logsDir: () => testInfo.outputPath('logs') });
    try {
      runner.start('selftest', undefined, {});
      let status: number | undefined;
      try {
        runner.start('selftest', undefined, {});
      } catch (error) {
        status = (error as HttpError).status;
      }
      expect(status).toBe(409);
      expect(runner.list()).toHaveLength(1);
    } finally {
      await runner.close();
    }
  });
});

test.describe('jobs API', () => {
  test('a locked exercise refuses a job', async ({}, testInfo) => {
    const root = makeDataRoot(testInfo.outputPath('data'));
    const holder = await holdLock(root, 'ex1');
    const server = await startTestServer(root);
    try {
      const res = await fetch(`${server.url}/api/jobs`, {
        method: 'POST',
        headers: { 'X-Grader': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'report', exercise: 'ex1' }),
      });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toContain('is busy');
      const bad = await fetch(`${server.url}/api/jobs`, {
        method: 'POST',
        headers: { 'X-Grader': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'grade', exercise: 'ex1', options: { student: '12' } }),
      });
      expect(bad.status).toBe(400);
      // A path as the exercise is refused for the self-test too, and nothing is created.
      const escape = await fetch(`${server.url}/api/jobs`, {
        method: 'POST',
        headers: { 'X-Grader': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'selftest', exercise: '../../x' }),
      });
      expect(escape.status).toBe(400);
      expect(fs.existsSync(path.join(root, '..', 'x'))).toBe(false);
      expect(fs.existsSync(path.join(root, 'results', '..', '..', 'x'))).toBe(false);
      expect(fs.readdirSync(path.join(root, 'results')).sort()).toEqual(['ex1']);
    } finally {
      await server.stop();
      holder.kill();
    }
  });
});

test.describe('steps tab', () => {
  test('shows the step forms and runs a report with a live log', async ({ page }, testInfo) => {
    const root = makeDataRoot(testInfo.outputPath('data'));
    const server = await startTestServer(root);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto(`${server.url}/#/ex/ex1/steps`);
      const gradeCard = page.locator('[data-step=grade]');
      for (const label of ['רק הגשה (מזהה)', 'בקשת הצעות AI מחדש', 'בלי AI']) await expect(gradeCard.getByLabel(label)).toBeVisible();
      await expect(page.locator('[data-step]')).toHaveCount(3);
      await expect(page.locator('[data-step=fetch]')).toContainText('קריאה בלבד');
      const report = page.locator('[data-step=report]');
      await report.getByRole('button', { name: 'התחלה' }).click();
      await expect(report.locator('.job-status')).toHaveText('הסתיים', { timeout: 60_000 });
      await expect(report.locator('.job-log')).not.toBeEmpty();
      await expect(page.locator('#job-indicator')).toBeEmpty();
      expect(errors).toEqual([]);
    } finally {
      await server.stop();
    }
  });
});
