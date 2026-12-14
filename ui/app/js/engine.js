// Playback engine: hls.js for HLS, Shaka for DRM (DASH + Widevine), native
// HLS where the browser has it (Safari/iOS). One Engine per <video>.
//
// Besides playing, it exposes the stream's quality levels and audio tracks
// (both players can switch them mid-stream) and reports failures with the
// server's own message where there is one.

import { loadScript } from "./util.js";

const HLS_SRC = "/app/vendor/hls.min.js";
const SHAKA_SRC = "/app/vendor/shaka-player.dash.js";
// How long a channel switch waits for the DRM player to shut down.
const SHAKA_DESTROY_TIMEOUT = 3000;

async function widevineAvailable() {
  if (!window.isSecureContext || !navigator.requestMediaKeySystemAccess) return false;
  try {
    // Ask for Widevine only: probing every key system (PlayReady on Windows)
    // can stall for a long time.
    await navigator.requestMediaKeySystemAccess("com.widevine.alpha", [
      {
        initDataTypes: ["cenc"],
        videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"', robustness: "SW_SECURE_CRYPTO" }],
      },
    ]);
    return true;
  } catch {
    return false;
  }
}

/** Pull a readable reason out of an error response body (JSON or text). */
function serverMessage(body) {
  if (!body || typeof body !== "string") return "";
  const text = body.trim();
  if (text.startsWith("#EXTM3U") || text.startsWith("<")) return "";
  try {
    const json = JSON.parse(text);
    return String(json.message || json.error || json.Message || "").slice(0, 160);
  } catch {
    return text.slice(0, 160);
  }
}

/**
 * Turn an HTTP status and server message into a sentence for the user.
 * Exported for tests.
 */
export function describeFailure(status, message = "") {
  const msg = message.replace(/\s+/g, " ").trim();
  if (/no eligible plans|subscri/i.test(msg)) return "This channel needs a separate JioTV subscription.";
  if (status === 401 || status === 403)
    return `JioTV refused this stream (HTTP ${status}). Your sign-in may have expired: open Settings to sign in again.`;
  if (status === 404) return "JioTV Go has no stream for this channel right now.";
  if (status >= 500) return `JioTV Go couldn't get this stream (HTTP ${status})${msg ? `: ${msg}` : "."}`;
  if (status) return `The stream could not be loaded (HTTP ${status}).`;
  return msg || "The stream could not be played.";
}

const languageNames = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" });
  } catch {
    return null;
  }
})();

function languageLabel(code, fallback) {
  if (!code || code === "und") return fallback;
  try {
    return languageNames?.of(code) || code;
  } catch {
    return code;
  }
}

function mbps(bps) {
  return bps ? `${(bps / 1e6).toFixed(bps < 1e6 ? 2 : 1)} Mbps` : "";
}

/** Label levels by height; add bitrate where two share a height. */
function labelLevels(levels) {
  const heights = new Map();
  for (const l of levels) heights.set(l.height, (heights.get(l.height) || 0) + 1);
  return levels.map((l) => ({
    ...l,
    label: l.height
      ? heights.get(l.height) > 1
        ? `${l.height}p · ${mbps(l.bitrate)}`
        : `${l.height}p`
      : mbps(l.bitrate) || "Level",
    detail: l.height ? mbps(l.bitrate) : "",
  }));
}

export class Engine {
  constructor(video) {
    this.video = video;
    this.hls = null;
    this.shaka = null;
    this.token = 0;
    /** Called when the available levels/audio tracks or the active ones change. */
    this.onTracks = null;
    /** Called with (fresh, old) if the engine had to swap the <video> element. */
    this.onVideoReplaced = null;
  }

