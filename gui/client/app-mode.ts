// The tablet app is the same client opened with `?app=1` (the manifest's start_url; hash routing never touches the
// query, so it stays). Only app mode registers the service worker and keeps the screen on: the PC's tab is unchanged.

export function isApp(): boolean {
  return new URLSearchParams(location.search).get('app') === '1';
}

export function startAppMode(): void {
  if (!isApp()) return;
  document.documentElement.classList.add('app-mode');
  // Missing over plain http on the LAN (not a secure context): the app then runs without it.
  navigator.serviceWorker?.register('/sw.js', { scope: '/' }).catch(() => {});
  keepScreenOn();
}

/** A screen wake lock while the app is visible; the browser drops it when hidden, so it is asked again on return. */
function keepScreenOn(): void {
  if (!('wakeLock' in navigator)) return;
  let lock: WakeLockSentinel | undefined;
  const request = async () => {
    if (lock || document.visibilityState !== 'visible') return;
    try {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => (lock = undefined));
    } catch {
      // Refused (battery saver): the screen dims as usual.
    }
  };
  document.addEventListener('visibilitychange', () => void request());
  void request();
}
