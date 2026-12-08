# Tablet App (PWA) – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chrome on the grader's tablet installs the GUI as a full-screen app. The app:
- follows the submission opened on the PC;
- draws S Pen ink with less delay;
- can hand the PDF to Samsung Notes, and take it back, through Android's share sheet.

**Architecture:**
- **HTTPS for the tablet:** with `--lan` (or `--https`) the GUI server gains a second listener, HTTPS on port+1. Its
  certificate is issued by a local CA that `gui/tls.ts` makes with `openssl`. Plain HTTP stays exactly as today for
  the PC.
- **App mode:** the app is the same client opened with `?app=1`. Only app mode registers a small service worker
  (offline page, share target), keeps the screen on and follows the PC.
- **Following:** the PC announces the group it opens through `PUT /api/focus`. The server broadcasts a `focus` event
  over the existing event stream, and the app's document view switches to that group, never mid-stroke or mid-typing.

**Tech Stack:** TypeScript 7, `node:http` + `node:https`, `openssl` 3 (via `execFile`), esbuild-bundled client, a
plain-JS service worker, `@playwright/test` (Chromium, for the tests and for making the icons once).

**Spec:** `docs/superpowers/specs/2026-12-08-tablet-pwa-design.md`

## Global Constraints

- **Dependencies and tools:**
  - No new npm dependencies.
  - `openssl` (3.x) becomes a prerequisite.
  - External tools run through `execFile`, never a shell.
- **Language:** text the grader sees is Hebrew; CLI output and code comments are English.
- **Request checks:** mutating routes stay POST/PUT/DELETE behind `X-Grader`. `checkRequest` is not weakened (form
  content types stay refused). The share target's form POST is answered by the service worker and never reaches the
  server.
- **The PC is unchanged:** it keeps `http://<LAN IP>:5180` exactly as today. Without `?app=1` nothing new runs in the
  browser: no service worker, no following, no wake lock.
- **The CA** carries name constraints: only the private IPv4 ranges (10/8, 172.16/12, 192.168/16, 127/8) and DNS
  `localhost`. Its key is written with mode 0600. Nothing deletes the CA automatically.
- **Data paths** come from `grader/paths.ts`. TLS files live under `.cache/tls/` (`.cache` is git-ignored).
- **The service worker never caches** `/api/*`, `/app.js` or page images.
- **Grades-tab navigation** (switching group, including following) uses the existing `history.replaceState` paths,
  never `location.hash =`. The exception: following from outside the grades tab, which has to mount it.
- **Following never interrupts:**
  - a pen, box or eraser gesture in progress, or a focused text field in the panel, delays the switch until it ends;
  - grade edits are flushed as on prev/next.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The PC's LAN address changes between starts.** A new server certificate covers the new address; the CA is
   reused, so nothing is redone on the tablet. Test in Task 1.
2. **The PC has no LAN address at start** (Wi-Fi off). HTTPS still starts, with a certificate for `localhost` and
   `127.0.0.1` only. Test in Task 1.
3. **The PC announces a group that doesn't exist** (a stale page, a typo in a link). `PUT /api/focus` answers 404 and
   nothing is broadcast. Test in Task 4.
4. **A focus arrives while the grader types a note on the tablet, or has the comment picker open.** The note is kept
   and saved; the switch waits for the field to lose focus; the picker closes. Test in Task 5.
5. **A shared file that isn't a PDF, or whose name matches no submission.** The upload is refused with 400 and the old
   tablet copy is kept. An unmatched name asks which group. Test in Task 7.

## Planned deviation from the spec

With no focus yet, `#/tablet` opens the first exercise's grades **list**, not the document view of its first group.
The router has no "document view, no group" address, and the list is one tap from it.

---

## File Structure

| File | Responsibility |
|------|----------------|
| `gui/tls.ts` (new) | Local CA + server certificate with `openssl` |
| `gui/api/focus.ts` (new) | `GET/PUT /api/focus`, the `focus` broadcast |
| `gui/doc/tablet-copy.ts` (new) | `storeTabletCopy`: check + store a tablet copy (used by adb pull and the share upload) |
| `gui/public/manifest.webmanifest`, `gui/public/sw.js`, `gui/public/icons/*` (new) | PWA shell (static) |
| `tools/make-icons.ts` (new) | One-off: renders `icon.svg` to the PNG icons with Chromium |
| `gui/client/app-mode.ts` (new) | `isApp()`, service worker registration, wake lock |
| `gui/client/focus.ts` (new) | PC side: `announceFocus`; app side: `startFollowing`, the follow switch state |
| `gui/client/pages/share.ts` (new) | `#/share`: store a PDF shared from Samsung Notes as a tablet copy |
| Modified | `gui/server.ts`, `gui/test-server.ts`, `gui/api/settings.ts`, `gui/client/pages/settings.ts`, `gui/api/tablet.ts`, `gui/tablet.ts`, `gui/events.ts`, `gui/client/events.ts`, `gui/client/main.ts`, `gui/client/grades/page.ts`, `gui/client/doc/view.ts`, `gui/client/doc/tools.ts`, `gui/client/doc/pages.ts`, `gui/public/index.html`, `gui/public/app.css`, `gui/test-fixtures.ts`, `grader/paths.ts`, `CLAUDE.md` |

