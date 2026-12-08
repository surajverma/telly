// App shell: routing, global keys, startup.
//
// Routes (hash-based so the reverse proxy only needs to serve one page):
//   #/browse/<filter>   all | recent | fav | hd | search | cat-<id>
//   #/guide
//   #/play/<id>[?start=&end=&srno=&title=]   (catch-up when start/end given)

import { CHANNELS_MAX_AGE, cachedChannels, fetchChannels, fetchLoginStatus } from "./api.js";
import { compactQuery, isCompact, isTouch } from "./layout.js";
import { focusEl, focusFirst, handleArrow } from "./nav.js";
import { closeModal, isModalOpen, openLogin, openSettings } from "./modals.js";
import { createPlayer } from "./player.js";
import { registerServiceWorker } from "./pwa.js";
import { clearSearch, focusSearch, renderAppbar, renderSidebar, renderTabbar } from "./sidebar.js";
import { store } from "./store.js";
import { $, fill, h, toast } from "./util.js";
import { createBrowse, languageSummary } from "./views/browse.js";
import { createGuide } from "./views/guide.js";
import { createGuideList } from "./views/guide-list.js";

const sidebarEl = document.getElementById("sidebar");
const tabbarEl = document.getElementById("tabbar");
const appbarEl = document.getElementById("appbar");
const viewEl = document.getElementById("view");

let view = null; // current browse/guide controller
let viewKey = ""; // "browse/all", "guide" …
let guideState = {};
let lastViewHash = "#/browse/all";
let homeHash = "#/browse/all"; // last library/category page, for the Home tab
let pendingPlay = null; // { ids, programme } handed from a view to the player
let pushedPlay = false; // whether the player route was pushed by us (so Back = history.back)
let ready = false;

const player = createPlayer(document.getElementById("player-root"), {
  onExit: exitPlayer,
  onRequestFull: () => player.channel && goFull(player.channel),
  onStop: () => stopInline(),
});

// Inline playback docks the player over the view's slot: the hero panel on
// wide screens, a player pinned above the list on phones.
function inlineSlot() {
  if (store.settings.playMode === "full" || !view?.playerSlot) return null;
  return view.playerSlot();
}

// ---------------------------------------------------------------- routing

