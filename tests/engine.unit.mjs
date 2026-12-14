// Engine unit tests with stand-in browser objects: switching channels while a
// DRM (Shaka) player is still starting, or never shuts down, must never leave
// the old channel playing. Run with: node tests/engine.unit.mjs
const log = [];
class FakeVideo {
  constructor(name) { this.name = name; this.paused = true; this.muted = false; this.volume = 1; this.attrs = { autoplay: "" }; this.listeners = {}; this.parentNode = {}; this.src = null; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  emit(t) { for (const f of this.listeners[t] || []) f(); }
  play() { this.paused = false; log.push(`${this.name}: play (${this.src})`); this.emit("play"); return Promise.resolve(); }
  pause() { if (!this.paused) log.push(`${this.name}: pause`); this.paused = true; }
  removeAttribute(a) { delete this.attrs[a]; if (a === "src") this.src = null; }
  load() {}
  cloneNode() { return new FakeVideo(this.name + "'"); }
  replaceWith() {}
}
globalThis.window = { isSecureContext: true, shaka: null, Hls: null };
Object.defineProperty(globalThis, "navigator", { value: { requestMediaKeySystemAccess: async () => ({}) }, configurable: true });
globalThis.document = { createElement: () => ({}), head: { append: (s) => setTimeout(() => s.onload(), 0) } };

// Shaka stand-in: load takes LOAD_MS; destroy waits for a load in progress (like Shaka's mutex).
const LOAD_MS = 4000;
class FakeShaka {
  constructor() { this.loading = null; }
  async attach(v) { this.video = v; }
  configure() {}
  getConfiguration() { return { abr: { enabled: true } }; }
  getVariantTracks() { return []; }
  getAudioLanguagesAndRoles() { return []; }
  addEventListener() {}
  load(url) { this.loading = new Promise((r) => setTimeout(() => { this.video.src = url; if ("autoplay" in this.video.attrs) this.video.play(); r(); }, LOAD_MS)); return this.loading; }
  async destroy() { if (this.loading) await this.loading; log.push("shaka destroyed"); }
}
window.shaka = { polyfill: { installAll() {} }, Player: FakeShaka };
class FakeHls {
  static isSupported() { return true; }
  static Events = { ERROR: "e", FRAG_LOADED: "f", MANIFEST_PARSED: "m", LEVEL_SWITCHED: "l", AUDIO_TRACKS_UPDATED: "a", AUDIO_TRACK_SWITCHED: "s" };
  static ErrorTypes = {};
  on() {} loadSource(u) { this.url = u; } attachMedia(v) { v.src = this.url; } destroy() {}
}
window.Hls = FakeHls;

const { Engine } = await import(new URL("../ui/app/js/engine.js", import.meta.url));
const v1 = new FakeVideo("v1");
const e = new Engine(v1);
let replaced = null;
e.onVideoReplaced = (fresh) => (replaced = fresh);

const t0 = Date.now();
const romedy = e.play({ type: "dash", url: "romedy.mpd", licenseUrl: "/k", fallback: { type: "hls", url: "romedy-hls" } });
await new Promise((r) => setTimeout(r, 500));
const movies = e.play({ type: "hls", url: "movies.m3u8" }); // user switches
await Promise.all([romedy, movies]);
const switchedAt = Date.now() - t0;
await new Promise((r) => setTimeout(r, 4500)); // let the old load finish

let failures = 0;
const ok = (c, m) => {
  console.log(`${c ? "  ✓" : "  ✗"} ${m}`);
  if (!c) failures++;
};
ok(replaced && e.video === replaced, `new channel got a fresh element after ${switchedAt} ms`);
ok(!e.video.paused && e.video.src === "movies.m3u8", "Movies Now is playing on the visible element");
ok(v1.paused && v1.muted, "old element is paused and muted");
ok(!log.some((l) => l.startsWith("v1: play (romedy")) || v1.paused, "Romedy never keeps playing on the hidden element");

// A DRM player whose shutdown never finishes: the switch must go on anyway.
log.length = 0;
const v2 = new FakeVideo("v2");
const e2 = new Engine(v2);
e2.shaka = { destroy: () => new Promise(() => {}) };
const t1 = Date.now();
await e2.stop();
const took = Date.now() - t1;
ok(took >= 2900 && took < 4000, `hung shutdown: switch continued after ${took} ms`);
ok(v2.paused && v2.muted, "hung shutdown: old element silenced");

console.log(failures ? `${failures} engine check(s) failed` : "All engine checks passed");
process.exit(failures ? 1 : 0);
