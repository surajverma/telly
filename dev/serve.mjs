#!/usr/bin/env node
// Development server for the Telly UI.
//
//   JIOTV_URL=https://tv.example.com node dev/serve.mjs   # proxy to a real JioTV Go
//   node dev/serve.mjs                                    # built-in mock API (no Jio account needed)
//   MOCK_ONLY=1 node dev/serve.mjs                        # mock API only, no UI (a stand-in jiotv_go)
//
// Windows PowerShell: set variables first, e.g. $env:JIOTV_URL = "https://tv.example.com"
//
// Serves ui/ at / and /app/*, and sends every other path to JioTV Go, the
// same layout the Caddyfile sets up. PORT defaults to 8080.

import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const UI = join(ROOT, "ui");
const PORT = Number(process.env.PORT || 8080);
const UPSTREAM = process.env.JIOTV_URL ? new URL(process.env.JIOTV_URL) : null;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
};

function sendFile(res, file) {
  if (!existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end("Not found");
    return;
  }
  res.writeHead(200, {
    "Content-Type": TYPES[extname(file)] || "application/octet-stream",
    "Cache-Control": "no-cache",
    "Last-Modified": statSync(file).mtime.toUTCString(),
  });
  createReadStream(file).pipe(res);
}

function serveUI(req, res) {
  const path = new URL(req.url, "http://x").pathname;
  if (path === "/" || path === "/index.html") return (sendFile(res, join(UI, "index.html")), true);
  if (path === "/sw.js") return (sendFile(res, join(UI, "sw.js")), true);
  if (path.startsWith("/app/")) {
    const file = normalize(join(UI, decodeURIComponent(path)));
    if (!file.startsWith(UI)) return (res.writeHead(403).end(), true);
    return (sendFile(res, file), true);
  }
  return false;
}

// ------------------------------------------------------------------ proxy

function proxy(req, res) {
  const url = new URL(req.url, UPSTREAM);
  if (url.pathname === "/classic") url.pathname = "/";
  const client = url.protocol === "https:" ? https : http;
  const headers = { ...req.headers, host: url.host };
  delete headers["accept-encoding"]; // keep it simple for local dev
  const upstream = client.request(
    url,
    { method: req.method, headers, rejectUnauthorized: process.env.JIOTV_INSECURE ? false : true },
    (up) => {
      const out = { ...up.headers };
      // Keep redirects on this origin.
      if (out.location) {
        try {
          const loc = new URL(out.location, url);
          if (loc.host === url.host) out.location = loc.pathname + loc.search;
        } catch {
          /* leave as is */
        }
      }
      res.writeHead(up.statusCode || 502, out);
      up.pipe(res);
    },
  );
  upstream.on("error", (err) => {
    res.writeHead(502, { "Content-Type": "text/plain" }).end(`Upstream error: ${err.message}`);
  });
  req.pipe(upstream);
}

// ------------------------------------------------------------------ mock API

const CATS = [5, 6, 7, 8, 9, 10, 12, 13, 15, 16, 17, 18];
const LANGS = [1, 1, 1, 6, 6, 2, 8, 11, 9, 5, 13, 7];
const WORDS = [
  "Star",
  "Zee",
  "Colors",
  "Sony",
  "Aaj",
  "News",
  "Sports",
  "Music",
  "Gold",
  "Cinema",
  "Bharat",
  "India",
  "Kids",
  "Prime",
  "Life",
  "Live",
  "Max",
  "Plus",
  "First",
  "Nation",
  "Times",
  "Bazaar",
  "Darshan",
  "Wild",
  "Food",
];
const SHOWS = [
  "Morning Live",
  "Market Watch",
  "Prime Debate",
  "Cricket Extra",
  "Saas Bahu Aur Sensex",
  "Kitchen Stories",
  "Top 20 Countdown",
  "Wildlife Diaries",
  "Bollywood Nights",
  "Desh Ki Baat",
  "Kids Club",
  "Midcap Mantra",
  "World Report",
  "Tech Today",
  "Bhakti Sandhya",
  "Weekend Movie",
];