---

### Task 1: Local CA and server certificate (`gui/tls.ts`)

**Files:**
- Create: `gui/tls.ts`, `gui/tls.selftest.spec.ts`
- Modify: `grader/paths.ts` (add `tlsDir`)

**Interfaces:**
- Produces:
  - `export const tlsDir = path.join(cacheDir, 'tls')` (`grader/paths.ts`).
  - `export interface TlsFiles { key: string; cert: string; caCert: string }`: PEM text.
  - `export async function ensureTls(addresses: { ips: string[] }): Promise<TlsFiles>`.
    - Creates `ca.key`/`ca.crt` once.
    - Issues `server.key`/`server.crt` on every call, for `DNS:localhost`, `IP:127.0.0.1` and each of `ips`.
  - `export const caFile = () => path.join(tlsDir, 'ca.crt')`.

- [ ] **Step 1: Write the failing tests** in `gui/tls.selftest.spec.ts`.
  - Each test runs `ensureTls` through `runInDataRoot(root, { tls: 'gui/tls.ts' }, …)`.
  - The certificates are inspected with `execFileSync('openssl', ['x509', '-in', f, '-noout', '-text'])`.

```ts
test('makes a CA limited to private addresses and a server certificate for the given ones', ...)
  // ca.crt text: 'CA:TRUE', 'Permitted:', 'IP:192.168.0.0/255.255.0.0', 'IP:10.0.0.0/255.0.0.0',
  //   'IP:172.16.0.0/255.240.0.0', 'IP:127.0.0.0/255.0.0.0', 'DNS:localhost'
  // server.crt text: 'IP Address:192.168.1.20', 'IP Address:127.0.0.1', 'DNS:localhost', 'TLS Web Server Authentication', 'CA:FALSE'
  // execFileSync('openssl', ['verify', '-CAfile', ca, server]) output contains ': OK'
test('a second start keeps the CA and covers the new address', ...)
  // ensureTls({ips:['192.168.1.20']}) then ensureTls({ips:['192.168.1.21']}): ca.crt bytes equal;
  // server.crt has 'IP Address:192.168.1.21' and not '192.168.1.20'
test('with no LAN address the certificate covers localhost only', ...)
  // ensureTls({ips:[]}) → server.crt has 'IP Address:127.0.0.1', 'DNS:localhost'; verify OK
test('the CA cannot vouch for other names', ...)
  // in the test: openssl req -x509 -CA ca.crt -CAkey ca.key ... -subj /CN=example.com -addext subjectAltName=DNS:example.com
  // then openssl verify -CAfile ca.crt that.crt → exits non-zero, output matches /permitted subtree violation|name constraint/i
test('the keys are private', ...)
  // (fs.statSync(ca.key).mode & 0o077) === 0, same for server.key
```

- [ ] **Step 2: Run and watch them fail**

Run: `npx playwright test --project=selftest gui/tls.selftest.spec.ts`
Expected: FAIL. `gui/tls.ts` doesn't exist.

- [ ] **Step 3: Implement `gui/tls.ts`.**
  - Use `openssl req -x509` (OpenSSL ≥ 3.0) with `-newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes` and
    `-addext …`; the server certificate is signed with `-CA ca.crt -CAkey ca.key`. No config files, no shell.
  - CA:
    - 3650 days, `basicConstraints=critical,CA:TRUE,pathlen:0`, `keyUsage=critical,keyCertSign,cRLSign`;
    - `nameConstraints=critical,permitted;IP:10.0.0.0/255.0.0.0,permitted;IP:172.16.0.0/255.240.0.0,permitted;IP:192.168.0.0/255.255.0.0,permitted;IP:127.0.0.0/255.0.0.0,permitted;DNS:localhost`;
    - subject `/O=SQL Assignment Checker/CN=SQL Checker local CA (<os.hostname()>)`.
  - Server: 365 days, `basicConstraints=critical,CA:FALSE`, `keyUsage=critical,digitalSignature`,
    `extendedKeyUsage=serverAuth`, `subjectAltName` as above.
  - Keys are `chmod 0o600` after writing.
  - New files are written next to the old ones and renamed into place, so a failed run keeps the last good pair.

- [ ] **Step 4: Run and watch them pass**

Run: `npx playwright test --project=selftest gui/tls.selftest.spec.ts`
Expected: 5 passed.

- [ ] **Step 5: Commit**

```bash
git add gui/tls.ts gui/tls.selftest.spec.ts grader/paths.ts
git commit -m "feat: local CA and server certificate for HTTPS on the LAN"
```

