// Thin client for the JioTV Go HTTP API. Everything is same-origin: the
// reverse proxy serves this UI and forwards these paths to jiotv_go.
//
// Only routes and JSON fields read from jiotv_go v3.22.0 are used. Stream URLs
// are built here as relative paths rather than taken from `channel_url`,
// because jiotv_go builds that field from the request's scheme and behind an
// HTTPS proxy it comes out as http://, which browsers block as mixed content.

import { limiter } from "./util.js";

export const CATEGORIES = {
  5: "Entertainment",
  6: "Movies",
  7: "Kids",
  8: "Sports",
  9: "Lifestyle",
  10: "Infotainment",
  12: "News",
  13: "Music",
  15: "Devotional",
  16: "Business",
  17: "Educational",
  18: "Shopping",
  19: "JioDarshan",
};

export const LANGUAGES = {
  1: "Hindi",
  2: "Marathi",
  3: "Punjabi",
  4: "Urdu",
  5: "Bengali",
  6: "English",
  7: "Malayalam",
  8: "Tamil",
  9: "Gujarati",
  10: "Odia",
  11: "Telugu",
  12: "Bhojpuri",
  13: "Kannada",
  14: "Assamese",
  15: "Nepali",
  16: "French",
  18: "Other",
};

async function getJSON(url, opts) {
  const res = await fetch(url, { credentials: "same-origin", ...opts });
  if (!res.ok) {
    const err = new Error(`${res.status} ${res.statusText} (${url})`);
    err.status = res.status;
    throw err;
  }
  try {
    return await res.json();
  } catch {
    const err = new Error(`Not JSON (${url})`);
    err.notJSON = true;
    throw err;
  }
}

// ---------------------------------------------------------------- device-side caches
// Kept on the device so opening Telly doesn't hit JioTV Go (often on modest
// hardware) for things that rarely change.

const CHANNELS_KEY = "telly.channels.v1";
const LOGIN_KEY = "telly.login.v1";
export const CHANNELS_MAX_AGE = 6 * 3600 * 1000;
const LOGIN_MAX_AGE = 12 * 3600 * 1000;

function readCache(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

function writeCache(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), value }));
  } catch {
    /* storage full or disabled */
  }
}

/** The channel list from the last visit: {at, value} or null. */
export function cachedChannels() {
  const hit = readCache(CHANNELS_KEY);
  return hit && Array.isArray(hit.value) && hit.value.length ? hit : null;
}

function logoURL(raw) {
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) {
    // Custom channels can carry absolute logo URLs. An http:// image on an
    // https:// page is blocked, so try the https variant.
    return location.protocol === "https:" ? raw.replace(/^http:/i, "https:") : raw;
  }
  return `/jtvimage/${raw}`;
}

/** Fetch and normalise the channel list, sorted A–Z and numbered from 1. */
export async function fetchChannels() {
  const data = await getJSON("/channels");
  const list = (data.result || [])
    .filter((c) => c && c.channel_id !== undefined && c.channel_name)
    .map((c) => ({
      id: String(c.channel_id),
      name: String(c.channel_name).trim(),
      logo: logoURL(c.logoUrl),
      category: Number(c.channelCategoryId) || 0,
      language: Number(c.channelLanguageId) || 0,
      hd: Boolean(c.isHD),
      catchup: Boolean(c.isCatchupAvailable),
      premium: Boolean(c.requiresSubscription),
      // jiotv_go sets key_url only for DRM channels when DRM is enabled.
      drm: Boolean(c.key_url),
    }));
  list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  list.forEach((c, i) => (c.number = i + 1));
  writeCache(CHANNELS_KEY, list);
  return list;
}

const QUALITIES = new Set(["high", "medium", "low"]);

/** Describe how to play a channel live. */
export function liveSource(channel, quality = "auto") {
  const id = encodeURIComponent(channel.id);
  const q = QUALITIES.has(quality) ? quality : "";
  const hls = q ? `/live/${q}/${id}` : `/live/${id}`;
  if (channel.drm) {
    const qs = q ? `?q=${q}` : "";
    return {
      type: "dash",
      url: `/live/mpd/${id}${qs}`,
      licenseUrl: `/live/key/${id}${qs}`,
      fallback: { type: "hls", url: hls },
    };
  }
  return { type: "hls", url: hls };
}

/** Describe how to play a past programme (catch-up). */
export function catchupSource(channel, prog) {
  const params = new URLSearchParams({ start: String(prog.start), end: String(prog.end) });
  if (prog.srno) params.set("srno", prog.srno);
  return { type: "hls", url: `/catchup/stream/${encodeURIComponent(channel.id)}?${params}`, vod: true };
}