function parseRoute(hash = location.hash) {
  const raw = hash.replace(/^#\/?/, "");
  const [path, query = ""] = raw.split("?");
  const parts = path.split("/").filter(Boolean);
  const params = new URLSearchParams(query);
  if (parts[0] === "play" && parts[1]) return { name: "play", id: decodeURIComponent(parts[1]), params };
  if (parts[0] === "guide") return { name: "guide" };
  return { name: "browse", filter: parts[1] || "all" };
}

function sidebarActions() {
  return {
    settings: () => openSettings({ onReload: reload }),
    favorites: () => (location.hash = "#/browse/fav"),
    toggleFavorite: () => toggleFocusedFavorite(),
    reload: () => reload(),
  };
}

function renderNav(activeKey) {
  renderSidebar(sidebarEl, activeKey, sidebarActions());
  const tab = activeKey === "guide" || activeKey === "search" || activeKey === "fav" ? activeKey : "home";
  renderTabbar(tabbarEl, tab, { homeHref: homeHash, onSettings: () => openSettings({ onReload: reload }) });
  renderAppbar(appbarEl);
}

function activeKeyFor(route) {
  if (route.name === "guide") return "guide";
  if (route.name === "browse") return route.filter;
  return "";
}

async function route() {
  if (!ready) return;
  const r = parseRoute();

  if (r.name === "play") {
    const c = store.byId.get(r.id);
    if (!c) {
      toast("Channel not found");
      location.replace(lastViewHash);
      return;
    }
    if (!view) showView(parseRoute(lastViewHash), { focus: false });
    view?.pause();
    let programme = pendingPlay?.programme || null;
    if (!programme && r.params.get("start") && r.params.get("end")) {
      programme = {
        start: Number(r.params.get("start")),
        end: Number(r.params.get("end")),
        srno: r.params.get("srno") || "",
        title: r.params.get("title") || "Catch-up",
      };
    }
    player.open(c, { ids: pendingPlay?.ids || [], programme });
    pendingPlay = null;
    return;
  }

  const returningFromPlayer = player.isFull;
  const lastChannel = player.channel;
  rotatedToFull = false;
  lastViewHash = location.hash || "#/browse/all";
  pushedPlay = false;
  if (r.name === "browse" && r.filter !== "search" && r.filter !== "fav") homeHash = lastViewHash;
  if (!(r.name === "browse" && r.filter === "search")) clearSearch();

  const key = r.name === "guide" ? "guide" : `browse/${r.filter}`;
  if (key === viewKey && view) {
    if (returningFromPlayer) restoreFocusAfterPlayer(lastChannel);
  } else {
    showView(r, { focus: true, focusId: returningFromPlayer ? lastChannel?.id : undefined });
  }

  // Leaving full screen (or changing view) while playing: keep the channel
  // going in the new view's slot if there is one. Catch-up needs the full
  // controls, so it stops instead.
  if (player.isOpen) {
    const slot = player.isCatchup ? null : inlineSlot();
    if (slot) player.dock(slot);
    else await player.close();
  }
  if (!player.isOpen) view.resume();
}

function showView(r, { focus, focusId } = {}) {
  if (view) {
    if (viewKey === "guide") guideState = view.state();
    view.destroy();
  }
  viewKey = r.name === "guide" ? "guide" : `browse/${r.filter}`;
  renderNav(activeKeyFor(r));
  if (r.name === "guide") {
    view = (isCompact() ? createGuideList : createGuide)(viewEl, {
      state: guideState,
      onPlay: (c) => play(c, store.available().map((x) => x.id)),
      onCatchup: (c, p) => play(c, [], p),
    });
  } else {
    view = createBrowse(viewEl, {
      filter: r.filter,
      onPlay: (c, ids, opts) => play(c, ids, null, opts),
      initialFocusId: focusId,
    });
  }
  if (focus) view.focusDefault();
}

function restoreFocusAfterPlayer(channel) {
  const card = channel && $(`.card[data-id="${CSS.escape(channel.id)}"]`, viewEl);
  if (card) focusEl(card);
  else view?.focusDefault();
}

/**
 * Play a channel: inline in the view's slot when there is one, else full
 * screen. `full` goes straight to full screen; `quiet` skips the first-play hint
 * (used when Telly starts a channel by itself).
 */
function play(channel, ids = [], programme = null, { full = false, quiet = false } = {}) {
  if (full && !programme) {
    if (player.isOpen && player.channel?.id === channel.id) return goFull(channel);
    pendingPlay = { ids, programme: null };
    pushedPlay = true;
    location.hash = `#/play/${encodeURIComponent(channel.id)}`;
    return;
  }
  const slot = programme ? null : inlineSlot();
  if (slot) {
    // Second Enter on the channel already playing inline: go full screen.
    if (player.isOpen && !player.isFull && player.channel?.id === channel.id) return goFull(channel);
    view.pause();
    player.open(channel, { ids, slot });
    if (!quiet && !sessionStorage.getItem("telly.inlineHint")) {
      sessionStorage.setItem("telly.inlineHint", "1");
      toast(
        isTouch()
          ? "Tap the player for full screen · ✕ to stop"
          : "Press Enter again for full screen · Back to stop",
        3500,
      );
    }
    return;
  }
  pendingPlay = { ids, programme };
  pushedPlay = true;
  let hash = `#/play/${encodeURIComponent(channel.id)}`;
  if (programme) {
    const p = new URLSearchParams({ start: programme.start, end: programme.end, title: programme.title });
    if (programme.srno) p.set("srno", programme.srno);
    hash += `?${p}`;
  }
  location.hash = hash;
}

// Phones: turning to landscape while a channel plays inline goes full
// screen, and turning back returns to the list, like native video apps.
let rotatedToFull = false;
const landscapeQuery = window.matchMedia("(orientation: landscape)");
landscapeQuery.addEventListener("change", () => {
  if (!isTouch()) return;
  if (landscapeQuery.matches && player.isOpen && !player.isFull && !player.isCatchup) {
    rotatedToFull = true;
    goFull(player.channel);
  } else if (!landscapeQuery.matches && player.isFull && rotatedToFull) {
    rotatedToFull = false;
    exitPlayer();
  }
});

// Switching between the phone and wide layouts rebuilds the current view.
compactQuery.addEventListener("change", () => {
  if (!ready || player.isFull) return;
  const r = parseRoute();
  if (r.name === "play") return;
  viewKey = "";
  showView(r, { focus: false });
  if (player.isOpen) {
    const slot = inlineSlot();
    if (slot) player.dock(slot);
  }
});

function goFull(channel) {
  pendingPlay = { ids: [], programme: null };
  pushedPlay = true;
  location.hash = `#/play/${encodeURIComponent(channel.id)}`;
}

async function stopInline() {
  if (!player.isOpen || player.isFull) return;
  await player.close();
  view?.resume();
}

function exitPlayer() {
  if (pushedPlay) history.back();
  else location.replace(lastViewHash);
}

// ---------------------------------------------------------------- actions

function toggleFocusedFavorite() {
  const c = player.isFull ? player.channel : view?.focusedChannel();
  if (!c) return;
  const added = store.toggleFavorite(c.id);
  toast(added ? `Added ${c.name} to Favorites` : `Removed ${c.name} from Favorites`);
}

async function reload() {
  toast("Reloading channels…");
  try {
    store.setChannels(await fetchChannels());
    renderNav(activeKeyFor(parseRoute()));
    // Same number as the sidebar's "All Channels" (subscription-only channels
    // are left out when they're hidden).
    const total = store.available().length.toLocaleString("en-IN");
    const langs = store.settings.languages;
    toast(
      langs.length
        ? `Loaded ${total} channels · showing ${store.visible().length.toLocaleString("en-IN")} (${languageSummary(langs)})`
        : `Loaded ${total} channels`,
      langs.length ? 4000 : 2600,
    );
  } catch (err) {
    toast(`Couldn't reload: ${bootError(err)}`, 5000);
  }
}

// Sidebar counts follow favourites / recent / filters.
store.on((what) => {
  if (!ready) return;
  if (["favorites", "recent", "settings", "channels"].includes(what)) {
    const focusedKey = document.activeElement?.closest?.(".nav-item")?.dataset.key;
    renderNav(activeKeyFor(player.isFull ? parseRoute(lastViewHash) : parseRoute()));
    if (focusedKey) {
      const again = $(`.nav-item[data-key="${focusedKey}"]`, sidebarEl);
      if (again) focusEl(again, { scroll: false });
    }
  }
});

// ---------------------------------------------------------------- keys

// Samsung/LG remote key codes for browsers that don't fill in `key`.
const KEYCODES = {
  403: "ColorF0Red",
  404: "ColorF1Green",
  405: "ColorF2Yellow",
  406: "ColorF3Blue",
  10009: "GoBack",
  461: "GoBack",
  427: "ChannelUp",
  428: "ChannelDown",
};

let digits = "";
let digitTimer;

function isBack(key, e) {
  if (key === "Escape" || key === "GoBack" || key === "BrowserBack") return true;
  if (key === "Backspace") {
    const t = e.target;
    return !(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA"));
  }
  return false;
}

function handleBack() {
  if (isModalOpen()) return closeModal();
  if (player.isFull && player.closeMenu()) return true;
  if (player.isFull) return exitPlayer();
  const inSidebar = sidebarEl.contains(document.activeElement);
  // Back while a channel plays inline stops it (from the sidebar too).
  if (player.isOpen) {
    stopInline();
    return true;
  }
  if (!inSidebar) {
    focusFirst(sidebarEl, $(".nav-item.active", sidebarEl));
    return true;
  }
  return false;
}

document.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const key = KEYCODES[e.keyCode] || e.key;
  const typing = e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA");

  if (isBack(key, e)) {
    if (typing && key === "Escape" && e.target.value) return; // let Esc clear the search box
    if (handleBack() !== false) e.preventDefault();
    return;
  }

  if (!isModalOpen() && player.isFull && !typing) {
    const fake = { key, target: e.target };
    if (player.onKey(fake)) {
      e.preventDefault();
      return;
    }
  }

  if (handleArrow(e)) return;
  if (typing || isModalOpen()) return;

  switch (key) {
    case "s":
    case "S":
    case "ColorF0Red":
      e.preventDefault();
      openSettings({ onReload: reload });
      return;
    case "v":
    case "V":
    case "ColorF1Green":
      location.hash = "#/browse/fav";
      return;
    case "f":
    case "F":
    case "ColorF2Yellow":
      toggleFocusedFavorite();
      return;
    case "r":
    case "R":
    case "ColorF3Blue":
      reload();
      return;
    case "/":
      e.preventDefault();
      if (isCompact()) location.hash = "#/browse/search";
      else focusSearch();
      return;
    case "g":
    case "G":
    case "Guide":
      location.hash = "#/guide";
      return;
    case "m":
    case "M":
    case "AudioVolumeMute":
      if (player.isOpen) player.toggleMute();
      return;
  }

  if (/^[0-9]$/.test(key) && !player.isFull) {
    digits = (digits + key).slice(-4);
    toast(`Channel ${digits}…`, 1400);
    clearTimeout(digitTimer);
    digitTimer = setTimeout(() => {
      const c = store.byNumber.get(Number(digits));
      digits = "";
      if (c) play(c);
      else toast("No channel with that number");
    }, 1300);
  }
});