---

### Task 2: HTTPS listener, CA download, settings page

**Files:**
- Modify: `gui/server.ts`, `gui/test-server.ts`, `gui/api/settings.ts`, `gui/client/pages/settings.ts`,
  `gui/tablet.ts`, `gui/api/tablet.ts`, `gui/server.selftest.spec.ts`, `gui/tablet.selftest.spec.ts`, `CLAUDE.md`
- Create: `gui/https.selftest.spec.ts`

**Interfaces:**
- Consumes: `ensureTls`, `caFile` (Task 1).
- Produces:
  - **`parseArgs(argv, env)`** returns `{ port, host, dev, https: boolean }`. `--lan` sets `host: '0.0.0.0'` and
    `https: true`; `--https` sets `https: true` only, so tests run HTTPS on `127.0.0.1`.
  - **`startServer(opts: { port; host; dev?; https?: boolean })`** returns `{ url, httpsUrl?: string, close }`.
    - The HTTPS listener runs on `opts.host`, port `opts.port + 1`, or 0 when `opts.port` is 0.
    - It uses the same `requestHandler`.
  - **The startup line** for HTTPS is `GUI listening on https://<displayHost>:<port> (tablet app)`.
  - **`startTestServer(dataRoot, env = {}, args: string[] = [])`** returns `TestServer & { httpsUrl?: string }`. It
    waits for the HTTPS line when `args` includes `--https`.
  - **`GET /ca.crt`** serves `caFile()` as `application/x-x509-ca-cert`, `Content-Disposition: attachment;
    filename="sql-checker-ca.crt"`, on both listeners. It answers 404 'אין תעודה (השרת לא הופעל עם --lan)' when there
    is none.
  - **`export function lanUrls(ips: string[], port: number, https: boolean): { http: string[]; https: string[] }`**
    (`gui/api/settings.ts`). The settings API returns `urls` (http, as today) and `httpsUrls`.
  - **`POST /api/tablet/ca`** pushes the CA to `/sdcard/Download/sql-checker-ca.crt` through a new
    `pushFile(local, remote)` in `gui/tablet.ts` (with `requireDevice()`) and answers `{ path }`.

- [ ] **Step 1: Write the failing tests.**

```ts
// gui/server.selftest.spec.ts: update the existing parseArgs test and add:
expect(parseArgs([], {})).toEqual({ port: 5180, host: '127.0.0.1', dev: false, https: false });
expect(parseArgs(['--lan'], {})).toMatchObject({ host: '0.0.0.0', https: true });
expect(parseArgs(['--https'], {})).toMatchObject({ host: '127.0.0.1', https: true });

// gui/https.selftest.spec.ts
test('with --https the API answers over HTTPS signed by the local CA', ...)
  // s = startTestServer(root, {}, ['--https']); ca = fs.readFileSync(root/.cache/tls/ca.crt)
  // https.get(`${s.httpsUrl}/api/overview`, { ca }) → 200 (no rejectUnauthorized override)
  // the same server's http url still answers 200
test('GET /ca.crt downloads the CA over HTTP and HTTPS', ...)
  // status 200, content-type application/x-x509-ca-cert, body starts '-----BEGIN CERTIFICATE-----'
test('without --https there is no HTTPS listener and no CA', ...)
  // startTestServer(root) → httpsUrl undefined; GET /ca.crt → 404; no root/.cache/tls folder
test('lanUrls lists both kinds', ...)
  // lanUrls(['192.168.1.20'], 5180, true) → { http: ['http://192.168.1.20:5180'], https: ['https://192.168.1.20:5181'] }
  // lanUrls(['192.168.1.20'], 5180, false).https → []

// gui/tablet.selftest.spec.ts
test('the CA is pushed to the tablet's Download folder', ...)
  // server with ['--https'] and the fake adb; POST /api/tablet/ca → 200 { path: '/sdcard/Download/sql-checker-ca.crt' };
  // FAKE_ADB_DIR/Download/sql-checker-ca.crt equals ca.crt. With FAKE_ADB_STATE=none → 409.
```

- [ ] **Step 2: Run and watch them fail**

Run: `npx playwright test --project=selftest gui/https.selftest.spec.ts gui/server.selftest.spec.ts gui/tablet.selftest.spec.ts`
Expected: FAIL. The new tests fail; `parseArgs` has no `https`.