/** The classic jiotv_go player page, used as an escape hatch. */
export const classicPlayerURL = (channel) => `/play/${encodeURIComponent(channel.id)}`;

// ---------------------------------------------------------------- EPG

const epgCache = new Map(); // `${id}:${offset}` -> { at, data | promise }
const EPG_TTL = 30 * 60 * 1000;
const EPG_FAIL_TTL = 5 * 60 * 1000;
const runEPG = limiter(6);

function normaliseProgramme(p) {
  const start = Number(p.startEpoch);
  const end = Number(p.endEpoch);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return {
    start,
    end,
    title: (p.showname || "").trim() || "Untitled",
    description: (p.description || "").trim(),
    category: p.showCategory || "",
    poster: p.episodePoster || "",
    srno: p.srno !== undefined && p.srno !== null ? String(p.srno) : "",
    keywords: Array.isArray(p.keywords) ? p.keywords : [],
  };
}

/**
 * Programmes for one channel and day offset (0 = today, -1 = yesterday …).
 * Results are cached; failures resolve to [] so the UI can carry on.
 */
export function fetchEPG(channelId, offset = 0, { priority = false } = {}) {
  // jiotv_go's EPG route only accepts numeric ids (optionally "sl"-prefixed).
  if (!/^(sl)?\d+$/.test(channelId)) return Promise.resolve([]);
  const key = `${channelId}:${offset}`;
  const hit = epgCache.get(key);
  const now = Date.now();
  if (hit && (hit.promise || now - hit.at < (hit.failed ? EPG_FAIL_TTL : EPG_TTL))) {
    return hit.promise || Promise.resolve(hit.data);
  }
  const promise = runEPG(
    () =>
      getJSON(`/epg/${encodeURIComponent(channelId)}/${offset}`)
        .then((d) => {
          const list = (d.epg || []).map(normaliseProgramme).filter(Boolean);
          list.sort((a, b) => a.start - b.start);
          epgCache.set(key, { at: Date.now(), data: list });
          return list;
        })
        .catch(() => {
          epgCache.set(key, { at: Date.now(), data: [], failed: true });
          return [];
        }),
    { front: priority },
  );
  epgCache.set(key, { at: now, promise });
  return promise;
}

/** Cached EPG without fetching, or null. */
export function peekEPG(channelId, offset = 0) {
  const hit = epgCache.get(`${channelId}:${offset}`);
  return hit && hit.data ? hit.data : null;
}

/** Current and next programme from a sorted list. */
export function nowNext(list, at = Date.now()) {
  if (!list || !list.length) return { now: null, next: null };
  const i = list.findIndex((p) => p.start <= at && at < p.end);
  if (i === -1) {
    const next = list.find((p) => p.start > at) || null;
    return { now: null, next };
  }
  return { now: list[i], next: list[i + 1] || null };
}

// ---------------------------------------------------------------- account

/**
 * jiotv_go has no JSON login-status route. Its classic index page renders a
 * marker that differs when logged in, so read that via the /classic route the
 * reverse proxy exposes. Returns true, false, or null when unknown.
 */
export async function fetchLoginStatus({ maxAge = LOGIN_MAX_AGE } = {}) {
  // The classic page is heavy for JioTV Go to render (it lists every
  // channel), so the answer is remembered for a while.
  const hit = readCache(LOGIN_KEY);
  if (hit && typeof hit.value === "boolean" && Date.now() - hit.at < maxAge) return hit.value;
  try {
    const res = await fetch("/classic", { credentials: "same-origin" });
    if (!res.ok) return null;
    const html = await res.text();
    let state = null;
    if (html.includes("You have already logged in")) state = true;
    else if (html.includes("login_modal.showModal()")) state = false;
    if (state !== null) writeCache(LOGIN_KEY, state);
    return state;
  } catch {
    return null;
  }
}

export function rememberLoginStatus(state) {
  writeCache(LOGIN_KEY, state);
}

/** `number` is the 10-digit Jio number without +91. */
export async function sendOTP(number) {
  return getJSON("/login/sendOTP", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ number: `+91${number}` }),
  });
}

export async function verifyOTP(number, otp) {
  const data = await getJSON("/login/verifyOTP", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ number: `+91${number}`, otp }),
  });
  return Boolean(data && data.status);
}

export async function logout() {
  await fetch("/logout", { credentials: "same-origin", redirect: "manual" });
}