window.addEventListener("hashchange", route);

// ---------------------------------------------------------------- startup

function splash(text, retry) {
  fill(
    viewEl,
    h(
      "div",
      { class: "splash" },
      h("img", { src: "/app/img/logo.svg", alt: "" }),
      h("p", null, text),
      retry ? h("button", { class: "btn focusable", type: "button", onclick: retry }, "Try again") : null,
    ),
  );
  const btn = $(".splash .btn", viewEl);
  if (btn) btn.focus();
}

/** Explain a failed channel-list request in terms the user can act on. */
function bootError(err) {
  if (err.status === 404 || err.notJSON)
    return "Telly reached a server, but it isn't JioTV Go (no channel list at /channels). Check that JIOTV_UPSTREAM points at JioTV Go.";
  if (err.status === 502 || err.status === 503 || err.status === 504)
    return `Telly can't reach JioTV Go (HTTP ${err.status}). Is JioTV Go running, and is JIOTV_UPSTREAM correct?`;
  if (err.status) return `JioTV Go returned an error (HTTP ${err.status}). Check its logs, then try again.`;
  return "Can't reach the Telly server. Check your network connection.";
}

async function boot() {
  registerServiceWorker();
  renderNav("");
  // Start from the channel list saved on this device when there is one, so
  // Telly opens instantly and JioTV Go isn't asked on every launch.
  const cached = cachedChannels();
  if (cached) {
    store.setChannels(cached.value);
    if (Date.now() - cached.at > CHANNELS_MAX_AGE) {
      fetchChannels()
        .then((list) => store.setChannels(list))
        .catch(() => {});
    }
  } else {
    splash("Loading channels…");
    try {
      store.setChannels(await fetchChannels());
    } catch (err) {
      splash(bootError(err), boot);
      return;
    }
  }
  ready = true;
  if (!location.hash) history.replaceState(null, "", "#/browse/all");
  const r = parseRoute();
  if (r.name === "play") {
    // Opened straight on a channel: build the browse view underneath.
    lastViewHash = "#/browse/all";
    showView({ name: "browse", filter: "all" }, { focus: false });
  }
  route();

  // Pick up where the user left off, like a TV. Phones (player-first home)
  // do this by default, starting with the first channel if nothing was
  // watched yet; desktop/TV only when the setting is on. Browsers start it
  // muted, with a tap-to-unmute button.
  const resume = isCompact() ? store.settings.resumePhone : store.settings.resumeLast;
  const startWith = store.byId.get(store.recent[0]) || (isCompact() ? store.visible()[0] : null);
  if (resume && startWith && r.name === "browse" && r.filter !== "search") play(startWith, [], null, { quiet: true });

  store.loggedIn = await fetchLoginStatus();
  if (store.loggedIn === false && !sessionStorage.getItem("telly.loginPrompted")) {
    sessionStorage.setItem("telly.loginPrompted", "1");
    openLogin();
  }
}

store.on((what) => what === "login" && reload());

boot();
