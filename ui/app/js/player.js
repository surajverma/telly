// The player. One instance, two modes:
//   inline: docked over a view's slot (the browse hero / guide details) while
//           the user keeps browsing; mouse controls only, keys stay with the view.
//   full:   full window with an on-screen display (OSD) in the TV app's style.
//           Live: Up/Down (or Channel +/-) zaps through the list it was opened
//           from, Left/Right moves between OSD buttons. Catch-up: Left/Right
//           seek 30 s, Enter plays/pauses.
// Switching modes keeps the same <video> and stream, so nothing restarts.

import { CATEGORIES, catchupSource, classicPlayerURL, fetchEPG, liveSource, nowNext, peekEPG } from "./api.js";
import { Engine } from "./engine.js";
import { isTouch } from "./layout.js";
import { focusEl, popScope, pushScope } from "./nav.js";
import { store } from "./store.js";
import { $, fill, fmtDuration, fmtTime, h, icon, initials, tileColors, toast } from "./util.js";

const OSD_TIMEOUT = 4500;
// Stall recovery: a picture frozen this long is reloaded, at most
// MAX_RECOVERIES times per RECOVERY_WINDOW, so a dead channel can't make
// Telly hammer the server.
const STALL_MS = 12_000;
const START_TIMEOUT_MS = 25_000;
const MAX_RECOVERIES = 3;
const RECOVERY_WINDOW = 2 * 60_000;