- [ ] **Step 3: Implement.**
  - **`startServer`:** calls `ensureTls({ ips: lanIPv4() })` before listening, only when `https`, so a broken
    `openssl` fails the start with its message.
  - **`main()`** prints both LAN addresses: `on the LAN: http://<ip>:5180 (PC)` and
    `on the LAN: https://<ip>:5181 (tablet app)`, plus `tablet: install https://<ip>:5181/ca.crt once`.
  - **Settings page** (section `network`), when `httpsUrls` is non-empty:
    - the HTTPS addresses under "אפליקציית הטאבלט";
    - a link "הורדת תעודת האבטחה" (`/ca.crt`);
    - a button "שליחת התעודה לטאבלט (adb)" with `data-k="push-ca"`;
    - the Android steps as an `ol`: Settings → אבטחה ופרטיות → הגדרות אבטחה נוספות → התקנה מאחסון המכשיר →
      תעודת CA, then open the HTTPS address in Chrome → תפריט → התקנת אפליקציה.
  - **`CLAUDE.md`:**
    - add `openssl` to the prerequisites;
    - under Commands, `npm run gui` gains `[--https]`;
    - under GUI, one line: "`--lan` also serves HTTPS on port+1 for the tablet app (`gui/tls.ts`, CA in
      `.cache/tls/`)".