function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => (x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

const mockChannels = (() => {
  const r = rng(42);
  const seen = new Set();
  const out = [];
  for (let i = 0; out.length < 320; i++) {
    const name = `${WORDS[Math.floor(r() * WORDS.length)]} ${WORDS[Math.floor(r() * WORDS.length)]}${r() > 0.75 ? " HD" : ""}`;
    if (seen.has(name)) continue;
    seen.add(name);
    const id = 100 + i;
    out.push({
      channel_id: id,
      channel_name: name,
      channel_url: `http://localhost/live/${id}`,
      ...(r() > 0.93 ? { key_url: `http://localhost/live/key/${id}` } : {}),
      logoUrl: r() > 0.1 ? `${name.replace(/ /g, "_")}.png` : "",
      channelCategoryId: CATS[Math.floor(r() * CATS.length)],
      channelLanguageId: LANGS[Math.floor(r() * LANGS.length)],
      isHD: name.endsWith("HD"),
      isCatchupAvailable: r() > 0.4,
      requiresSubscription: r() > 0.95,
    });
  }
  return out;
})();

function mockEPG(id, offset) {
  const r = rng(Number(id) * 31 + offset * 7 + 3);
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  let t = d.getTime() - 30 * 60000;
  const end = d.getTime() + 24 * 3600000;
  const epg = [];
  let srno = 1;
  while (t < end) {
    const len = [30, 30, 60, 60, 90, 120][Math.floor(r() * 6)] * 60000;
    const title = SHOWS[Math.floor(r() * SHOWS.length)];
    epg.push({
      showname: title,
      description: `${title}: an episode packed with the day's best moments, guests and analysis. Mock data from dev/serve.mjs.`,
      startEpoch: t,
      endEpoch: t + len,
      srno: Number(`${id}${offset + 10}${srno++}`),
      episodePoster: "",
      showCategory: "Show",
      keywords: [],
    });
    t += len;
  }
  return { epg };
}

function logoSVG(name) {
  const initials = name
    .replace(/_/g, " ")
    .replace(/\.png$/, "")
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0])
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect x="6" y="6" width="108" height="108" rx="24" fill="#fff" fill-opacity=".92"/><text x="60" y="76" font-family="Arial Black,Arial" font-weight="900" font-size="46" text-anchor="middle" fill="#1e1b4b">${initials}</text></svg>`;
}

const STREAM_DIR = join(ROOT, "dev", ".cache", "stream");
function ensureTestStream() {
  if (existsSync(join(STREAM_DIR, "index.m3u8"))) return true;
  mkdirSync(STREAM_DIR, { recursive: true });
  const r = spawnSync(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=1280x720:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440",
      "-t",
      "60",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-g",
      "50",
      "-c:a",
      "aac",
      "-hls_time",
      "4",
      "-hls_playlist_type",
      "vod",
      join(STREAM_DIR, "index.m3u8"),
    ],
    { stdio: "inherit" },
  );
  return r.status === 0;
}

// A second test stream with two video qualities and two audio languages, to
// exercise the quality/audio menus. Channels with an even id get it.
const MULTI_DIR = join(ROOT, "dev", ".cache", "multi");
function ensureMultiStream() {
  if (existsSync(join(MULTI_DIR, "master.m3u8"))) return true;
  mkdirSync(MULTI_DIR, { recursive: true });
  const r = spawnSync(
    "ffmpeg",
    [
      "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25",
      "-f", "lavfi", "-i", "sine=frequency=440",
      "-f", "lavfi", "-i", "sine=frequency=880",
      "-t", "60",
      "-map", "0:v", "-map", "0:v", "-map", "1:a", "-map", "2:a",
      "-c:v", "libx264", "-preset", "veryfast", "-g", "50",
      "-s:v:0", "1280x720", "-b:v:0", "2500k",
      "-s:v:1", "640x360", "-b:v:1", "600k",
      "-c:a", "aac", "-b:a", "96k",
      "-var_stream_map",
      "v:0,agroup:aud v:1,agroup:aud a:0,agroup:aud,language:hin,name:Hindi,default:yes a:1,agroup:aud,language:eng,name:English",
      "-master_pl_name", "master.m3u8",
      "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod",
      "-hls_segment_filename", join(MULTI_DIR, "s%v_%d.ts"),
      join(MULTI_DIR, "v%v.m3u8"),
    ],
    { stdio: "inherit" },
  );
  return r.status === 0;
}

const stallHits = [];
let stallManifest = 0;
// MOCK_STALL_ID=<channel id>: that channel plays two segments, then its
// segment requests hang, to test stall recovery.
const STALL_ID = process.env.MOCK_STALL_ID || "";

let loggedIn = true;

function json(res, body, status = 200) {
  res
    .writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" })
    .end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });
}

async function mock(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  let m;
  if (p === "/playlist.m3u" || (p === "/channels" && url.searchParams.get("type") === "m3u")) {
    // Like jiotv_go (Fiber): the playlist's URLs come from the request's
    // X-Forwarded-Host/Host and X-Forwarded-Proto, so this shows whether a
    // proxy chain hands those through correctly.
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const proto = req.headers["x-forwarded-proto"] || "http";
    const base = `${proto}://${host}`;
    const lines = [`#EXTM3U x-tvg-url="${base}/epg.xml.gz"`];
    for (const c of mockChannels.slice(0, 5)) {
      lines.push(`#EXTINF:-1 tvg-id="${c.channel_id}" tvg-logo="${base}/jtvimage/${c.logoUrl}",${c.channel_name}`);
      lines.push(`${base}/live/${c.channel_id}.m3u8`);
    }
    res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" }).end(lines.join("\n") + "\n");
    return;
  }
  if (p === "/channels") return json(res, { code: 200, message: "success", result: mockChannels });
  if ((m = p.match(/^\/epg\/(\d+)\/(-?\d+)$/))) return json(res, mockEPG(m[1], Number(m[2])));
  if ((m = p.match(/^\/jtvimage\/(.+)$/))) {
    res.writeHead(200, { "Content-Type": "image/svg+xml" }).end(logoSVG(decodeURIComponent(m[1])));
    return;
  }
  if (p.startsWith("/live/mpd/") || p.startsWith("/live/key/"))
    return json(res, { message: "DRM not available in mock" }, 500);
  if ((m = p.match(/^\/live\/(?:\w+\/)?([\w-]+?)(?:\.m3u8)?$/)) || p.startsWith("/catchup/stream/")) {
    if (!ensureTestStream()) return json(res, { message: "ffmpeg missing: no test stream" }, 500);
    const id = m ? m[1] : "";
    if (id && id === STALL_ID) return res.writeHead(302, { Location: "/mock-stall/index.m3u8" }).end();
    if (id && Number(id) % 2 === 0 && ensureMultiStream()) {
      return res.writeHead(302, { Location: "/mock-multi/master.m3u8" }).end();
    }
    res.writeHead(302, { Location: "/mock-stream/index.m3u8" }).end();
    return;
  }
  if (p.startsWith("/mock-multi/")) return sendFile(res, normalize(join(MULTI_DIR, p.slice("/mock-multi/".length))));
  if (p === "/mock-stall/index.m3u8") {
    stallManifest++;
    return sendFile(res, join(STREAM_DIR, "index.m3u8"));
  }
  if ((m = p.match(/^\/mock-stall\/index(\d+)\.ts$/))) {
    stallHits.push(Date.now());
    if (Number(m[1]) < 2) return sendFile(res, join(STREAM_DIR, `index${m[1]}.ts`));
    return; // never answer: the stream stalls
  }
  if (p === "/mock-stall/hits") return json(res, { manifestLoads: stallManifest, segmentRequests: stallHits.length });
  if (p.startsWith("/mock-stream/")) return sendFile(res, normalize(join(STREAM_DIR, p.slice("/mock-stream/".length))));
  // jiotv_go's own index page; the UI reads it (through /classic) for sign-in status.
  if (p === "/classic" || p === "/") {
    res
      .writeHead(200, { "Content-Type": "text/html" })
      .end(
        loggedIn
          ? "<script>console.log('You have already logged in')</script>"
          : "<script>login_modal.showModal();</script>",
      );
    return;
  }
  if (p === "/login/sendOTP") return readBody(req).then(() => json(res, { status: true }));
  if (p === "/login/verifyOTP") {
    const body = JSON.parse((await readBody(req)) || "{}");
    loggedIn = body.otp === "123456";
    return json(res, { status: loggedIn });
  }
  if (p === "/logout") {
    loggedIn = false;
    res.writeHead(302, { Location: "/" }).end();
    return;
  }
  if (p === "/dashtime") return res.writeHead(200).end(new Date().toISOString());
  if (p.startsWith("/play/")) {
    res.writeHead(200, { "Content-Type": "text/html" }).end("<h1>Classic player (mock)</h1>");
    return;
  }
  json(res, { message: "not mocked" }, 404);
}

http
  .createServer((req, res) => {
    if (!process.env.MOCK_ONLY && serveUI(req, res)) return;
    if (UPSTREAM) proxy(req, res);
    else mock(req, res).catch((err) => json(res, { message: String(err) }, 500));
  })
  .listen(PORT, () => {
    console.log(`Telly UI on http://localhost:${PORT}  (${UPSTREAM ? `proxying ${UPSTREAM.origin}` : "mock API"})`);
  });
