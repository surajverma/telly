// Full-screen player with an on-screen display (OSD) in the TV app's style.
// Live: Up/Down (or Channel +/-) zaps through the list it was opened from,
// Left/Right moves between OSD buttons. Catch-up: Left/Right seek 30 s,
// Enter plays/pauses.

import { CATEGORIES, catchupSource, classicPlayerURL, fetchEPG, liveSource, nowNext, peekEPG } from "./api.js";
import { Engine } from "./engine.js";
import { focusEl, popScope, pushScope } from "./nav.js";
import { store } from "./store.js";
import { $, fill, fmtDuration, fmtTime, h, initials, tileColors, toast } from "./util.js";

const OSD_TIMEOUT = 4500;

export function createPlayer(root, { onExit }) {
  const video = h("video", { class: "player-video", playsinline: true, autoplay: true });
  const engine = new Engine(video);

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
        h("div", { class: "osd-actions" }, playBtn, favBtn, muteBtn, fsBtn),
      ),
    ),
    h("div", { class: "player-msg", hidden: true }),
    h("div", { class: "player-spinner", hidden: true }),
    h("div", { class: "numentry", hidden: true }),
    h(
      "button",
      { class: "unmute focusable", type: "button", hidden: true, onclick: () => toggleMute(false) },
      "🔇 Sound is off — press M or click to unmute",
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
  let open = false;

  // ------------------------------------------------------------ OSD
  function showOSD(focus = false) {
    el.classList.add("osd-visible");
    clearTimeout(osdTimer);
    osdTimer = setTimeout(hideOSD, OSD_TIMEOUT);
    if (focus && !osd.contains(document.activeElement)) focusEl(catchup ? playBtn : favBtn, { scroll: false });
  }

  function hideOSD() {
    if (!msg.hidden) return; // keep controls up while an error is shown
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
    if (first) focusEl(first, { scroll: false });
  }

  function errorActions() {
    const c = channel;
    return [
      h("button", { class: "btn focusable", type: "button", onclick: () => start() }, "Retry"),
      h(
        "a",
        { class: "btn btn-ghost focusable", href: classicPlayerURL(c), target: "_blank", rel: "noopener" },
        "Open classic player",
      ),
      h("button", { class: "btn btn-ghost focusable", type: "button", onclick: () => onExit() }, "Back"),
    ];
  }

  async function start() {
    const c = channel;
    setMessage("");
    spinner.hidden = false;
    unmute.hidden = true;
    renderInfo();
    if (!catchup) {
      fetchEPG(c.id, 0, { priority: true }).then(() => channel === c && renderInfo());
    }
    const source = catchup ? catchupSource(c, catchup) : liveSource(c, store.settings.quality);
    const handleError = (text) => {
      if (channel !== c) return;
      let hint = text;
      if (store.loggedIn === false) hint += " You are not signed in to JioTV — open Settings (S) to sign in.";
      else if (c.premium) hint += " This channel needs a separate subscription.";
      setMessage(hint, errorActions());
    };
    await engine.play(source, { muted: false, onError: handleError });
  }

  video.addEventListener("playing", () => {
    spinner.hidden = true;
    unmute.hidden = !video.muted;
  });
  video.addEventListener("waiting", () => msg.hidden && (spinner.hidden = false));
  video.addEventListener("volumechange", () => {
    muteBtn.textContent = video.muted ? "🔇" : "🔊";
    unmute.hidden = !video.muted || video.paused;
  });
  video.addEventListener("pause", () => (playBtn.textContent = "▶"));
  video.addEventListener("play", () => (playBtn.textContent = "❚❚"));
  video.addEventListener("timeupdate", () => catchup && el.classList.contains("osd-visible") && renderInfo());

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
    history.replaceState(null, "", `#/play/${encodeURIComponent(c.id)}`);
    start();
    showOSD();
  }

  // ------------------------------------------------------------ keys
  let digits = "";
  let digitTimer;
  const numentry = $(".numentry", el);

  function onKey(e) {
    if (!open) return false;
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
    const osdFocused = osd.contains(document.activeElement) || msg.contains(document.activeElement);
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
  video.addEventListener("click", () => (el.classList.contains("osd-visible") ? hideOSD() : showOSD()));
  video.addEventListener("dblclick", toggleFullscreen);
  el.tabIndex = -1;

  // ------------------------------------------------------------ API
  return {
    get isOpen() {
      return open;
    },
    get channel() {
      return channel;
    },
    onKey,
    open(c, { ids = [], programme = null } = {}) {
      channel = c;
      catchup = programme;
      context = ids.length ? ids : store.visible().map((x) => x.id);
      if (!context.includes(c.id)) context = [c.id, ...context];
      if (!open) {
        root.append(el);
        pushScope(el);
        document.body.classList.add("playing");
        open = true;
      }
      store.addRecent(c.id);
      el.focus({ preventScroll: true });
      start();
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
    async close() {
      if (!open) return;
      open = false;
      clearInterval(infoTimer);
      clearTimeout(osdTimer);
      clearTimeout(digitTimer);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      await engine.stop();
      popScope(el);
      el.remove();
      document.body.classList.remove("playing");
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
