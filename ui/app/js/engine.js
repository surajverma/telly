// Playback engine: hls.js for HLS, Shaka for DRM (DASH + Widevine), native
// HLS where the browser has it (Safari/iOS). One Engine per <video>.

import { loadScript } from "./util.js";

const HLS_SRC = "/app/vendor/hls.min.js";
const SHAKA_SRC = "/app/vendor/shaka-player.dash.js";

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

export class Engine {
  constructor(video) {
    this.video = video;
    this.hls = null;
    this.shaka = null;
    this.token = 0;
  }

  /**
   * Play `source` ({type, url, licenseUrl?, fallback?, vod?}).
   * `onError(message)` is called once if playback cannot start or dies.
   * Resolves to the source type actually used.
   */
  async play(source, { muted = false, onError = () => {} } = {}) {
    await this.stop();
    const token = ++this.token;
    const stale = () => token !== this.token;
    this.video.muted = muted;

    if (source.type === "dash") {
      if (await widevineAvailable()) {
        try {
          await this.#playDash(source, stale, onError);
          return "dash";
        } catch (err) {
          if (stale()) return null;
          console.warn("DRM playback failed, trying HLS", err);
        }
      } else {
        console.warn("Widevine unavailable (needs HTTPS or localhost); trying HLS");
      }
      if (stale()) return null;
      if (!source.fallback) {
        onError("This channel needs DRM, which this browser could not use.");
        return null;
      }
      source = source.fallback;
    }
    await this.#playHls(source, stale, onError);
    return "hls";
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
        manifestLoadingMaxRetry: 3,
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
          onError(
            status
              ? `The stream could not be loaded (HTTP ${status}).`
              : `The stream could not be played (${data.details}).`,
          );
        }
      });
      hls.on(Hls.Events.FRAG_LOADED, () => (networkRetries = 0));
      hls.loadSource(source.url);
      hls.attachMedia(video);
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = source.url;
      video.addEventListener("error", () => !stale() && onError("The stream could not be played."), { once: true });
    } else {
      onError("This browser cannot play HLS streams.");
      return;
    }
    await this.#start(stale);
  }

  async #playDash(source, stale, onError) {
    await loadScript(SHAKA_SRC);
    if (stale()) return;
    const shaka = window.shaka;
    shaka.polyfill.installAll();
    const player = new shaka.Player();
    this.shaka = player;
    await player.attach(this.video);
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
      if (started && detail.severity === 2) onError(`Playback stopped (Shaka error ${detail.code}).`);
    });
    await player.load(source.url);
    started = true;
    await this.#start(stale);
  }

  async #start(stale) {
    const video = this.video;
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

  async stop() {
    this.token++;
    const { hls, shaka } = this;
    this.hls = null;
    this.shaka = null;
    if (hls) hls.destroy();
    if (shaka) {
      try {
        await shaka.destroy();
      } catch {
        /* ignore */
      }
    }
    this.video.removeAttribute("src");
    try {
      this.video.load();
    } catch {
      /* ignore */
    }
  }
}