- [ ] **Step 4: Run and watch them pass.** Same command. Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add gui/server.ts gui/test-server.ts gui/api/settings.ts gui/client/pages/settings.ts gui/tablet.ts gui/api/tablet.ts gui/*.selftest.spec.ts CLAUDE.md
git commit -m "feat: HTTPS listener for the tablet with --lan; CA download and push to the tablet"
```

---

### Task 3: PWA shell — manifest, icons, service worker, app mode

**Files:**
- Create:
  - `gui/public/manifest.webmanifest`, `gui/public/sw.js`;
  - `gui/public/icons/icon.svg`, `gui/public/icons/icon-192.png`, `gui/public/icons/icon-512.png`,
    `gui/public/icons/maskable-512.png`;
  - `tools/make-icons.ts`, `gui/client/app-mode.ts`, `gui/pwa.selftest.spec.ts`.
- Modify: `gui/server.ts` (`registerShellRoutes`), `gui/public/index.html`, `gui/client/main.ts`

**Interfaces:**
- Produces:
  - **Routes:**
    - `GET /manifest.webmanifest` (`application/manifest+json`);
    - `GET /sw.js` (`text/javascript`, `Cache-Control: no-cache`);
    - `GET /icons/:file`, only the four names above.
  - **`gui/client/app-mode.ts`:**
    - `export function isApp(): boolean` (`new URLSearchParams(location.search).get('app') === '1'`);
    - `export function startAppMode(): void`: in app mode only, registers `/sw.js` (scope `/`), adds class
      `app-mode` to `<html>`, and holds a screen wake lock while visible (requested again on `visibilitychange`).
  - **Manifest fields:**
    - `name: "בודק מטלות SQL"`, `short_name: "בודק SQL"`, `lang: "he"`, `dir: "rtl"`;
    - `start_url: "/?app=1#/tablet"`, `scope: "/"`, `display: "fullscreen"`;
    - `background_color` and `theme_color` from `app.css`'s page and accent colours;
    - the 3 PNG icons (the maskable one with `purpose: "maskable"`).
  - **`sw.js`:**
    - `install` → `skipWaiting()`; `activate` → `clients.claim()`;
    - `fetch`: a `navigate` request whose network fetch fails gets the Hebrew offline page (inline HTML: "אין חיבור
      למחשב – בדקו שהבודק פועל ושהטאבלט באותה רשת", a "נסו שוב" button that reloads);
    - all other requests are left to the browser (no `respondWith`).

- [ ] **Step 1: Write the failing tests** in `gui/pwa.selftest.spec.ts`. They run against `startTestServer` on
  `http://127.0.0.1`, which is a secure context.

```ts
test('the manifest describes an installable full-screen app', ...)
  // GET /manifest.webmanifest → 200, content-type application/manifest+json; JSON: start_url '/?app=1#/tablet',
  // display 'fullscreen', scope '/'; each icon src → 200 image/png and its IHDR width/height equal its `sizes`
test('index.html links the manifest', ...)  // page.locator('link[rel=manifest]') has href '/manifest.webmanifest'
test('the service worker registers in app mode only', ...)
  // page A goto `${url}/?app=1#/` → await page.evaluate(() => navigator.serviceWorker.ready.then(r => r.scope)) === `${url}/`
  // fresh context, page B goto `${url}/#/` → (await navigator.serviceWorker.getRegistrations()).length === 0 after 1 s
test('with the server stopped, the app shows the offline page', ...)
  // app-mode page, wait for navigator.serviceWorker.controller (reload once), server.stop(), page.reload()
  // → text 'אין חיבור למחשב' visible
test('the service worker caches nothing', ...)
  // after loading app mode and a grades page: await page.evaluate(() => caches.keys()) → []
test('app mode keeps the screen on', ...)
  // addInitScript stubs navigator.wakeLock.request to record its argument; goto ?app=1 → recorded ['screen'];
  // without ?app=1 → []
```

- [ ] **Step 2: Run and watch them fail**

Run: `npx playwright test --project=selftest gui/pwa.selftest.spec.ts`
Expected: FAIL (404 for the manifest).

- [ ] **Step 3: Implement.**
  - **Icons:**
    - `icon.svg` is a simple mark: a page with a pen stroke, in the accent colour.
    - `tools/make-icons.ts` (run once: `npx tsx tools/make-icons.ts`) opens Chromium and sets the page to each size.
      It screenshots the SVG at 192 and 512, and the maskable one with 20% padding on the background colour.
    - The PNGs are committed.
  - **`index.html`:** `<link rel="manifest" href="/manifest.webmanifest">` and `<meta name="theme-color" …>`.
  - **`main.ts`:** calls `startAppMode()` before the first `render()`.

- [ ] **Step 4: Run and watch them pass.** Same command. Expected: 6 passed.

- [ ] **Step 5: Commit**

```bash
git add gui/public gui/server.ts gui/client/app-mode.ts gui/client/main.ts tools/make-icons.ts gui/pwa.selftest.spec.ts
git commit -m "feat: installable app shell for the tablet (manifest, icons, service worker, wake lock)"
```

---

### Task 4: Focus API and the PC announcing the open group

**Files:**
- Create: `gui/api/focus.ts`, `gui/client/focus.ts`, `gui/focus.selftest.spec.ts`
- Modify: `gui/events.ts`, `gui/server.ts`, `gui/client/grades/page.ts`, `gui/client/doc/view.ts`,
  `gui/test-fixtures.ts`

**Interfaces:**
- Produces:
  - **`GuiEvent`** gains `| { type: 'focus'; exercise: string; group: string }`.
  - **`gui/shared/focus.ts`:** `export interface Focus { exercise: string; group: string; at: string }`.
  - **`registerFocusApi(router: Router, hub: EventHub)`:**
    - `GET /api/focus` → `{ focus: Focus | null }`.
    - `PUT /api/focus` body `{ exercise, group }`:
      - `exerciseParam(exercise)`;
      - the group must be a name in the exercise's results (`r.group ?? r.id`; read them the way the grades API
        does), else 404 'אין קבוצה כזו';
      - sets the focus, broadcasts, and answers `{ focus }`.
  - **`gui/client/focus.ts`:** `export function announceFocus(exercise: string, group: string): void`. Debounced
    300 ms; a no-op when `isApp()`; failures are ignored (following is best effort).
  - **`DocViewDeps`** gains `shown(name: string): void`, called by `DocView.show`. `page.ts` passes
    `shown: (n) => announceFocus(exercise, n)`. `setOpen(name)` calls `announceFocus` when `name` is non-null.
  - **`gui/test-fixtures.ts`:** `export function addSubmission(root: string, id: string, group: string): void`. It
    adds a second submission (manifest entry, `main.pdf`, results row with `group`).

- [ ] **Step 1: Write the failing tests** in `gui/focus.selftest.spec.ts`.

```ts
test('PUT /api/focus sets the focus and broadcasts it', ...)
  // a page with `new EventSource('/api/events')` collecting messages; PUT {exercise:'ex1', group:SUB_ID} with X-Grader
  // → 200; GET → focus.group === SUB_ID; the page received {type:'focus', exercise:'ex1', group:SUB_ID}
test('PUT /api/focus refuses an unknown group or exercise, and a request without X-Grader', ...)
  // group 'nope' → 404 and GET still null and no focus message; exercise 'ex9' → 404; no X-Grader → 403
test('opening a group on the PC announces it, once for quick steps', ...)
  // addSubmission(root, '234567', 'B'); count PUT /api/focus requests via page.on('request');
  // open row SUB_ID then row 'B' within 100 ms → after 600 ms exactly 1 PUT and GET focus.group === 'B'
  // switching to the document view and pressing next announces the shown group
test('the app does not announce', ...)
  // goto `${url}/?app=1#/ex/ex1/grades`, open a row → no PUT /api/focus after 600 ms
```

- [ ] **Step 2: Run and watch them fail.**

Run: `npx playwright test --project=selftest gui/focus.selftest.spec.ts`
Expected: FAIL (404 on /api/focus).

- [ ] **Step 3: Implement**, as the interfaces say.

- [ ] **Step 4: Run and watch them pass**, and the grades tests still pass.

Run: `npx playwright test --project=selftest gui/focus.selftest.spec.ts gui/ui.selftest.spec.ts gui/doc-view.selftest.spec.ts`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add gui/api/focus.ts gui/shared/focus.ts gui/client/focus.ts gui/events.ts gui/server.ts gui/client/grades/page.ts gui/client/doc/view.ts gui/test-fixtures.ts gui/focus.selftest.spec.ts
git commit -m "feat: the PC announces the group it opens (focus API)"
```

---

### Task 5: The app follows the PC

**Files:**
- Modify:
  - `gui/client/focus.ts`, `gui/client/events.ts`, `gui/client/main.ts`;
  - `gui/client/grades/page.ts`, `gui/client/doc/view.ts`, `gui/client/doc/tools.ts`;
  - `gui/public/app.css`, `gui/focus.selftest.spec.ts`, `CLAUDE.md`.

**Interfaces:**
- Consumes:
  - `GET /api/focus`, the `focus` event (Task 4);
  - `isApp()` (Task 3);
  - `DocView.show`.
- Produces:
  - **`gui/client/events.ts`:** `export function onReconnect(fn: () => void): () => void`. It runs on every
    EventSource `open` after the first.
  - **`gui/client/focus.ts`:**
    - `export function followEnabled(): boolean`, `export function setFollow(on: boolean): void` (localStorage
      `grader.followPc`, default on);
    - `export function followTarget(fn: ((f: Focus) => boolean) | undefined): void`, which the grades page sets while
      mounted;
    - `export function startFollowing(): void`, called in app mode from `startAppMode`:
      - on a `focus` event, on `onReconnect`, on `visibilitychange → visible`, and on `setFollow(true)`, it reads the
        focus (event payload or `GET /api/focus`);
      - when following is on, it offers the focus to the target;
      - if there is no target, or the target returns false (another exercise), it sets
        `location.hash = #/ex/<ex>/grades/<group>/doc`;
    - `export function lastFocus(): Focus | undefined`, for Task 7's share page.
  - **`DocView.follow(name: string): void`:**
    - shows `name` now, or once the view is idle:
      - no tool gesture in progress (`attachTools` gains `ToolOptions.onIdle(): void`, called when the last gesture
        ends, and returns `{ detach(): void; busy(): boolean }` instead of a bare function);
      - no `input`, `textarea` or `[contenteditable]` inside the panel has focus (waits for the panel's `focusout`);
    - the latest call wins;
    - it closes the picker and the card first.
  - **The grades page** sets `followTarget((f) => f.exercise === exercise && (setView('doc', f.group), true))`, via
    `doc.follow` when already in the document view, and clears it in `dispose`.
  - **The document view toolbar,** in app mode only: a toggle button `data-k="follow-pc"` "מעקב אחרי המחשב"
    (`aria-pressed`).
  - **Route `#/tablet`** (`main.ts`): `GET /api/focus` → `location.replace('#/ex/<ex>/grades/<group>/doc')`; with no
    focus, `location.replace('#/ex/<first exercise of /api/overview>/grades')`.

- [ ] **Step 1: Write the failing tests** (append to `gui/focus.selftest.spec.ts`).
  - Setup: `addSubmission(root, '234567', 'B')`; an `app` page at `${url}/?app=1#/ex/ex1/grades/${SUB_ID}/doc`.
  - `putFocus(group)` is a test helper doing the PUT.

```ts
test('the app follows the PC to another group', ...)
  // server started with ['--https']; the PC page on s.url (HTTP) and the app page on s.httpsUrl in a context with
  // ignoreHTTPSErrors: true (two origins, one server). Opening row B on the PC page → app hash becomes
  // '#/ex/ex1/grades/B/doc' and the doc title shows group B
test('a focus during a pen stroke waits for the stroke to end', ...)
  // app: pen tool, dispatch pointerdown + moves (no up); putFocus('B'); after 500 ms hash still shows SUB_ID;
  // dispatch pointerup → hash shows B; the marks file of SUB_ID has 1 ink mark
test('a focus while typing a note waits until the field is left, and the note is kept', ...)
  // app: focus a note field in the panel, type 'הערה'; putFocus('B') → stays; blur → moves to B;
  // grade-edits.json has the note on SUB_ID's group
test('a focus closes the comment picker', ...)   // picker open → putFocus('B') → .picker count 0, hash shows B
test('with following off nothing moves; turning it on catches up', ...)
  // click follow-pc (off) → putFocus('B') → stays; click again (on) → moves to B
test('coming back to the app catches up on a missed focus', ...)
  // app.route('**/api/events', r => r.abort()) before goto; putFocus('B'); dispatch visibilitychange → moves to B
