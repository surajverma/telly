// Engine unit tests with stand-in browser objects: switching channels while a
// DRM (Shaka) player is still starting, or never shuts down, must never leave
// the old channel playing. Run with: node tests/engine.unit.mjs
const log = [];
class FakeVideo {
  constructor(name) { this.name = name; this.paused = true; this.muted = false; this.volume = 1; this.attrs = {}; this.listeners = {}; this.parentNode = {}; this.src = null; this.readyState = 0; this.startedAt = 0; }
  get currentTime() { return this.paused ? 0 : (Date.now() - this.startedAt) / 1000; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  emit(t) { for (const f of this.listeners[t] || []) f(); }
  play() { if (this.paused) this.startedAt = Date.now() - 1; this.paused = false; log.push(`${this.name}: play (${this.src})`); this.emit("play"); return Promise.resolve(); }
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
  // Only methods that exist in Shaka 5 (the bundled version): calling a
  // removed one, like getAudioLanguagesAndRoles, fails here as it does there.
  getAudioTracks() { return [{ language: "hi", label: "", active: true }, { language: "en", label: "", active: false }]; }
  selectAudioTrack(t) { this.selectedAudio = t; }
  addEventListener() {}
  load(url) {
    const ms = FakeShaka.loadMs ?? LOAD_MS;
    this.loading = new Promise((resolve, reject) =>
      setTimeout(() => {
        if (FakeShaka.mode !== "broken") {
          this.video.src = url;
          this.video.readyState = 4;
        }
        if ("autoplay" in this.video.attrs) this.video.play();
        if (FakeShaka.mode) reject(Object.assign(new Error("shaka"), { code: 4012 }));
        else resolve();
      }, ms),
    );
    return this.loading;
  }
  async destroy() { if (this.loading) await this.loading; log.push("shaka destroyed"); }
}
window.shaka = { polyfill: { installAll() {} }, Player: FakeShaka };
class FakeHls {
  static isSupported() { return true; }
  static Events = { ERROR: "e", FRAG_LOADED: "f", MANIFEST_PARSED: "m", LEVEL_SWITCHED: "l", AUDIO_TRACKS_UPDATED: "a", AUDIO_TRACK_SWITCHED: "s" };
  static ErrorTypes = {};
  on(evt, fn) { (this.handlers ||= {})[evt] = fn; }
  loadSource(u) { this.url = u; }
  attachMedia(v) { v.src = this.url; if (FakeHls.fail404) setTimeout(() => this.handlers?.e?.("e", { fatal: true, type: "net", details: "manifestLoadError", response: { code: 404 } }), 10); }
  destroy() {}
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

// Shaka rejects load() over a non-critical problem but the stream is loaded:
// it must be started and kept, not dropped for the (missing) plain stream.
FakeShaka.mode = "soft-error";
FakeShaka.loadMs = 50;
const v3 = new FakeVideo("v3");
const e3 = new Engine(v3);
let err3 = null;
const used = await e3.play(
  { type: "dash", url: "movies.mpd", licenseUrl: "/k", fallback: { type: "hls", url: "movies-hls" } },
  { onError: (m) => (err3 = m) },
);
ok(used === "dash" && !v3.paused && v3.src === "movies.mpd" && !err3, `soft DRM error: stream kept and playing (${used})`);

// A real DRM failure where the plain fallback doesn't exist either: the
// message names the DRM problem, not "no stream".
FakeShaka.mode = "broken";
FakeHls.fail404 = true;
const v4 = new FakeVideo("v4");
const e4 = new Engine(v4);
let err4 = "";
await e4.play(
  { type: "dash", url: "x.mpd", licenseUrl: "/k", fallback: { type: "hls", url: "x-hls" } },
  { onError: (m) => (err4 = m) },
);
await new Promise((r) => setTimeout(r, 100));
ok(/protected \(DRM\) stream didn't start \(player error 4012\)/.test(err4), `real DRM failure is reported as such: "${err4}"`);

// The track menus read Shaka's audio tracks through its current API.
FakeShaka.mode = null;
FakeHls.fail404 = false;
const v5 = new FakeVideo("v5");
const e5 = new Engine(v5);
let menuRefreshes = 0;
e5.onTracks = () => {
  menuRefreshes++;
  e5.audioTracks();
  e5.levels();
};
const used5 = await e5.play({ type: "dash", url: "d.mpd", licenseUrl: "/k", fallback: { type: "hls", url: "d-hls" } });
const tracks = e5.audioTracks().map((t) => t.label).join(", ");
ok(used5 === "dash" && !v5.paused && menuRefreshes > 0, `DRM stream plays with the track menus active (${menuRefreshes} refresh(es))`);
ok(tracks === "Hindi, English", `audio tracks read from Shaka 5: ${tracks}`);

// Even a broken menu refresh must not stop playback.
const v6 = new FakeVideo("v6");
const e6 = new Engine(v6);
e6.onTracks = () => {
  throw new TypeError("menu bug");
};
const used6 = await e6.play({ type: "dash", url: "e.mpd", licenseUrl: "/k", fallback: { type: "hls", url: "e-hls" } });
ok(used6 === "dash" && !v6.paused, "a failing menu refresh doesn't stop the stream");

console.log(failures ? `${failures} engine check(s) failed` : "All engine checks passed");
process.exit(failures ? 1 : 0);
