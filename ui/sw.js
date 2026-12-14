// Telly service worker: makes the app installable and quick to open.
//
// It caches ONLY Telly's own files and channel logos. Streams, playlists,
// EPG, sign-in and every other JioTV Go request are never touched, so it
// adds no load to the server and can't serve stale video or data.
//
//   "/", /app/js, /app/css, manifest
//               network first: always the code the server has now (an
//               updated image takes effect on the next load); the cached
//               copy only when the server is slow or offline. These come from
//               the Telly container, never from JioTV Go.
//   /app/vendor, /app/img
//               cached, refreshed in the background (large, rarely change)
//   /jtvimage/* channel logos: cached for a week, at most LOGO_MAX entries

const SHELL = "telly-shell-v2";
const LOGOS = "telly-logos-v1";
const LOGO_MAX = 1500;
const LOGO_TTL = 7 * 24 * 3600 * 1000;
const NAV_TIMEOUT = 3000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.add("/"))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== LOGOS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;

  if (req.mode === "navigate" && (path === "/" || path === "/index.html")) {
    event.respondWith(networkFirst(req, "/"));
  } else if (path.startsWith("/app/js/") || path.startsWith("/app/css/") || path === "/app/manifest.webmanifest") {
    event.respondWith(networkFirst(req, path));
  } else if (path.startsWith("/app/")) {
    event.respondWith(staleWhileRevalidate(req));
  } else if (path.startsWith("/jtvimage/")) {
    event.respondWith(logo(req));
  }
  // Anything else goes straight to the network, untouched.
});

// ------------------------------------------------------------------ strategies

async function networkFirst(req, key) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(key);
  const network = fetch(req).then(async (res) => {
    if (res.ok && res.status === 200) await cache.put(key, res.clone());
    return res;
  });
  if (!cached) return network;
  // Use the network when it answers in time, otherwise the cached copy.
  const timeout = new Promise((resolve) => setTimeout(() => resolve(cached), NAV_TIMEOUT));
  return Promise.race([network.catch(() => cached), timeout]);
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(SHELL);
  const key = new URL(req.url).pathname;
  const cached = await cache.match(key);
  const refresh = fetch(req)
    .then(async (res) => {
      if (res.ok && res.status === 200) await cache.put(key, res.clone());
      return res;
    })
    .catch(() => cached);
  return cached || refresh;
}

async function logo(req) {
  const cache = await caches.open(LOGOS);
  const cached = await cache.match(req);
  if (cached) {
    const at = Number(cached.headers.get("x-telly-cached") || 0);
    if (Date.now() - at < LOGO_TTL) return cached;
  }
  try {
    const res = await fetch(req);
    if (res.ok) {
      // Stamp the time so old logos expire; keep the cache bounded.
      const body = await res.clone().blob();
      const headers = new Headers(res.headers);
      headers.set("x-telly-cached", String(Date.now()));
      await cache.put(req, new Response(body, { status: 200, headers }));
      trimLogos(cache);
    }
    return res;
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
}

let trimming = false;
async function trimLogos(cache) {
  if (trimming) return;
  trimming = true;
  try {
    const keys = await cache.keys();
    // Oldest entries first (insertion order).
    for (const key of keys.slice(0, Math.max(0, keys.length - LOGO_MAX))) await cache.delete(key);
  } finally {
    trimming = false;
  }
}