test('the PC never follows', ...)  // pc page (no ?app=1) on SUB_ID doc; putFocus('B') from the API → pc stays
test('#/tablet opens the PC's group, or the grades list without one', ...)
```

- [ ] **Step 2: Run and watch them fail.**

Run: `npx playwright test --project=selftest gui/focus.selftest.spec.ts`
Expected: the new tests FAIL.

- [ ] **Step 3: Implement**, as the interfaces say. In `CLAUDE.md`'s GUI section, add one line: "The tablet app
  (`?app=1`) follows the group opened on the PC (`gui/api/focus.ts`, `gui/client/focus.ts`)".

- [ ] **Step 4: Run and watch them pass**, plus the document-view tests (they use `attachTools`):

Run: `npx playwright test --project=selftest gui/focus.selftest.spec.ts gui/doc-view.selftest.spec.ts`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add gui/client gui/public/app.css gui/focus.selftest.spec.ts CLAUDE.md
git commit -m "feat: the tablet app follows the group opened on the PC, never mid-stroke or mid-typing"
```

---

### Task 6: Faster ink (low-latency canvas, predicted points)

**Files:**
- Modify: `gui/client/doc/tools.ts`, `gui/client/doc/pages.ts`, `gui/public/app.css`,
  `gui/doc-view.selftest.spec.ts`

**Interfaces:**
- Produces:
  - **`PagesView.inkCanvas(page: number): CanvasRenderingContext2D | undefined`.** A canvas over that page, sized to
    its box × `devicePixelRatio`, with context `getContext('2d', { desynchronized: true })` (a plain 2d context when
    the option is refused). It is created lazily and cleared by `clearInk(page)`.
- The ink gesture draws on it:
  - It keeps a `Path2D` of the stroke (coalesced points).
  - On each move it clears the canvas and strokes the path, plus a tail through `e.getPredictedEvents?.()` that is
    not added to the path.
  - Line width follows pressure as `inkSvg` does.
  - On `pointerup` the mark is saved exactly as today, and the canvas is cleared.
- Box and eraser keep the SVG live layer.

- [ ] **Step 1: Write the failing tests** (in `gui/doc-view.selftest.spec.ts`).

```ts
test('a pen stroke is drawn on a low-latency canvas and saved as before', ...)
  // addInitScript wraps HTMLCanvasElement.prototype.getContext to record its options
  // stroke with { up: false } → recorded options include { desynchronized: true }; the canvas has painted pixels
  // (sum of alpha via getImageData > 0); no '.doc-live polyline'; pointerup → marks has 1 ink mark, canvas alpha sum 0
test('predicted points are drawn but not saved', ...)
  // addInitScript: PointerEvent.prototype.getPredictedEvents = function () { return [new PointerEvent('pointermove',
  //   { clientX: this.clientX + 200, clientY: this.clientY, pointerType: 'pen' })]; }
  // the saved ink's points all lie within the drawn line's x-range (none near the +200 px prediction)
```

- [ ] **Step 2: Run and watch them fail.**

Run: `npx playwright test --project=selftest gui/doc-view.selftest.spec.ts -g "low-latency|predicted"`
Expected: FAIL.

- [ ] **Step 3: Implement**, as the interfaces say.

- [ ] **Step 4: Run all document-view tests.**

Run: `npx playwright test --project=selftest gui/doc-view.selftest.spec.ts`
Expected: all pass (the existing stroke, undo, eraser and palm tests included).

- [ ] **Step 5: Commit**

```bash
git add gui/client/doc gui/public/app.css gui/doc-view.selftest.spec.ts
git commit -m "feat: pen strokes draw on a low-latency canvas with predicted points"
```

---

### Checkpoint: on the tablet, with the grader

Manual, not code. The executor asks the grader, then records the answers in the spec under "Spike results (PWA)". The
grader:
1. Restarts their GUI on this branch (`./start.sh`).
2. Taps "שליחת התעודה לטאבלט" on the settings page, or downloads `/ca.crt`, and installs it as a CA certificate.
3. Opens `https://<ip>:5181/?app=1` in Chrome: is there **no certificate warning** (spec unknown 1)? Then Chrome menu →
   Install app: does it install and open full screen from its icon (unknown 2)?
4. In My Files, shares any PDF to Samsung Notes. Does Notes open it? After writing on it, does Notes' share/export
   offer "PDF" through the share sheet, and with which file name (unknown 3)?
5. Draws with the S Pen in the app: does the ink keep up better than before (unknown 4, for the record only)?

- **If 3 fails because of the name constraints:** stop and ask the grader whether to make a CA without them (the spec
  requires their consent).
- **If 4 fails:** Task 7 is dropped (ruling: adb stays the only route); go to the final review.

---

### Task 7: Samsung Notes through the share sheet

**Files:**
- Create: `gui/doc/tablet-copy.ts`, `gui/client/pages/share.ts`, `gui/share.selftest.spec.ts`
- Modify:
  - `gui/api/tablet.ts`, `gui/public/sw.js`, `gui/public/manifest.webmanifest`;
  - `gui/client/main.ts`, `gui/client/doc/view.ts`, `gui/tablet.selftest.spec.ts`.

**Interfaces:**
- Consumes:
  - `basePdf`, `readablePages` (`gui/doc/doc-info.ts`), `setTablet`, `loadMarks` (`gui/doc/marks.ts`);
  - `lastFocus()` (Task 5), `isApp()` (Task 3).
- Produces:
  - **`export async function storeTabletCopy(ex: string, id: string, temp: string): Promise<{ pulledAt: string }>`**
    - Refuses an unreadable PDF: 400 'הקובץ מהטאבלט אינו PDF תקין'; the temp file is removed and the old copy kept.
    - Renames `temp` onto `tabletCopyFile` and sets `{ pushedAt (kept), pulledAt, sha256 }`.
    - The adb `pull` route uses it instead of its own copy of these steps.
  - **New routes:**
    - `GET …/submissions/:id/tablet/pdf` serves `basePdf` (`application/pdf`; 404 'אין קובץ PDF להגשה זו').
    - `POST …/submissions/:id/tablet/shared` sets `pushedAt` to now.
    - `PUT …/submissions/:id/tablet/copy`: body `application/pdf` read with `readRaw(req, 100 MB)` into
      `tempNear(file)`, then `storeTabletCopy`, then a `marks` broadcast; answers `{ pulledAt }`.
  - **Manifest:** `share_target: { action: '/share-target', method: 'POST', enctype: 'multipart/form-data', params: {
    files: [{ name: 'pdf', accept: ['application/pdf', '.pdf'] }] } }`.
  - **`sw.js`:** a POST to `/share-target` is answered in the worker:
    - it reads `formData()`, puts the first file into cache `share` as `/shared/latest`, with header `X-Name` (the
      file name);
    - it responds with `Response.redirect('/?app=1#/share', 303)`.

    It is the only thing ever cached, and the share page deletes it after use. Task 3's "caches nothing" test changes
    to "caches nothing but a pending share".
  - **`#/share` page:**
    - It reads the cached file. With none: "אין קובץ ששותף".
    - It matches `X-Name` against `/(ex\d+)-(m?\d{3,9})/`. With a match, it shows "לשמור כעותק מהטאבלט של <group>?".
      Otherwise it shows a group `select` (the exercise's groups; `lastFocus()` preselected).
    - "שמירה" (`data-k="share-save"`) PUTs the file, deletes the cache entry and opens that group's document view on
      the tablet layer.
  - **Document view, app mode, when `navigator.canShare?.({ files: [pdf] })`:**
    - a button `data-k="tablet-share"` "פתיחה ב-Samsung Notes (שיתוף)" in the tablet group;
    - the PDF is fetched as a Blob in `show()`, so the tap keeps its user activation;
    - the tap calls `navigator.share({ files: [new File([blob], '<ex>-<id>.pdf', { type: 'application/pdf' })] })`
      and then `POST …/tablet/shared`; an `AbortError` (cancelled) is silent.

- [ ] **Step 1: Write the failing tests.**

```ts
// gui/share.selftest.spec.ts
test('PUT tablet/copy stores a PDF as the tablet copy', ...)
  // body = textPdf(...) with Content-Type application/pdf and X-Grader → 200; annotations/<id>.tablet.pdf equals it;
  // GET …/doc → tabletPages present
test('PUT tablet/copy refuses a non-PDF and keeps the old copy', ...)  // 400; old copy bytes unchanged
test('PUT tablet/copy needs X-Grader', ...)  // 403
test('GET tablet/pdf serves the tablet copy when there is one, else main.pdf', ...)
test('a share from Samsung Notes lands on the share page and is saved', ...)
  // app-mode page controlled by the service worker; inject <form method=post action=/share-target enctype=multipart/form-data>
  // with <input type=file name=pdf>, setInputFiles({ name: `ex1-${SUB_ID}.pdf`, mimeType: 'application/pdf', buffer }), submit
  // → hash '#/share', text contains the group; click share-save → tablet copy stored; document view on the tablet layer;
  // caches 'share' empty
test('a shared file with an unknown name asks for the group', ...)  // name 'note.pdf' → select shown, preselected lastFocus
test('the share button hands the PDF to the share sheet', ...)
  // addInitScript stubs navigator.canShare → true and navigator.share recording files; app mode doc view;
  // click tablet-share → one File named `ex1-${SUB_ID}.pdf`, type application/pdf, size > 0; marks file tablet.pushedAt set
test('without ?app=1 there is no share button', ...)

// gui/tablet.selftest.spec.ts: the existing pull tests stay as they are (they now go through storeTabletCopy).
```

- [ ] **Step 2: Run and watch them fail.**

Run: `npx playwright test --project=selftest gui/share.selftest.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**, as the interfaces say.

- [ ] **Step 4: Run the share, tablet, PWA and document-view tests.**

Run: `npx playwright test --project=selftest gui/share.selftest.spec.ts gui/tablet.selftest.spec.ts gui/pwa.selftest.spec.ts gui/doc-view.selftest.spec.ts`
Expected: all pass.

- [ ] **Step 5: Full suite, then commit.**

Run: `npx tsc --noEmit && npm run selftest`
Expected: exit 0, all passed.

```bash
git add gui/doc/tablet-copy.ts gui/client/pages/share.ts gui/share.selftest.spec.ts gui/api/tablet.ts gui/public gui/client gui/tablet.selftest.spec.ts
git commit -m "feat: open a submission in Samsung Notes and take the handwritten copy back through the share sheet"
```
