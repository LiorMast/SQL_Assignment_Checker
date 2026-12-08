// @ts-check
// The tablet app's service worker (registered in app mode only, gui/client/app-mode.ts). It caches nothing: the tablet
// always talks to the PC. When the PC can't be reached, a page load gets a short Hebrew page instead of Chrome's error.
// The one exception is a PDF shared to the app (the manifest's share_target, e.g. a note from Samsung Notes): it is kept
// in the 'share' cache until the share page (#/share) uploads it and deletes that cache.
/// <reference lib="webworker" />
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

const OFFLINE = `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>אין חיבור למחשב</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: system-ui, sans-serif; background: #f6f6f3; color: #1d1d1b; }
  main { text-align: center; padding: 24px; }
  button { font: inherit; padding: 12px 28px; border: 0; border-radius: 10px; background: #3b5bdb; color: #fff; }
</style></head>
<body><main>
  <h1>אין חיבור למחשב</h1>
  <p>בדקו שהבודק פועל במחשב ושהטאבלט באותה רשת.</p>
  <button type="button" onclick="location.reload()">נסו שוב</button>
</main></body></html>`;

const SHARE_CACHE = 'share';

sw.addEventListener('install', () => void sw.skipWaiting());
sw.addEventListener('activate', (event) => event.waitUntil(sw.clients.claim()));
sw.addEventListener('fetch', (event) => {
  if (event.request.method === 'POST' && new URL(event.request.url).pathname === '/share-target') {
    event.respondWith(receiveShare(event.request));
    return;
  }
  if (event.request.mode !== 'navigate') return; // everything else goes to the network, untouched
  event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});

/**
 * Keeps the shared file for the share page and sends the app there. The name goes URI-encoded in a header (a header
 * can't hold Hebrew).
 * @param {Request} request
 */
async function receiveShare(request) {
  try {
    const form = await request.formData();
    const file = form.getAll('pdf').find((f) => f instanceof File);
    if (file) {
      const cache = await caches.open(SHARE_CACHE);
      const headers = { 'Content-Type': file.type || 'application/pdf', 'X-Name': encodeURIComponent(file.name) };
      await cache.put('/shared/latest', new Response(file, { headers }));
    }
  } catch {
    // Nothing kept: the share page says nothing was shared.
  }
  return Response.redirect('/?app=1#/share', 303);
}
