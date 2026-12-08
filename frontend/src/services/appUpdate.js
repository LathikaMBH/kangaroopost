// Loads a new version of the app without the user clearing anything. The service worker takes over as soon as a new
// version is downloaded (skipWaiting + clientsClaim); the page then reloads at a safe moment so it runs the new code:
// right after the app was opened, or when it comes back to the foreground. Never while a rider is on the delivery
// screen: the reload waits until they leave it.
const FRESH_MS = 15000;                       // this soon after opening, nothing is lost by reloading
const CHECK_EVERY_MS = 60 * 60 * 1000;        // look for a new version this often while the app stays open
const busy = () => location.pathname.startsWith('/rider/navigate');

export function registerAppUpdate() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  const opened = Date.now();
  let hadController = !!navigator.serviceWorker.controller, pending = false, waitTimer = null;

  const reloadIfSafe = (now) => {
    if (!pending || busy() || !(now || Date.now() - opened < FRESH_MS)) return;
    pending = false; location.reload();
  };

  navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(reg => {
    setInterval(() => reg.update().catch(() => {}), CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      reloadIfSafe(true);
      reg.update().catch(() => {});
    });
  }).catch(() => {});

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; }   // first install: the page already runs this version
    pending = true;
    reloadIfSafe(false);
    // on the delivery screen: reload once the rider leaves it
    if (pending && busy() && !waitTimer) waitTimer = setInterval(() => { if (!busy()) { clearInterval(waitTimer); reloadIfSafe(true); } }, 5000);
  });
}