  /**
   * Play `source` ({type, url, licenseUrl?, fallback?, vod?}).
   * `onError(message, {status})` is called once if playback cannot start or dies.
   * Resolves to the source type actually used.
   */
  async play(source, { muted = false, onError = () => {} } = {}) {
    await this.stop();
    const token = ++this.token;
    const stale = () => token !== this.token;
    this.video.muted = muted;

    if (source.type === "dash") {
      let drmError = null;
      if (await widevineAvailable()) {
        try {
          await this.#playDash(source, stale, onError);
          return "dash";
        } catch (err) {
          if (stale()) return null;
          // Shaka can reject load() over a non-critical problem while the
          // stream is loaded and playable. Start it ourselves and keep it if
          // the picture moves; only fall back if it really doesn't play.
          if (this.shaka) {
            if (this.video.readyState >= 1) await this.#start(stale);
            if (stale()) return null;
            if (await this.#pictureMoving()) {
              console.warn("DRM player reported an error but is playing; keeping it", err);
              return "dash";
            }
          }
          if (stale()) return null;
          drmError = err;
          console.warn("DRM playback failed, trying HLS", err);
          // Shut the DRM player down before anything else uses the <video>.
          await this.#teardown();
        }
      } else {
        console.warn("Widevine unavailable (needs HTTPS or localhost); trying HLS");
      }
      if (stale()) return null;
      const drmReason = drmError
        ? `This channel's protected (DRM) stream didn't start${drmError.code ? ` (player error ${drmError.code})` : ""}.`
        : "This channel needs DRM (Widevine), which this browser could not use.";
      if (!source.fallback) {
        onError(drmReason, {});
        return null;
      }
      // DRM channels usually have no plain stream, so if the fallback fails
      // too, report the DRM problem rather than "no stream".
      const reportDrm = onError;
      onError = (text, info) => reportDrm(info && info.status === 404 ? drmReason : text, info);
      source = source.fallback;
    }
    await this.#playHls(source, stale, onError);
    return "hls";
  }