export function createPlayer(root, { onExit, onRequestFull, onStop }) {
  // No autoplay attribute: the engine starts playback itself, and only for
  // the stream that is still wanted.
  let video = h("video", { class: "player-video", playsinline: true });
  const engine = new Engine(video);

  // Listeners on the <video> are recorded so they can follow it if the engine
  // swaps in a fresh element (when a DRM player is too slow to shut down).
  const videoListeners = [];
  function onVideo(type, fn) {
    videoListeners.push([type, fn]);
    video.addEventListener(type, fn);
  }
  engine.onVideoReplaced = (fresh, old) => {
    video = fresh;
    for (const [type, fn] of videoListeners) {
      // The abandoned element must not move the controls any more.
      if (old) old.removeEventListener(type, fn);
      fresh.addEventListener(type, fn);
    }
  };

  const btn = (cls, label, icon, onClick) =>
    h(
      "button",
      { class: `osd-btn focusable ${cls}`, type: "button", "aria-label": label, title: label, onclick: onClick },
      icon,
    );

  const backBtn = btn("osd-back", "Back", "←", () => onExit());
  const favBtn = btn("osd-fav", "Favourite (F)", "☆", () => toggleFav());
  const muteBtn = btn("osd-mute", "Mute (M)", "🔊", () => toggleMute());
  const playBtn = btn("osd-play", "Play/Pause", "❚❚", () => togglePause());
  const fsBtn = btn("osd-fs", "Full screen", "⛶", () => toggleFullscreen());
  const prevBtn = btn("osd-prev", "Previous channel (Up)", icon("up"), () => zap(-1));
  const nextBtn = btn("osd-next-ch", "Next channel (Down)", icon("down"), () => zap(1));
  const pipBtn = btn("osd-pip", "Picture in picture", icon("pip"), () => togglePip());
  const qualityBtn = btn("osd-quality osd-pill", "Quality", "Auto", () => openMenu("quality"));
  const audioBtn = btn("osd-audio", "Audio track", icon("audio"), () => openMenu("audio"));
  qualityBtn.hidden = audioBtn.hidden = true;
  const menu = h("div", { class: "osd-menu", role: "menu", hidden: true });
  pipBtn.hidden = !document.pictureInPictureEnabled;

  const el = h(
    "div",
    { class: "player", role: "dialog", "aria-label": "Player" },
    video,
    h(
      "div",
      { class: "osd" },
      h("div", { class: "osd-top" }, backBtn, h("div", { class: "osd-top-title" }), h("div", { class: "clock" })),
      h(
        "div",
        { class: "osd-bottom" },
        h("div", { class: "osd-logo" }, h("img", { alt: "" }), h("span", { class: "tile-fallback" })),
        h(
          "div",
          { class: "osd-info" },
          h("div", { class: "eyebrow" }),
          h("div", { class: "osd-title" }),
          h("div", { class: "osd-show" }),
          h("div", { class: "progress" }, h("div", { class: "progress-fill" })),
          h("div", { class: "osd-time" }),
          h("div", { class: "osd-next" }),
        ),
        h(
          "div",
          { class: "osd-actions" },
          prevBtn,
          nextBtn,
          playBtn,
          favBtn,
          muteBtn,
          audioBtn,
          qualityBtn,
          pipBtn,
          fsBtn,
        ),
      ),
    ),
    menu,
    h("div", { class: "player-msg", hidden: true }),
    h("div", { class: "player-spinner", hidden: true }),
    h("div", { class: "numentry", hidden: true }),
    h(
      "button",
      { class: "unmute focusable", type: "button", hidden: true, onclick: () => toggleMute(false) },
      isTouch() ? "🔇 Sound is off — tap to unmute" : "🔇 Sound is off — press M or click to unmute",
    ),
    // Inline-mode overlay: what's playing, plus mouse controls.
    h(
      "div",
      { class: "mini" },
      h("span", { class: "mini-live" }, "LIVE"),
      h("span", { class: "mini-title" }),
      h("button", { class: "mini-btn mini-mute", type: "button", title: "Mute (M)", onclick: () => toggleMute() }, "🔊"),
      h(
        "button",
        { class: "mini-btn", type: "button", title: "Full screen (Enter on the playing channel)", onclick: () => onRequestFull() },
        "⛶",
      ),
      h("button", { class: "mini-btn", type: "button", title: "Stop (Back)", onclick: () => onStop() }, "✕"),
    ),
  );

  const osd = $(".osd", el);
  const msg = $(".player-msg", el);
  const spinner = $(".player-spinner", el);
  const unmute = $(".unmute", el);
  let osdTimer;
  let infoTimer;
  let channel = null;
  let catchup = null; // programme when playing catch-up
  let context = [];
  let mode = "closed"; // closed | inline | full
  let slot = null; // element the inline player sits over
  const slotObserver = new ResizeObserver(() => place());

  // ------------------------------------------------------------ OSD
  function showOSD(focus = false) {
    if (mode !== "full") return;
    el.classList.add("osd-visible");
    clearTimeout(osdTimer);
    osdTimer = setTimeout(hideOSD, OSD_TIMEOUT);
    if (focus && !osd.contains(document.activeElement)) focusEl(catchup ? playBtn : favBtn, { scroll: false });
  }

  function hideOSD() {
    if (!msg.hidden || !menu.hidden) return; // keep controls up for errors and menus
    el.classList.remove("osd-visible");
    if (osd.contains(document.activeElement)) el.focus({ preventScroll: true });
  }

  function renderInfo() {
    if (!channel) return;
    const c = channel;
    const cat = CATEGORIES[c.category] || "";
    $(".osd-top-title", el).textContent = catchup ? `Catch-up · ${c.name}` : `${c.number} · ${c.name}`;
    $(".eyebrow", el).textContent =
      `Channel ${c.number}${cat ? ` · ${cat}` : ""}${catchup ? " · Catch-up" : " · Live"}`;
    $(".osd-title", el).textContent = c.name;
    $(".mini-title", el).textContent = `${c.number} · ${c.name}`;
    const img = $(".osd-logo img", el);
    const fallback = $(".osd-logo .tile-fallback", el);
    fallback.textContent = initials(c.name);
    img.hidden = !c.logo;
    fallback.hidden = Boolean(c.logo);
    if (c.logo) img.src = c.logo;
    else img.removeAttribute("src");
    img.onerror = () => ((img.hidden = true), (fallback.hidden = false));
    $(".osd-logo", el).setAttribute(
      "style",
      Object.entries(tileColors(c.id + c.name))
        .map(([k, v]) => `${k}:${v}`)
        .join(";"),
    );
    favBtn.textContent = store.isFavorite(c.id) ? "★" : "☆";
    favBtn.classList.toggle("on", store.isFavorite(c.id));
    playBtn.hidden = !catchup;
    prevBtn.hidden = nextBtn.hidden = Boolean(catchup) || context.length < 2;
    updateMediaSession();
    $(".clock", el).textContent = fmtTime(Date.now());

    const show = $(".osd-show", el);
    const time = $(".osd-time", el);
    const next = $(".osd-next", el);
    const fill = $(".progress-fill", el);
    const bar = $(".progress", el);
    if (catchup) {
      show.textContent = catchup.title;
      const dur = video.duration;
      const pos = video.currentTime || 0;
      if (Number.isFinite(dur) && dur > 0) {
        bar.hidden = false;
        fill.style.width = `${(pos / dur) * 100}%`;
        time.textContent = `${clock(pos)} / ${clock(dur)} · aired ${fmtTime(catchup.start)} – ${fmtTime(catchup.end)}`;
      } else {
        bar.hidden = true;
        time.textContent = `Aired ${fmtTime(catchup.start)} – ${fmtTime(catchup.end)}`;
      }
      next.textContent = "← → seek 30 s · Enter play/pause";
      return;
    }
    const { now, next: nx } = nowNext(peekEPG(c.id));
    if (now) {
      const t = Date.now();
      show.textContent = now.title;
      bar.hidden = false;
      fill.style.width = `${Math.min(100, ((t - now.start) / (now.end - now.start)) * 100)}%`;
      time.textContent = `${fmtTime(now.start)} – ${fmtTime(now.end)} · ${fmtDuration(now.end - t)} left`;
    } else {
      show.textContent = "";
      bar.hidden = true;
      time.textContent = "";
    }
    next.textContent = nx ? `Up next ${fmtTime(nx.start)} ${nx.title}` : "";
  }

  // ------------------------------------------------------------ playback
  function setMessage(text, actions = []) {
    if (!text) {
      msg.hidden = true;
      fill(msg);
      return;
    }
    fill(msg, h("p", null, text), h("div", { class: "msg-actions" }, actions));
    msg.hidden = false;
    spinner.hidden = true;
    showOSD();
    const first = msg.querySelector(".focusable");
    if (first && mode === "full") focusEl(first, { scroll: false });
  }

  function errorActions() {
    const c = channel;
    return [
      h("button", { class: "btn focusable", type: "button", onclick: () => start({ fresh: true }) }, "Retry"),
      h(
        "button",
        {
          class: "btn btn-ghost focusable",
          type: "button",
          onclick: () => {
            setMessage("");
            if (mode === "full") el.focus({ preventScroll: true });
          },
        },
        "Dismiss",
      ),
      h(
        "a",
        { class: "btn btn-ghost focusable", href: classicPlayerURL(c), target: "_blank", rel: "noopener" },
        "Open classic player",
      ),
      mode === "full"
        ? h("button", { class: "btn btn-ghost focusable", type: "button", onclick: () => onExit() }, "Back")
        : h("button", { class: "btn btn-ghost focusable", type: "button", onclick: () => onStop() }, "Stop"),
    ];
  }

  // ------------------------------------------------------------ start + recovery
  let everPlayed = false; // this channel has shown a frame since it was opened
  let recoveries = []; // timestamps of automatic reloads
  let lastPos = -1;
  let lastProgressAt = 0;
  let startedAt = 0;
  let resumeAt = null; // catch-up position to restore after a reload
  let watchdog;

  /**
   * (Re)load the current channel. `fresh` (a new channel or the user's Retry)
   * resets the recovery budget; automatic recoveries keep it.
   */
  async function start({ fresh = true, recovering = false } = {}) {
    const c = channel;
    if (fresh) {
      everPlayed = false;
      recoveries = [];
      resumeAt = null;
    }
    closeMenu(false);
    setMessage("");
    spinner.hidden = false;
    if (!recovering) unmute.hidden = true;
    renderInfo();
    updateTrackButtons();
    if (!catchup) {
      fetchEPG(c.id, 0, { priority: true }).then(() => channel === c && renderInfo());
    }
    const source = catchup ? catchupSource(c, catchup) : liveSource(c, store.settings.quality);
    const handleError = (text, info = {}) => {
      if (channel !== c) return;
      // A channel that was playing and then failed gets a few quiet retries.
      if (everPlayed && recover()) return;
      let hint = text;
      const authProblem = info.status === 401 || info.status === 403;
      if (store.loggedIn === false && !authProblem) hint += " You are not signed in to JioTV: open Settings to sign in.";
      else if (c.premium && !/subscription/i.test(hint)) hint += " This channel needs a separate subscription.";
      setMessage(hint, errorActions());
    };
    startedAt = lastProgressAt = Date.now();
    lastPos = -1;
    clearInterval(watchdog);
    watchdog = setInterval(checkProgress, 2000);
    await engine.play(source, { muted: recovering ? video.muted : false, onError: handleError });
  }

  function checkProgress() {
    if (mode === "closed") return;
    const now = Date.now();
    if (!msg.hidden) {
      // A warning is showing but the picture is moving again: clear it.
      if (!video.paused && lastPos >= 0 && video.currentTime > lastPos) {
        setMessage("");
        spinner.hidden = true;
        everPlayed = true;
        lastProgressAt = now;
      }
      lastPos = video.currentTime;
      return;
    }
    if (video.paused && (everPlayed || video.readyState >= 2)) {
      lastProgressAt = startedAt = now; // paused (by the user or autoplay rules), not stuck
      return;
    }
    if (video.currentTime !== lastPos) {
      lastPos = video.currentTime;
      if (video.currentTime > 0 && !video.paused) {
        everPlayed = true;
        lastProgressAt = now;
      }
      return;
    }
    if (everPlayed && now - lastProgressAt > STALL_MS) recover();
    else if (!everPlayed && now - startedAt > START_TIMEOUT_MS) {
      setMessage("This channel is taking too long to start.", errorActions());
    }
  }

  /** Reload a stalled/failed stream if the budget allows. Returns whether it did. */
  function recover() {
    const now = Date.now();
    recoveries = recoveries.filter((t) => now - t < RECOVERY_WINDOW);
    if (recoveries.length >= MAX_RECOVERIES) {
      setMessage("Playback keeps stopping. JioTV or the network may be having trouble.", errorActions());
      return false;
    }
    recoveries.push(now);
    if (catchup && video.currentTime > 0) resumeAt = video.currentTime;
    toast("Reconnecting…", 2000);
    start({ fresh: false, recovering: true });
    return true;
  }

  onVideo("loadedmetadata", () => {
    if (resumeAt != null && catchup) {
      video.currentTime = resumeAt;
      resumeAt = null;
    }
  });

  // ------------------------------------------------------------ quality and audio menus
  let menuKind = null;

  function updateTrackButtons() {
    const levels = engine.levels();
    const cur = engine.currentLevel();
    qualityBtn.hidden = levels.length < 2;
    qualityBtn.textContent = cur.auto ? "Auto" : cur.height ? `${cur.height}p` : "Quality";
    audioBtn.hidden = engine.audioTracks().length < 2;
    if (menuKind) renderMenu(); // keep ticks current
  }
  engine.onTracks = updateTrackButtons;

  function renderMenu() {
    const item = (label, detail, active, onPick) =>
      h(
        "button",
        {
          class: `osd-menu-item focusable${active ? " active" : ""}`,
          type: "button",
          role: "menuitemradio",
          "aria-checked": String(active),
          onclick: () => {
            onPick();
            closeMenu();
          },
        },
        h("span", { class: "osd-menu-check", "aria-hidden": "true" }, active ? "✓" : ""),
        h("span", null, label),
        detail ? h("small", null, detail) : null,
      );
    if (menuKind === "quality") {
      const cur = engine.currentLevel();
      fill(
        menu,
        h("div", { class: "osd-menu-title" }, "Quality"),
        item("Auto", cur.auto && cur.height ? `now ${cur.height}p` : "adapts to your connection", cur.auto, () =>
          engine.setLevel(-1),
        ),
        engine.levels().map((l) => item(l.label, l.detail, !cur.auto && l.id === cur.id, () => engine.setLevel(l.id))),
      );
    } else if (menuKind === "audio") {
      fill(
        menu,
        h("div", { class: "osd-menu-title" }, "Audio"),
        engine.audioTracks().map((t) => item(t.label, "", t.active, () => engine.setAudio(t.id))),
      );
    }
  }

  function openMenu(kind) {
    if (menuKind === kind) return closeMenu();
    menuKind = kind;
    renderMenu();
    menu.hidden = false;
    showOSD();
    const active = $(".osd-menu-item.active", menu) || $(".osd-menu-item", menu);
    if (active) focusEl(active, { scroll: false });
  }

  /** Close the quality/audio menu. Returns true if one was open. */
  function closeMenu(refocus = true) {
    if (!menuKind) return false;
    const kind = menuKind;
    menuKind = null;
    menu.hidden = true;
    if (refocus && mode === "full") focusEl(kind === "quality" ? qualityBtn : audioBtn, { scroll: false });
    showOSD();
    return true;
  }

  onVideo("playing", () => {
    spinner.hidden = true;
    unmute.hidden = !video.muted;
  });
  onVideo("waiting", () => msg.hidden && (spinner.hidden = false));
  onVideo("volumechange", () => {
    muteBtn.textContent = video.muted ? "🔇" : "🔊";
    $(".mini-mute", el).textContent = video.muted ? "🔇" : "🔊";
    unmute.hidden = !video.muted || video.paused;
  });
  onVideo("pause", () => (playBtn.textContent = "▶"));
  onVideo("play", () => (playBtn.textContent = "❚❚"));
  onVideo("timeupdate", () => catchup && el.classList.contains("osd-visible") && renderInfo());

  function toggleMute(force) {
    video.muted = force === undefined ? !video.muted : force;
    showOSD();
  }

  function togglePause() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
    showOSD();
  }

  function toggleFav() {
    if (!channel) return;
    const added = store.toggleFavorite(channel.id);
    toast(added ? `Added ${channel.name} to Favorites` : `Removed ${channel.name} from Favorites`);
    renderInfo();
    showOSD();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  }

  function seek(delta) {
    if (!Number.isFinite(video.duration)) return;
    video.currentTime = Math.max(0, Math.min(video.duration - 1, video.currentTime + delta));
    renderInfo();
    showOSD();
  }

  function zap(step) {
    if (catchup || !context.length) return;
    const i = context.indexOf(channel.id);
    const nextId = context[(i + step + context.length) % context.length];
    const c = store.byId.get(nextId);
    if (c) switchTo(c);
  }

  function switchTo(c) {
    channel = c;
    catchup = null;
    store.addRecent(c.id);
    setPlaying();
    if (mode === "full") history.replaceState(null, "", `#/play/${encodeURIComponent(c.id)}`);
    start({ fresh: true });
    showOSD();
  }

  function setPlaying() {
    store.playingId = mode === "closed" || !channel ? null : channel.id;
    store.emit("playing");
  }

  // ------------------------------------------------------------ system integration

  // Lock screen / notification controls (Android, desktop media keys).
  function updateMediaSession() {
    if (!("mediaSession" in navigator) || !channel) return;
    const c = channel;
    const { now } = catchup ? { now: catchup } : nowNext(peekEPG(c.id));
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: now ? now.title : c.name,
        artist: catchup ? `${c.name} · Catch-up` : `${c.name} · Live`,
        album: "Telly",
        artwork: c.logo ? [{ src: new URL(c.logo, location.href).href, sizes: "256x256" }] : [],
      });
    } catch {
      /* MediaMetadata unsupported */
    }
  }

  function setupMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const on = (action, fn) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        /* action unsupported */
      }
    };
    on("play", () => video.play().catch(() => {}));
    on("pause", () => video.pause());
    on("previoustrack", () => zap(-1));
    on("nexttrack", () => zap(1));
    on("seekbackward", () => seek(-30));
    on("seekforward", () => seek(30));
  }

  function clearMediaSession() {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = null;
    for (const a of ["play", "pause", "previoustrack", "nexttrack", "seekbackward", "seekforward"]) {
      try {
        navigator.mediaSession.setActionHandler(a, null);
      } catch {
        /* ignore */
      }
    }
  }

  function togglePip() {
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    else video.requestPictureInPicture?.().catch(() => toast("Picture in picture isn't available here"));
  }

  // Phones: full screen means the real thing, in landscape.
  function enterDeviceFullscreen() {
    if (!isTouch() || document.fullscreenElement || !el.requestFullscreen) return;
    el.requestFullscreen({ navigationUI: "hide" })
      .then(() => screen.orientation?.lock?.("landscape"))
      .catch(() => {});
  }

  function leaveDeviceFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    try {
      screen.orientation?.unlock?.();
    } catch {
      /* ignore */
    }
  }

  // Leaving the device's full screen with the system Back gesture leaves the
  // player too, so one Back is enough.
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && mode === "full" && isTouch()) onExit();
  });

  // ------------------------------------------------------------ touch gestures
  let touchStart = null;
  let swiped = false;
  // On the whole player, not just the <video>: the control bars sit on top.
  const onControls = (target) => target.closest?.("button, a, .osd-top, .osd-bottom, .player-msg, .mini");
  el.addEventListener(
    "touchstart",
    (e) => {
      const t = e.touches[0];
      touchStart = e.target.closest?.("button, a, .player-msg") ? null : { x: t.clientX, y: t.clientY, at: Date.now() };
      swiped = false;
    },
    { passive: true },
  );
  el.addEventListener(
    "touchend",
    (e) => {
      if (!touchStart || mode !== "full") return;
      const t = e.changedTouches[0];
      const dx = t.clientX - touchStart.x;
      const dy = t.clientY - touchStart.y;
      touchStart = null;
      if (catchup && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        swiped = true;
        seek(dx < 0 ? -30 : 30);
      } else if (!catchup && Math.abs(dy) > 70 && Math.abs(dy) > Math.abs(dx) * 1.5) {
        swiped = true;
        zap(dy < 0 ? 1 : -1); // swipe up: next channel
      }
    },
    { passive: true },
  );

  // ------------------------------------------------------------ modes
  function place() {
    if (mode !== "inline" || !slot) return;
    const r = slot.getBoundingClientRect();
    el.style.left = `${r.left}px`;
    el.style.top = `${r.top}px`;
    el.style.width = `${r.width}px`;
    el.style.height = `${r.height}px`;
  }

  function attach() {
    if (!el.isConnected) root.append(el);
  }

  function toInline(target) {
    if (mode === "full") {
      popScope(el);
      leaveDeviceFullscreen();
    }
    mode = "inline";
    slot = target;
    slotObserver.disconnect();
    slotObserver.observe(slot);
    el.classList.remove("full", "osd-visible");
    el.classList.add("inline");
    document.body.classList.remove("playing");
    document.body.classList.add("watching");
    attach();
    place();
  }

  function toFull() {
    slotObserver.disconnect();
    slot = null;
    el.style.left = el.style.top = el.style.width = el.style.height = "";
    el.classList.remove("inline");
    el.classList.add("full");
    document.body.classList.remove("watching");
    document.body.classList.add("playing");
    if (mode !== "full") pushScope(el);
    mode = "full";
    attach();
    enterDeviceFullscreen();
    el.focus({ preventScroll: true });
    showOSD();
    // An error shown inline keeps its buttons; make them reachable now.
    const first = !msg.hidden && msg.querySelector(".focusable");
    if (first) focusEl(first, { scroll: false });
  }

  window.addEventListener("resize", place);

  // ------------------------------------------------------------ keys
  let digits = "";
  let digitTimer;
  const numentry = $(".numentry", el);

  function onKey(e) {
    if (mode !== "full") return false;
    const k = e.key;
    if (/^[0-9]$/.test(k) && !catchup) {
      digits = (digits + k).slice(-4);
      numentry.textContent = digits;
      numentry.hidden = false;
      clearTimeout(digitTimer);
      digitTimer = setTimeout(() => {
        const c = store.byNumber.get(Number(digits));
        numentry.hidden = true;
        digits = "";
        if (c) switchTo(c);
        else toast("No channel with that number");
      }, 1300);
      return true;
    }
    if (menuKind) {
      const items = [...menu.querySelectorAll(".osd-menu-item")];
      const i = items.indexOf(document.activeElement);
      if (k === "ArrowUp" || k === "ArrowDown") {
        const next = items[Math.max(0, Math.min(items.length - 1, i + (k === "ArrowUp" ? -1 : 1)))];
        if (next) focusEl(next, { scroll: false });
        showOSD();
        return true;
      }
      if (k === "ArrowLeft" || k === "ArrowRight") return true;
      if (k === "Enter" || k === " ") return false; // pick the focused item natively
    }
    const osdFocused =
      osd.contains(document.activeElement) || msg.contains(document.activeElement) || menu.contains(document.activeElement);
    switch (k) {
      case "ArrowUp":
      case "ChannelUp":
      case "PageUp":
        if (catchup) showOSD(true);
        else zap(-1);
        return true;
      case "ArrowDown":
      case "ChannelDown":
      case "PageDown":
        if (catchup) showOSD(true);
        else zap(1);
        return true;
      case "ArrowLeft":
      case "ArrowRight":
        if (catchup && !osdFocused) {
          seek(k === "ArrowLeft" ? -30 : 30);
          return true;
        }
        if (!el.classList.contains("osd-visible") || !osdFocused) {
          showOSD(true);
          return true;
        }
        showOSD();
        return false; // let spatial navigation move between OSD buttons
      case "Enter":
      case " ":
        if (osdFocused && el.classList.contains("osd-visible")) {
          showOSD();
          return false; // activate the focused button natively
        }
        if (catchup) togglePause();
        else showOSD(true);
        return true;
      case "MediaPlayPause":
      case "MediaPlay":
      case "MediaPause":
        togglePause();
        return true;
      case "MediaFastForward":
        seek(30);
        return true;
      case "MediaRewind":
        seek(-30);
        return true;
      case "f":
      case "F":
      case "ColorF2Yellow":
        toggleFav();
        return true;
      case "m":
      case "M":
      case "AudioVolumeMute":
        toggleMute();
        return true;
      case "i":
      case "I":
      case "Info":
        showOSD();
        return true;
      default:
        return false;
    }
  }

  el.addEventListener("mousemove", () => showOSD());
  el.addEventListener("click", (e) => {
    if (swiped) return void (swiped = false);
    if (onControls(e.target)) return;
    if (mode === "inline") return onRequestFull();
    if (el.classList.contains("osd-visible")) hideOSD();
    else showOSD();
  });
  onVideo("dblclick", () => mode === "full" && toggleFullscreen());
  el.tabIndex = -1;

  // ------------------------------------------------------------ API
  return {
    get mode() {
      return mode;
    },
    get isOpen() {
      return mode !== "closed";
    },
    get isFull() {
      return mode === "full";
    },
    get channel() {
      return channel;
    },
    get isCatchup() {
      return Boolean(catchup);
    },
    onKey,
    toggleMute,
    closeMenu,
    /**
     * Play `c`. `slot` docks the player inline over that element; without it
     * the player opens full. Re-opening the channel that is already playing
     * only changes the mode.
     */
    open(c, { ids = [], programme = null, slot: target = null } = {}) {
      const same = mode !== "closed" && channel && channel.id === c.id && !programme && !catchup;
      if (ids.length) context = ids;
      else if (!same) context = store.visible().map((x) => x.id);
      if (!context.includes(c.id)) context = [c.id, ...context];
      if (target) toInline(target);
      else toFull();
      if (same) return;
      channel = c;
      catchup = programme;
      store.addRecent(c.id);
      setPlaying();
      setupMediaSession();
      start({ fresh: true });
      showOSD();
      clearInterval(infoTimer);
      infoTimer = setInterval(() => {
        if (!catchup && channel) {
          const { now } = nowNext(peekEPG(channel.id));
          if (!now || now.end < Date.now()) fetchEPG(channel.id, 0).then(renderInfo);
        }
        renderInfo();
      }, 15_000);
    },
    /** Move a playing player into a slot (or full if no slot). */
    dock(target) {
      if (mode === "closed") return;
      if (target) toInline(target);
      else toFull();
    },
    async close() {
      if (mode === "closed") return;
      if (mode === "full") popScope(el);
      mode = "closed";
      slot = null;
      slotObserver.disconnect();
      clearInterval(infoTimer);
      clearInterval(watchdog);
      clearTimeout(osdTimer);
      clearTimeout(digitTimer);
      closeMenu(false);
      leaveDeviceFullscreen();
      if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
      clearMediaSession();
      await engine.stop();
      el.remove();
      el.classList.remove("inline", "full", "osd-visible");
      document.body.classList.remove("playing", "watching");
      setPlaying();
    },
  };
}

function clock(sec) {
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60) % 60;
  const hr = Math.floor(sec / 3600);
  const p = (n) => String(n).padStart(2, "0");
  return hr ? `${hr}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}
