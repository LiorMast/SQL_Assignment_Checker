import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { C } from '../exercises/ex1/comments';
import { exercises } from '../exercises/registry';
import { ROOT } from '../grader/paths';
import { safeJoin } from './files';
import { HttpError, isAllowedHost, readJson, readRaw, Router } from './http';
import { DEFAULT_PORT, parseArgs, requestHandler, wslNatHint } from './server';
import { makeDataRoot, SUB_ID, tinyPdf } from './test-fixtures';
import { startTestServer, type TestServer } from './test-server';

/** A GET with a Host header of our choosing (fetch doesn't let you set Host). */
function getWithHost(url: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { headers: { Host: host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

test.describe('server', () => {
  // One server for the file: the tests run in order in one worker.
  test.describe.configure({ mode: 'default' });
  let server: TestServer;
  let dataRoot: string;
  test.beforeAll(async () => {
    dataRoot = makeDataRoot(test.info().outputPath('data'));
    server = await startTestServer(dataRoot);
  });
  test.afterAll(async () => {
    await server?.stop();
  });

  test('serves the shell and the bundle', async () => {
    const shell = await fetch(`${server.url}/`);
    expect(shell.status).toBe(200);
    expect(shell.headers.get('content-type')).toMatch(/^text\/html/);
    expect(await shell.text()).toContain('dir="rtl"');
    const app = await fetch(`${server.url}/app.js`);
    expect(app.status).toBe(200);
    expect(app.headers.get('content-type')).toMatch(/^(text|application)\/javascript/);
    expect(app.headers.get('x-content-type-options')).toBe('nosniff');
    const css = await fetch(`${server.url}/app.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toMatch(/^text\/css/);
  });

  test('a foreign Host is refused', async () => {
    expect(await getWithHost(`${server.url}/`, 'evil.example')).toBe(403);
    expect(await getWithHost(`${server.url}/`, '192.168.1.20:5180')).toBe(200);
  });

  test('a change without the header is refused', async () => {
    const res = await fetch(`${server.url}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'report', exercise: 'ex1' }),
    });
    expect(res.status).toBe(403);
    expect(typeof (await res.json()).error).toBe('string');
  });

  test('a form-like body is refused even with the header', async () => {
    const res = await fetch(`${server.url}/api/jobs`, { method: 'POST', headers: { 'X-Grader': '1', 'Content-Type': 'text/plain' }, body: 'x' });
    expect(res.status).toBe(415);
  });

  test('OPTIONS gets 405 and nothing sends CORS headers', async () => {
    const res = await fetch(`${server.url}/api/jobs`, { method: 'OPTIONS', headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'POST' } });
    expect(res.status).toBe(405);
    expect([...res.headers.keys()].filter((k) => k.startsWith('access-control-'))).toEqual([]);
  });

  test('an unknown route is a JSON 404', async () => {
    const res = await fetch(`${server.url}/api/nothing-here`);
    expect(res.status).toBe(404);
    expect(typeof (await res.json()).error).toBe('string');
  });

  test('result files are served and cannot be escaped', async () => {
    expect((await fetch(`${server.url}/files/results/ex1/results.json`)).status).toBe(200);
    for (const rel of ['..%2F..%2Fpackage.json', '%2e%2e/%2e%2e/package.json', '..%5C..%5Cexercises']) {
      expect((await fetch(`${server.url}/files/results/ex1/${rel}`)).status, rel).toBe(404);
    }
    fs.symlinkSync(path.join(dataRoot, '.work', 'ex1', 'secret.txt'), path.join(dataRoot, 'results', 'ex1', 'link.txt'));
    expect((await fetch(`${server.url}/files/results/ex1/link.txt`)).status).toBe(404);
    expect((await fetch(`${server.url}/files/results/ex9/results.json`)).status).toBe(404);
  });

  test('serves main.pdf inline and rejects ../', async () => {
    const work = `${server.url}/files/work/ex1/${SUB_ID}`;
    const pdf = await fetch(`${work}/main.pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(pdf.headers.get('content-disposition')).toBeNull();
    expect(pdf.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(new Uint8Array(tinyPdf()));
    const json = await fetch(`${work}/pages.json`);
    expect(json.headers.get('content-type')).toMatch(/^text\/plain/);
    // Student files can't run in the app's origin: HTML is a download.
    const html = await fetch(`${work}/files/page.html`);
    expect(html.headers.get('content-type')).toBe('application/octet-stream');
    expect(html.headers.get('content-disposition')).toMatch(/^attachment/);
    // secret.txt sits next to the submission folders, one level above this one.
    for (const rel of ['..%2Fsecret.txt', '../secret.txt', '%2e%2e/secret.txt', '..%5Csecret.txt', 'files/..%2F..%2Fsecret.txt']) {
      expect((await fetch(`${work}/${rel}`)).status, rel).toBe(404);
    }
    fs.symlinkSync(path.join(dataRoot, '.work', 'ex1', 'secret.txt'), path.join(dataRoot, '.work', 'ex1', SUB_ID, 'files', 'out.txt'));
    expect((await fetch(`${work}/files/out.txt`)).status).toBe(404);
    // The id and the exercise are validated before any path is built.
    for (const url of ['/files/work/ex1/12/main.pdf', '/files/work/ex1/..%2Fx/main.pdf', '/files/work/ex1/m12a/main.pdf', '/files/work/ex9/123456/main.pdf', '/files/work/ex1/654321/main.pdf', '/files/work/ex1/123456/nothing.pdf']) {
      expect((await fetch(`${server.url}${url}`)).status, url).toBe(404);
    }
    // The preview and mail routes of the other checker don't exist here.
    expect((await fetch(`${server.url}/preview/ex1/${SUB_ID}/`)).status).toBe(404);
    // Student files are private: a foreign Host is refused here too.
    expect(await getWithHost(`${work}/main.pdf`, 'evil.example')).toBe(403);
  });

  test('overview counts, and AI suggestions stay pending until decided', async () => {
    const read = async () => ((await (await fetch(`${server.url}/api/overview`)).json()) as { exercises: Record<string, unknown>[] }).exercises[0];
    const before = await read();
    expect(before).toMatchObject({ key: 'ex1', submissions: 1, graded: 1, review: 1, checked: 0, aiPending: 2 });
    expect(typeof before.gradedAt).toBe('string');
    fs.mkdirSync(path.join(dataRoot, 'manual-submissions', 'ex1'), { recursive: true });
    fs.writeFileSync(
      path.join(dataRoot, 'manual-submissions', 'ex1', 'grade-edits.json'),
      JSON.stringify({ version: 1, groups: { [SUB_ID]: { suggestions: { [C.ERD_ISA.no]: 'accepted' }, checked: true } } }),
    );
    expect(await read()).toMatchObject({ submissions: 1, graded: 1, review: 0, checked: 1, aiPending: 1 });
    fs.rmSync(path.join(dataRoot, 'manual-submissions'), { recursive: true });
  });

  test('a damaged results.json breaks only its own card', async () => {
    const file = path.join(dataRoot, 'results', 'ex1', 'results.json');
    const good = fs.readFileSync(file);
    fs.writeFileSync(file, '{ not json');
    try {
      const res = await fetch(`${server.url}/api/overview`);
      expect(res.status).toBe(200);
      const [card] = ((await res.json()) as { exercises: { error?: string; graded: number }[] }).exercises;
      expect(card.error).toBeTruthy();
      expect(card.graded).toBe(0);
    } finally {
      fs.writeFileSync(file, good);
    }
  });

  test('settings report the tools without secrets', async () => {
    const res = await fetch(`${server.url}/api/settings`);
    expect(res.status).toBe(200);
    const text = await res.text();
    const s = JSON.parse(text);
    expect(s.claude === null || typeof s.claude === 'string').toBe(true);
    expect(typeof s.sql.ok).toBe('boolean');
    if (!s.sql.ok) expect(s.sql.problem).toMatch(/[\u0590-\u05ff]/);
    expect(typeof s.sqlglot).toBe('boolean');
    expect(s.worksheets).toEqual(Object.keys(exercises).map((exercise) => ({ exercise, files: exercise === 'ex1' ? ['A.csv'] : [] })));
    expect(s.urls).toEqual([]);
    expect(text).not.toMatch(/PASSWORD=|\.env/);
  });

  test('events report a change', async () => {
    const controller = new AbortController();
    const res = await fetch(`${server.url}/api/events`, { signal: controller.signal });
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const results = path.join(dataRoot, 'results', 'ex1', 'results.json');
    const touch = setInterval(() => {
      const t = new Date(Date.now() + Math.random() * 1e6);
      fs.utimesSync(results, t, t);
    }, 700);
    try {
      const deadline = Date.now() + 5000;
      // One pending read at a time: a read abandoned by the race would swallow the next chunk.
      let pending: ReturnType<typeof reader.read> | undefined;
      while (!text.includes('"what":"results"') && Date.now() < deadline) {
        pending ??= reader.read();
        const next = await Promise.race([pending, new Promise<undefined>((r) => setTimeout(r, 500))]);
        if (!next) continue;
        pending = undefined;
        if (next.done) break;
        text += decoder.decode(next.value);
      }
    } finally {
      clearInterval(touch);
      controller.abort();
    }
    expect(text).toContain('retry: 2000');
    const event = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).find((e) => e.what === 'results');
    expect(event).toEqual({ type: 'changed', what: 'results', exercise: 'ex1' });
  });

  test('the overview page shows a card per exercise', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${server.url}/`);
    const card = page.locator('article.card[data-ex="ex1"]');
    await expect(page.locator('article.card')).toHaveCount(Object.keys(exercises).length);
    await expect(card).toContainText('הגשות');
    await expect(card).toContainText('הצעות AI ממתינות');
    await expect(card.getByRole('link', { name: 'לציונים' })).toHaveAttribute('href', '#/ex/ex1/grades');
    expect(errors).toEqual([]);
  });

  test('the shell renders RTL with the navigation and routes by hash', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${server.url}/`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const nav = page.getByRole('navigation');
    await expect(nav.getByRole('link')).toHaveText(['תרגילים', 'סטודנטים', 'הגדרות']);
    await expect(nav.getByRole('link', { name: 'תרגילים' })).toHaveAttribute('aria-current', 'page');
    await nav.getByRole('link', { name: 'הגדרות' }).click();
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('הגדרות');
    await expect(page.locator('[data-section=worksheets]')).toContainText('A.csv');
    await expect(page.locator('[data-section=tools]')).toContainText('SQL Server');
    await page.goto(`${server.url}/#/ex/ex1`);
    await expect(page).toHaveURL(/#\/ex\/ex1\/steps$/);
    await expect(page.getByRole('tab')).toHaveText(['שלבים', 'ציונים', 'רשימה להזנה במודל', 'דוחות']);
    await page.getByRole('tab', { name: 'ציונים' }).click();
    // The grades tab opens in the document view; on the PC the tabs stay.
    await expect(page).toHaveURL(/#\/ex\/ex1\/grades\/[^/]+\/doc$/);
    await expect(page.getByRole('tab', { name: 'ציונים' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: 'דוחות' }).click();
    await expect(page.locator('.reports')).toBeVisible();
    await page.goto(`${server.url}/#/ex/ex1/nothing`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('הדף לא נמצא');
    await page.goto(`${server.url}/#/no/such/page`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('הדף לא נמצא');
    expect(errors).toEqual([]);
  });
});

test.describe('port', () => {
  test('starts on 5180 by default', () => {
    expect(DEFAULT_PORT).toBe(5180);
    expect(parseArgs([], {})).toEqual({ port: 5180, host: '127.0.0.1', dev: false, https: false });
    expect(parseArgs(['--lan'], {})).toMatchObject({ host: '0.0.0.0', https: true });
    expect(parseArgs(['--https'], {})).toMatchObject({ host: '127.0.0.1', https: true });
    expect(parseArgs([], { GUI_PORT: '5200' }).port).toBe(5200);
    expect(parseArgs(['--port', '5201'], { GUI_PORT: '5200' }).port).toBe(5201);
    expect(() => parseArgs(['--port', 'x'], {})).toThrow('invalid port');
  });

  test('listens on 127.0.0.1 by default; the LAN only with --lan', () => {
    expect(parseArgs([], {}).host).toBe('127.0.0.1');
    expect(parseArgs(['--port', '5201', '--dev'], {}).host).toBe('127.0.0.1');
    expect(parseArgs(['--lan'], {}).host).toBe('0.0.0.0');
    // The default now: the old flag is gone.
    expect(() => parseArgs(['--local'], {})).toThrow('unknown option --local');
  });

  test('port in use prints the message and exits 1', async () => {
    const taken = http.createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    const port = (taken.address() as AddressInfo).port;
    try {
      // The data root is a temp folder, as for every GUI child.
      const child = spawn(process.execPath, [require.resolve('tsx/cli'), 'gui/server.ts', '--port', String(port)], {
        cwd: ROOT,
        env: { ...process.env, GRADER_DATA_ROOT: test.info().outputPath('data') },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));
      expect(code).toBe(1);
      expect(err.trim()).toBe(`Port ${port} is in use (another checker on 5170 uses its own port). Pick another with --port or GUI_PORT.`);
    } finally {
      taken.close();
    }
  });
});

test.describe('request checks', () => {
  test('isAllowedHost', () => {
    for (const host of ['localhost:5180', '[::1]:5180', '10.0.0.5', '127.0.0.1', 'LOCALHOST', 'grader.lan:80']) {
      expect(isAllowedHost(host, ['grader.lan']), host).toBe(true);
    }
    for (const host of ['a.b', 'localhost.evil.com', undefined, '', 'localhost:x', '[nonsense]:1', '::1', 'evil.example:5180']) {
      expect(isAllowedHost(host, ['grader.lan']), String(host)).toBe(false);
    }
  });

  test('readJson needs a JSON type and readRaw a body under the limit', async () => {
    const request = (chunks: string[], headers: Record<string, string>) =>
      Object.assign(Readable.from(chunks.map((c) => Buffer.from(c))), { headers, complete: true }) as unknown as IncomingMessage;
    const status = (p: Promise<unknown>) => p.then(() => 0, (e) => (e instanceof HttpError ? e.status : -1));
    expect(await readJson(request(['{"a":', '1}'], { 'content-type': 'application/json; charset=utf-8' }))).toEqual({ a: 1 });
    expect(await status(readJson(request(['{"a":1}'], { 'content-type': 'text/plain' })))).toBe(415);
    expect(await status(readJson(request(['{"a":1}'], {})))).toBe(415);
    expect(await status(readJson(request(['{a:1}'], { 'content-type': 'application/json' })))).toBe(400);
    expect((await readRaw(request(['PK', '\x03\x04'], {}), 10)).length).toBe(4);
    expect(await status(readRaw(request(['12345', '67890'], {}), 6))).toBe(413);
    expect(await status(readRaw(request(['1'], { 'content-length': '100' }), 10))).toBe(413);
  });

  test('an internal error is logged but its message is not sent', async () => {
    const router = new Router();
    router.add('GET', '/boom', () => {
      throw new Error("ENOENT: no such file or directory, open '/home/someone/secret/results.json'");
    });
    router.add('GET', '/teapot', () => {
      throw new HttpError(418, 'הודעה למשתמש');
    });
    const server = http.createServer(requestHandler(router, []));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const logged: unknown[][] = [];
    const consoleError = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      const boom = await fetch(`${base}/boom`);
      expect(boom.status).toBe(500);
      const text = await boom.text();
      expect(JSON.parse(text)).toEqual({ error: 'internal error' });
      expect(text).not.toContain('/home');
      expect(String(logged.flat().find((a) => a instanceof Error))).toContain('/home/someone/secret/results.json');
      const teapot = await fetch(`${base}/teapot`);
      expect(teapot.status).toBe(418);
      expect(await teapot.json()).toEqual({ error: 'הודעה למשתמש' });
    } finally {
      console.error = consoleError;
      server.close();
    }
  });

  test('safeJoin keeps paths inside the root', () => {
    const root = path.resolve('/srv/data');
    expect(safeJoin(root, 'a/b.png')).toBe(path.join(root, 'a', 'b.png'));
    expect(safeJoin(root, '')).toBe(root);
    for (const rel of ['../x', 'a/../../x', '..\\x', '/etc/passwd', 'C:/x', 'a\0b', 'a/..']) {
      expect(safeJoin(root, rel), JSON.stringify(rel)).toBeUndefined();
    }
  });

  test('the WSL hint is given only in NAT mode', () => {
    const wsl = 'Linux version 6.6.87.2-microsoft-standard-WSL2';
    const hint = wslNatHint(wsl, ['172.27.10.4'], 5180) ?? '';
    expect(hint).toContain('%UserProfile%\\.wslconfig');
    expect(hint).toContain('networkingMode=mirrored');
    expect(hint).toContain('wsl --shutdown');
    expect(hint).toContain('New-NetFirewallRule -DisplayName "SQL Checker GUI" -Direction Inbound -Protocol TCP -LocalPort 5180 -Action Allow');
    expect(wslNatHint(wsl, ['192.168.1.20'], 5180)).toBeUndefined();
    expect(wslNatHint(wsl, [], 5180)).toBeUndefined();
    expect(wslNatHint('Linux version 6.8.0-generic', ['172.17.0.2'], 5180)).toBeUndefined();
  });
});