  #tracksChanged() {
    // Refreshing the quality/audio buttons must never break playback.
    try {
      if (this.onTracks) this.onTracks();
    } catch (err) {
      console.warn("Couldn't refresh the track menus", err);
    }
  }

  async #playHls(source, stale, onError) {
    const video = this.video;
    await loadScript(HLS_SRC).catch(() => {});
    if (stale()) return;
    const Hls = window.Hls;
    if (Hls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: source.vod ? 60 : 30,
        liveSyncDurationCount: 3,
        // The first playlist request makes JioTV Go call Jio. When it answers
        // with an error that's usually definitive (no subscription, signed
        // out), so don't repeat it: no retry on 4xx, one on 5xx, and quick
        // retries only for real network timeouts.
        manifestLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: Infinity,
            maxLoadTimeMs: 20000,
            timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
            errorRetry: {
              maxNumRetry: 1,
              retryDelayMs: 1000,
              maxRetryDelayMs: 1000,
              shouldRetry: (_cfg, _count, _timeout, response, retry) =>
                response && response.code >= 400 && response.code < 500 ? false : retry,
            },
          },
        },
        levelLoadingMaxRetry: 4,
        fragLoadingMaxRetry: 4,
      });
      this.hls = hls;
      let networkRetries = 0;
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal || stale()) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 3 && data.details !== "manifestLoadError") {
          networkRetries++;
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          const status = data.response && data.response.code;
          const body = data.networkDetails && data.networkDetails.responseText;
          onError(
            status || body ? describeFailure(status, serverMessage(body)) : `The stream could not be played (${data.details}).`,
            { status },
          );
        }
      });
      hls.on(Hls.Events.FRAG_LOADED, () => (networkRetries = 0));
      for (const evt of [
        Hls.Events.MANIFEST_PARSED,
        Hls.Events.LEVEL_SWITCHED,
        Hls.Events.AUDIO_TRACKS_UPDATED,
        Hls.Events.AUDIO_TRACK_SWITCHED,
      ]) {
        hls.on(evt, () => !stale() && this.#tracksChanged());
      }
      hls.loadSource(source.url);
      hls.attachMedia(video);
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = source.url;
      video.addEventListener("error", () => !stale() && onError("The stream could not be played.", {}), {
        once: true,
      });
    } else {
      onError("This browser cannot play HLS streams.", {});
      return;
    }
    await this.#start(stale);
  }

  async #playDash(source, stale, onError) {
    const video = this.video;
    // The user may switch channels while this player is still starting (a
    // slow manifest or licence request). Each await below can return after
    // that: a stale player must never start playing, or the old channel keeps
    // going off screen while the new one loads.
    const abandon = (player) => {
      if (this.shaka === player) this.shaka = null;
      if (video !== this.video) this.#silence(video);
      player.destroy().catch(() => {});
    };
    await loadScript(SHAKA_SRC);
    if (stale()) return;
    const shaka = window.shaka;
    shaka.polyfill.installAll();
    const player = new shaka.Player();
    this.shaka = player;
    await player.attach(video);
    if (stale()) return abandon(player);
    player.configure({
      drm: {
        servers: { "com.widevine.alpha": source.licenseUrl },
        advanced: {
          "com.widevine.alpha": { videoRobustness: ["SW_SECURE_CRYPTO"], audioRobustness: ["SW_SECURE_CRYPTO"] },
        },
      },
      // jiotv_go serves the CDN's clock here; the machine clock can put the
      // live edge minutes away from the real segments.
      manifest: { dash: { clockSyncUri: "/dashtime" } },
      streaming: {
        retryParameters: { maxAttempts: 2, backoffFactor: 2, timeout: 30000 },
        bufferBehind: 2,
        bufferingGoal: 6,
        rebufferingGoal: 2,
      },
    });
    let started = false;
    player.addEventListener("error", (evt) => {
      if (stale()) return;
      const detail = evt.detail || {};
      if (started && detail.severity === 2) onError(`Playback stopped (Shaka error ${detail.code}).`, {});
    });
    for (const evt of ["trackschanged", "variantchanged", "adaptation", "abrstatuschanged"]) {
      player.addEventListener(evt, () => !stale() && this.#tracksChanged());
    }
    try {
      await player.load(source.url);
    } catch (err) {
      if (stale()) return abandon(player);
      throw err;
    }
    if (stale()) return abandon(player);
    started = true;
    this.#tracksChanged();
    await this.#start(stale);
  }

  async #start(stale) {
    const video = this.video;
    if (stale()) return; // switched away while this stream was loading
    try {
      await video.play();
    } catch {
      if (stale() || video.muted) return;
      // Autoplay with sound blocked: start muted; the UI shows an unmute hint.
      video.muted = true;
      try {
        await video.play();
      } catch {
        /* user will press play */
      }
    }
  }

  // ------------------------------------------------------------ tracks

  /**
   * Video quality levels, best first: [{id, label, detail, height, bitrate}].
   * Audio-only renditions are left out. Empty when there's nothing to choose.
   */
  levels() {
    if (this.hls) {
      const list = this.hls.levels
        .map((l, id) => ({ id, height: l.height || 0, bitrate: l.bitrate || 0, video: Boolean(l.videoCodec || l.height) }))
        .filter((l) => l.video);
      list.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
      return labelLevels(list);
    }
    if (this.shaka) {
      const lang = this.shaka.getVariantTracks().find((t) => t.active)?.language;
      const best = new Map(); // height -> track with the highest bandwidth
      for (const t of this.shaka.getVariantTracks()) {
        if (!t.height || (lang && t.language !== lang)) continue;
        const cur = best.get(t.height);
        if (!cur || t.bandwidth > cur.bandwidth) best.set(t.height, t);
      }
      const list = [...best.values()]
        .map((t) => ({ id: t.id, height: t.height, bitrate: t.videoBandwidth || t.bandwidth }))
        .sort((a, b) => b.height - a.height);
      return labelLevels(list);
    }
    return [];
  }

  /** {auto, id, height} for the level playing now. */
  currentLevel() {
    if (this.hls) {
      const auto = this.hls.autoLevelEnabled;
      const id = this.hls.currentLevel;
      const l = this.hls.levels[id];
      return { auto, id: auto ? -1 : id, height: l ? l.height : 0 };
    }
    if (this.shaka) {
      const auto = this.shaka.getConfiguration().abr.enabled;
      const t = this.shaka.getVariantTracks().find((x) => x.active);
      return { auto, id: auto ? -1 : t?.id, height: t?.height || 0 };
    }
    return { auto: true, id: -1, height: 0 };
  }

  /** Pick a level by id, or -1 for automatic. */
  setLevel(id) {
    if (this.hls) {
      // nextLevel switches at the next segment, without a stall.
      this.hls.nextLevel = id;
      if (id === -1) this.hls.currentLevel = -1;
    } else if (this.shaka) {
      if (id === -1) {
        this.shaka.configure({ abr: { enabled: true } });
      } else {
        const t = this.shaka.getVariantTracks().find((x) => x.id === id);
        this.shaka.configure({ abr: { enabled: false } });
        if (t) this.shaka.selectVariantTrack(t, true);
      }
    }
    this.#tracksChanged();
  }

  /** Audio tracks: [{id, label, active}]. Empty or one entry: nothing to choose. */
  audioTracks() {
    if (this.hls) {
      const current = this.hls.audioTrack;
      return this.hls.audioTracks.map((t, id) => ({
        id,
        // Prefer the language when the name is generic ("audio_2", "und").
        label:
          t.name && !/^(audio|track|stereo|und)?[\s_-]*\d*$/i.test(t.name)
            ? t.name
            : languageLabel(t.lang, t.name || `Track ${id + 1}`),
        active: id === current,
      }));
    }
    if (this.shaka) {
      // Shaka 5: getAudioTracks() / selectAudioTrack(track).
      if (typeof this.shaka.getAudioTracks !== "function") return [];
      return this.shaka.getAudioTracks().map((t, id) => ({
        id,
        label:
          t.label && !/^(audio|track|stereo|und)?[\s_-]*\d*$/i.test(t.label)
            ? t.label
            : languageLabel(t.language, `Track ${id + 1}`),
        active: Boolean(t.active),
      }));
    }
    return [];
  }

  setAudio(id) {
    if (this.hls) this.hls.audioTrack = id;
    else if (this.shaka && typeof this.shaka.getAudioTracks === "function") {
      const track = this.shaka.getAudioTracks()[id];
      if (track) this.shaka.selectAudioTrack(track);
    }
    this.#tracksChanged();
  }

  /**
   * True once the video is playing and advancing; gives up after `ms`. DRM
   * channels can take a few seconds to show the first frames on a busy
   * server, so this waits rather than sampling once.
   */
  async #pictureMoving(ms = 5000) {
    const video = this.video;
    const t1 = video.currentTime;
    for (let waited = 0; waited < ms; waited += 250) {
      await new Promise((r) => setTimeout(r, 250));
      if (!video.paused && video.readyState >= 2 && video.currentTime > t1) return true;
    }
    return false;
  }

  async stop() {
    this.token++;
    await this.#teardown();
  }

  async #teardown() {
    const { hls, shaka } = this;
    this.hls = null;
    this.shaka = null;
    if (hls) hls.destroy(); // synchronous; detaches the video at once
    if (shaka) {
      // Silence the old stream right away: Shaka's shutdown waits for any
      // request in flight (a slow manifest or licence call can take tens of
      // seconds), and switching channels must not wait for that.
      try {
        this.video.pause();
      } catch {
        /* ignore */
      }
      const finished = shaka.destroy().then(
        () => true,
        () => true,
      );
      const timeout = new Promise((resolve) => setTimeout(() => resolve(false), SHAKA_DESTROY_TIMEOUT));
      if (!(await Promise.race([finished, timeout]))) {
        // Still busy: give the next stream a fresh <video> so the old player,
        // when it finally finishes, can't touch the new one.
        console.warn("DRM player is slow to shut down; continuing on a fresh video element");
        this.#replaceVideo();
        return;
      }
    }
    this.video.removeAttribute("src");
    try {
      this.video.load();
    } catch {
      /* ignore */
    }
  }

  /**
   * Make sure an abandoned <video> stays quiet: a DRM player that is still
   * shutting down may attach a stream to it later.
   */
  #silence(video) {
    if (video._tellySilenced) return;
    video._tellySilenced = true;
    video.muted = true;
    video.removeAttribute("autoplay");
    video.addEventListener("play", () => video.pause());
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } catch {
      /* ignore */
    }
  }

  #replaceVideo() {
    const old = this.video;
    const fresh = old.cloneNode(false);
    fresh.removeAttribute("autoplay");
    fresh.muted = old.muted;
    fresh.volume = old.volume;
    if (old.parentNode) old.replaceWith(fresh);
    this.#silence(old);
    this.video = fresh;
    if (this.onVideoReplaced) this.onVideoReplaced(fresh, old);
  }
}
