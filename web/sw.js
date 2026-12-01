// Daybook offline helper (service worker).
// Always tries the computer first. If it can't be reached (computer off, Tailscale disconnected),
// it shows the last saved copy of the app and your items instead, marked as offline.
// Browsers only allow this on a secure (https) address or on the computer itself.

const CACHE = 'daybook-offline-v2';
const SHELL = [
  '/', '/styles.css', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png',
  '/js/app.js', '/js/core.js', '/js/today.js', '/js/calendar.js', '/js/tracker.js', '/js/add.js',
  '/js/settings.js', '/js/editor.js', '/js/plan.js', '/js/parser.js', '/js/weather.js', '/js/ask.js', '/js/history.js',
];
const SAVED_API = ['/api/items', '/api/settings', '/api/week'];
const NEVER = ['/login', '/logout', '/feed/', '/share/', '/sw.js'];
const TIMEOUT_MS = 7000;

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL).catch(() => {});
    // Save your items now too: on the very first visit the app loads them before this helper is running.
    for (const path of SAVED_API) {
      try {
        const res = await fetch(path, { headers: { 'X-Daybook': '1' } });
        if (res.ok && !res.redirected) await remember(path, res);
      } catch { /* not reachable right now */ }
    }
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

function fetchWithTimeout(req) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  return fetch(req, { signal: ctl.signal }).finally(() => clearTimeout(t));
}

async function markOffline(hit) {
  const h = new Headers(hit.headers);
  h.set('X-Daybook-Offline', '1');
  h.set('X-Daybook-Saved', hit.headers.get('X-Daybook-Saved-At') || hit.headers.get('Date') || '');
  return new Response(await hit.blob(), { status: 200, headers: h });
}

async function remember(key, res) {
  const h = new Headers(res.headers);
  h.set('X-Daybook-Saved-At', new Date().toUTCString());
  const copy = new Response(await res.clone().blob(), { status: res.status, headers: h });
  await (await caches.open(CACHE)).put(key, copy);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== location.origin || NEVER.some((p) => url.pathname.startsWith(p))) return;

  // The morning briefing is a POST: keep the latest one per day.
  if (req.method === 'POST' && url.pathname === '/api/digest') {
    e.respondWith((async () => {
      const body = await req.clone().json().catch(() => ({}));
      const key = `/__saved/digest/${body.date || ''}`;
      try {
        const res = await fetchWithTimeout(req);
        if (res.ok) { const j = await res.clone().json().catch(() => null); if (j && j.data) await remember(key, res); }
        return res;
      } catch (err) {
        const hit = await caches.match(key);
        if (hit) return markOffline(hit);
        throw err;
      }
    })());
    return;
  }
  if (req.method !== 'GET') return;

  const isApi = url.pathname.startsWith('/api/');
  if (isApi && !SAVED_API.includes(url.pathname)) return;
  const key = url.pathname; // ignore ?query and #hash

  e.respondWith((async () => {
    try {
      const res = await fetchWithTimeout(req);
      if (res.ok && !res.redirected) await remember(key, res);
      return res;
    } catch (err) {
      const hit = await caches.match(key) || (req.mode === 'navigate' ? await caches.match('/') : null);
      if (!hit) throw err;
      return isApi ? markOffline(hit) : hit;
    }
  })());
});
