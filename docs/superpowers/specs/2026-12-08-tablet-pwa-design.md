# Tablet app (PWA) — design

## Intent

The grader marks submissions on a Galaxy Tab S6 Lite with the S Pen. The PC runs the GUI (`npm run gui -- --lan`, via
`start.sh`). The tablet opens that GUI in Chrome.

The grader wants a tablet app that:
- feels like an app;
- uses the S Pen well;
- works fully with the grading module (submissions, marks, grades, the comment bank);
- **follows the PC:** opening a submission on the PC opens the same submission on the tablet.

The tablet is always on the same local network as the PC. No login (the grader's decision).

## Goals

1. **Installable app.** Chrome on the tablet installs the GUI as an app: its own icon, full screen with no browser bar,
   opening straight into the grades tab's document view. The screen stays on while it is open.
2. **Follow the PC.** When a group is opened on the PC (a list row or the document view), the tablet shows that group
   in the document view.
   - One way only: PC → tablet.
   - The tablet has a "follow the PC" switch, on by default.
3. **A secure address on the LAN** (required by goals 1 and 5): HTTPS with a local certificate authority, which the
   grader installs on the tablet once.
4. **Faster ink.** The stroke being drawn appears with less delay.
5. **Samsung Notes through the share sheet**, next to the adb buttons:
   - "Open in Samsung Notes" shares the submission's PDF.
   - Sharing a saved PDF from Samsung Notes to the app stores it as the tablet copy.

## Non-goals

- Offline work, downloading batches, a sync queue. The tablet always reaches the PC.
- A native Android app.
- A login, or any kind of access control beyond what the GUI has today.
- Tablet → PC following.
- Push notifications. They would go through Google's servers, so the tablet follows only while the app is open.

## Anti-goals (a failure even if it works)

- **A CA that could impersonate other sites on the tablet.** Installing a root CA on a personal tablet must not let a
  stolen key forge `google.com`.
- **Following that interrupts the grader.** It must never cut a stroke in half or close a half-typed note, and must
  never lose an unsaved grade edit.
- **A PC browser that changes behaviour.** The PC keeps the address it uses today (it opens the LAN address,
  `http://<LAN IP>:5180`). It is never redirected to HTTPS and needs no certificate.
- **Weakening the CSRF guard** (`X-Grader` on changes, no form posts) to make the share target work.

## Constraints (from CLAUDE.md and earlier decisions)

- Never notify students; nothing here talks to Moodle.
- No new npm dependencies.
- External tools only through `execFile`/`run()`, never a shell.
- Data paths only through `grader/paths.ts`; student and machine data stay git-ignored.
- Hebrew for text the grader sees; English for code comments and CLI output.
- Mutating routes keep requiring `X-Grader`.
- Navigation inside the grades tab uses `history.replaceState`, never the router: it would drop the model, the
  filter/sort and undo.

## Approaches considered

**App form.**
- *Native Android app (Kotlin):* lowest ink latency and background following, but a second codebase that repeats the
  grading panel.
- *PWA:* the existing GUI installed as an app. One codebase. It loses background behaviour and a few milliseconds of
  ink latency.
- **Chosen: PWA** (the grader's decision).

**Secure address.**
- *A:* HTTPS on the LAN with a local CA, installed on the tablet once.
- *B:* Chrome's "treat insecure origin as secure" flag. Install-as-app is uncertain, and it breaks when the IP changes.
- *C:* `adb reverse` to `localhost`. Works only while adb is connected.
- **Chosen: A** (the grader's decision).

**Two listeners or one** (my call; revised after the grader said the PC browser also uses the LAN address).
- With `--lan` the server runs **two listeners**:
  - HTTP on `0.0.0.0:<port>` (5180), exactly as today, for the PC;
  - HTTPS on `0.0.0.0:<port+1>` (5181) for the tablet.
- Only the tablet installs the CA.
- Plain HTTP stays reachable on the LAN, as it is today: no better and no worse.
- Optional: the PC's browser can import the same CA and use 5181 too; nothing requires it.
- Rejected: one port that sniffs the protocol from the first byte. More moving parts for no gain.
- Rejected: HTTPS only. The PC would need the CA installed in its browser.

## Design

### 1. Certificates — `gui/tls.ts`

- Generated with `openssl` (3.x; added to the prerequisites) through `execFile`. Files live in a data folder under
  `.cache/tls/` (a `paths.ts` helper; `.cache` is git-ignored). Keys are written mode 0600.
- **CA** (`ca.key`, `ca.crt`):
  - created once, on the first `--lan` start; valid 10 years;
  - `basicConstraints=critical,CA:TRUE,pathlen:0`, `keyUsage=critical,keyCertSign,cRLSign`;
  - **name constraints** (anti-goal 1): permitted only the private IPv4 ranges (10/8, 172.16/12, 192.168/16,
    127/8) and the DNS name `localhost`. A leaked key can sign nothing else.
  - The subject names the machine, so the grader recognises it in Android's list.
- **Server certificate:**
  - issued on every `--lan` start for the current addresses: `localhost`, `127.0.0.1` and every `lanIPv4()`;
  - valid 1 year; `extendedKeyUsage=serverAuth`.
  - A new DHCP address therefore needs nothing on the tablet.
  - Names in `GUI_HOSTS` are not added (they would fall outside the name constraints); this is documented.
- Deleting `.cache/tls/` makes a new CA, which must then be installed on the tablet again. Nothing deletes it
  automatically.

### 2. Server — `gui/server.ts`

- `parseArgs` unchanged (`--lan`). `startServer` gains an optional TLS listener:
  - `--lan` → HTTP on `0.0.0.0:port` as today, plus HTTPS (`node:https`, the same `requestHandler`) on
    `0.0.0.0:port+1`.
  - Without `--lan`, only HTTP on localhost, as today.
- Startup prints both LAN addresses: `http://<ip>:5180` (PC) and `https://<ip>:5181` (tablet app), and where to
  get the CA.
- `GET /ca.crt` serves the CA certificate (`application/x-x509-ca-cert`) on both listeners, so it can be downloaded
  before it is trusted (the HTTPS warning is clicked through once). The settings page also offers pushing it over adb
  to `/sdcard/Download/` when a tablet is connected.
- The settings page's LAN section shows:
  - the HTTPS addresses;
  - "הורדת תעודת האבטחה";
  - the Android install steps in Hebrew (Settings → Security and privacy → More security settings → Install from device
    storage → CA certificate);
  - then "open the address in Chrome → Install app".

### 3. PWA shell

- `GET /manifest.webmanifest`:
  - `name`/`short_name` from the app name, `lang: he`, `dir: rtl`;
  - `start_url: /?app=1#/tablet`, `scope: /`, `display: fullscreen`;
  - theme and background colours from `app.css`;
  - PNG icons 192 and 512 (plus maskable), generated once from an SVG with Playwright's Chromium by
    `tools/make-icons.ts` and committed;
  - `share_target` (see §6).
- `index.html` links the manifest.
- **App mode** is `?app=1` in the address. Hash routing never touches the query, so it survives navigation and
  reloads. Only app mode registers the service worker, follows the PC and keeps the screen on. The PC browser is
  unchanged (anti-goal 3).
- `GET /sw.js` (`Cache-Control: no-cache`, scope `/`):
  - navigations go to the network; when that fails, a small Hebrew page says "אין חיבור למחשב – בדקו שהבודק פועל"
    with a retry button;
  - `/api/*` and images are never cached;
  - the share-target POST is handled as in §6.
- `#/tablet` route: opens the document view of the PC's current group (`GET /api/focus`). With none, it opens the
  first exercise's grades tab in the document view (its first group).
- Screen Wake Lock while the app is visible; requested again on `visibilitychange`.

### 4. Follow the PC

- **Server** (`gui/api/focus.ts`): in-memory `focus = { exercise, group, at }`, lost on restart.
  - `PUT /api/focus` (`X-Grader`; the group must exist) sets it and broadcasts
    `{ type: 'focus', exercise, group }` (a new `GuiEvent`).
  - `GET /api/focus` returns it, or `null`.
- **PC:** the grades tab announces after `setOpen(name)` with a name and after `doc.show(name)`.
  - Not in app mode (only the PC leads).
  - Debounced 300 ms, so stepping quickly through groups sends the last one.
- **Tablet** (app mode, switch on):
  - **With a focus event:**
    - If the grades tab of that exercise is mounted, it calls its own document view's `show(group)`, which keeps the
      model, filter and undo (`replaceState`).
    - Otherwise it sets the hash to `#/ex/<ex>/grades/<group>/doc` (the router mounts the tab).
  - **Never interrupts:**
    - While a pen/box/eraser gesture is active, the latest focus waits and is applied on its `pointerup`.
    - While a text field in the panel has focus, it is applied when the field loses focus.
    - Pending grade edits are flushed by `show()` as on prev/next.
    - The picker and the pin card close.
  - **Catch up:** on `visibilitychange → visible`, on the event stream reconnecting, and when the switch is turned on,
    the tablet asks `GET /api/focus` and follows.
  - **The switch:** "מעקב אחרי המחשב" in the document view's toolbar, stored in `localStorage`.

### 5. Faster ink — `gui/client/doc/tools.ts`

- While a pen stroke is drawn, the live stroke is painted on a canvas over its page, a plain `getContext('2d')`. It
  uses coalesced points, plus `getPredictedEvents()` drawn as a tail that is replaced on each move.
- Not `{ desynchronized: true }`: on the Galaxy Tab S6 Lite (Brave, Chromium 158) such a canvas showed its transparent
  pixels black, so the page turned black while drawing and stayed black (spike item 4).
- On `pointerup`, the stroke is committed as today (an SVG mark, `MarksStore.add`) and the canvas is cleared.
- Box and eraser keep the SVG live layer.

### 6. Samsung Notes through the share sheet

- **Send.** "פתיחה ב-Samsung Notes (שיתוף)" in the tablet group:
  - The PDF (the tablet copy if pulled, else `main.pdf`; the same `basePdf` as the adb push) comes from
    `GET …/submissions/:id/tablet/pdf`.
  - It is fetched when the group is shown, so the tap still has the user activation `navigator.share` needs.
  - It is shared as `<ex>-<id>.pdf`, and `tablet.pushedAt` is recorded (`POST …/tablet/shared`).
  - Ruling: this relaxes "the browser gets only PNGs". That rule exists so the app never *parses* a student PDF in its
    origin; a blob handed to the share sheet is never parsed. The PDF is fetched with `X-Grader`, and the route is a
    GET without side effects.
- **Receive.**
  - The manifest's `share_target` is a `POST /share-target` (`multipart/form-data`, files `application/pdf`).
  - The service worker answers that POST itself: it never reaches the server, so the server keeps refusing form posts
    (anti-goal 4).
  - The service worker stores the file in Cache Storage and redirects to `/?app=1#/share`.
  - That page:
    - matches the file name against `<ex>-<id>`;
    - else offers the followed or shown group and a group picker;
    - then uploads with `PUT …/submissions/:id/tablet/copy` (`application/pdf`, `X-Grader`, at most 100 MB).
  - The server stores it exactly as `pull` does. `storeTabletCopy(ex, id, tempFile)` is shared by both: a
    `readablePages` check, a rename into place, `pulledAt`/`sha256`, and a broadcast.
- The adb push/pull stays as it is.

## Unknowns to check on the tablet (spike, with the grader)

Each one gates the parts that depend on it.

1. Chrome on Android trusts a user-installed CA for `https://<private IP>:5181`, and accepts its name constraints.
   Gates §1–§3. The fallback is a CA without name constraints, which needs the grader's explicit consent.
2. Chrome installs the app from that address as a real app (WebAPK), with `display: fullscreen`.
3. Samsung Notes appears in the share sheet for a PDF, opens it, and can share the annotated note back as a PDF; and
   which file name it uses. Gates §6. If it fails, §6 is dropped and adb stays the only route.
4. How the ink feels with `desynchronized` plus predicted events, compared with today.

## Spike results (PWA)

Run over adb on 2026-12-08: Galaxy Tab S6 Lite (SM-P613), Android 14. Brave is the default browser. Chrome 120 was
disabled and was turned back on for this app only.

1. **Pass.**
   - The CA, name constraints included, installs through Settings → CA certificate. No screen lock is needed.
   - Brave loads `https://192.168.1.110:5191` with no warning. The page is a secure context and the service worker
     controls it.
   - Chrome loads `https://localhost:5191` (over `adb reverse`) with no warning.
   - At the time of the Chrome test, the PC and the tablet could not reach each other over Wi-Fi: ARP failed in both
     directions, though both reached the router and other hosts. That is a network problem, not a certificate one.
2. **Pass in Chrome, fail in Brave.**
   - Brave refuses ("This app cannot be installed") and only makes a shortcut that opens in a Brave tab.
   - Chrome offers "Install app" and builds a real WebAPK (`org.chromium.webapk.*`). It opens full screen, with no
     browser UI.
   - This was checked on the `localhost` origin. Installing from `https://<LAN IP>:5181` differs only in the origin,
     and is confirmed when the grader installs the real app.
   - The app is used in Chrome; Brave stays the default browser.
3. **Pass.**
   - Samsung Notes 4.4.46 accepts `ACTION_SEND` of `application/pdf`, and `VIEW` of `content://` and `file://` PDFs.
   - In edit mode, ⋮ → Share → "Share note as: PDF file" asks for a format. "Standard PDF" is the one other apps read.
     It then opens the Android share sheet with `<original name>_<yyMMdd_HHmmss>.pdf`, e.g.
     `share-test_261208_222035.pdf`.
   - The app as a share target (§6) passes end to end, against a test data root over `adb reverse`:
     - In the app, "פתיחה ב-Samsung Notes (שיתוף)" opens the share sheet with `ex1-<id>.pdf`.
     - In Notes, "Add to new note" makes a note with no title. Its share back is named `Notes_<yyMMdd_HHmmss>.pdf`,
       which carries no submission id.
     - The app ("בודק SQL") is under "More" in the share sheet, not in the first row.
     - The share page asks which group the file belongs to, with the group open on the PC preselected. "שמירה" stores
       it as `<id>.tablet.pdf` and opens the document view on the tablet layer.
     - A note opened from a pushed file keeps its file name, so the share page names the group itself.
4. **Fail with `desynchronized`, checked 2026-12-09.**
   - The grader reported that the screen turned black with the pen. Reproduced over adb with `input stylus` in Brave:
     the page under a desynchronized canvas showed black during and after the stroke.
   - With the context option off, and nothing else changed, the page stays visible. The plain canvas is used since.
   - How the ink feels is still the grader's to judge.

## Testing

All of it runs as self-tests, in a temp data root.
- **`tls.ts`:**
  - the CA and server certificate are made;
  - the SANs and the name constraints are present (`openssl x509 -text`);
  - a second start reuses the CA;
  - an HTTPS request with the CA as the only trust root succeeds;
  - a certificate for `example.com` signed by the CA is rejected by verification.
- **Server:** `--lan` listens on both (HTTP on every address, as today; HTTPS on port+1); `GET /ca.crt`; without
  `--lan` there is no HTTPS listener.
- **Manifest and service worker** (Chromium on `http://127.0.0.1`, a secure context):
  - the manifest parses and has the fields;
  - the service worker registers only with `?app=1`;
  - the offline page appears when the server stops;
  - `/api` is not cached.
- **Focus:**
  - two browser pages (PC over HTTP and `?app=1` over HTTPS, so the two origins share the server's focus): opening a group on the PC moves the app;
  - a stroke in progress delays it until `pointerup`;
  - the switch turned off stops following, and turned on catches up;
  - a reconnect catches up;
  - the PC page never follows.
- **Ink:** a pen stroke still saves the same mark, and the canvas is empty after `pointerup`.
- **Share:**
  - the share-target POST is answered by the service worker and lands on `#/share` with the file;
  - the upload route stores the tablet copy, refuses a non-PDF and needs `X-Grader`;
  - the send button calls `navigator.share` with a PDF file (stubbed in the test).

## Left to the builder

- File and module splits beyond those named.
- Debounce and timing values.
- The icon artwork.
- The offline page's look.
- The exact Hebrew wording of the new labels, matching the GUI's style.
