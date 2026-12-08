// Browse view: hero with the focused channel's programme and a live preview,
// then a language filter and the channel grid.

import { CATEGORIES, LANGUAGES, fetchEPG, nowNext, peekEPG, liveSource } from "../api.js";
import { Engine } from "../engine.js";
import { isCompact, isTouch } from "../layout.js";
import { focusEl, focusFirst, rememberIn } from "../nav.js";
import { store } from "../store.js";
import { categoryKeys, filterCounts, filterLabel, focusSearch, searchBox } from "../sidebar.js";
import { $, $$, debounce, fill, fmtDuration, fmtTime, h, initials, tileColors, toast } from "../util.js";

/** Channels for a sidebar filter, before the language filter. */
function baseList(filter, query) {
  const all = store.channels.filter((c) => !(store.settings.hidePremium && c.premium));
  if (filter === "recent") return store.recent.map((id) => store.byId.get(id)).filter(Boolean);
  if (filter === "fav") return store.favorites.map((id) => store.byId.get(id)).filter(Boolean);
  if (filter === "hd") return all.filter((c) => c.hd);
  if (filter.startsWith("cat-")) return all.filter((c) => String(c.category) === filter.slice(4));
  if (filter === "search") {
    const q = (query || "").trim().toLowerCase();
    if (!q) return [];
    const num = Number(q);
    return all.filter((c) => c.name.toLowerCase().includes(q) || (Number.isInteger(num) && c.number === num));
  }
  return all;
}

const EMPTY = {
  fav: "No favourites yet. Focus a channel and press F (yellow) to add it.",
  recent: "Nothing watched yet. Channels you play show up here.",
  search: "Type a channel name or number in the search box.",
};

const fmtCount = (n) => n.toLocaleString("en-IN");

export function languageSummary(langs) {
  const names = langs.map((id) => LANGUAGES[id] || "Other");
  return names.length <= 2 ? names.join(", ") : `${names.length} languages`;
}

export function createBrowse(container, { filter = "all", onPlay, initialFocusId } = {}) {
  let list = [];
  let heroChannel = null;
  const previewEngine = { engine: null, channelId: null };

  // ------------------------------------------------------------ layout
  const hero = h(
    "section",
    { class: "hero" },
    h(
      "div",
      { class: "hero-info" },
      h("div", { class: "eyebrow" }),
      h("h1", { class: "hero-title" }),
      h("div", { class: "hero-show" }),
      h("div", { class: "progress" }, h("div", { class: "progress-fill" })),
      h("div", { class: "hero-time" }),
      h("div", { class: "hero-next" }),
      h("p", { class: "hero-desc" }),
      // Phones: quick actions for the channel in the player.
      h(
        "div",
        { class: "hero-actions" },
        h(
          "button",
          { class: "hero-action hero-fav", type: "button", "aria-label": "Favourite", onclick: () => toggleHeroFav() },
          "☆",
        ),
        h(
          "button",
          {
            class: "hero-action",
            type: "button",
            "aria-label": "Full screen",
            onclick: () => heroChannel && onPlay(heroChannel, list.map((x) => x.id), { full: true }),
          },
          "⛶",
        ),
      ),
    ),
    h(
      "div",
      { class: "hero-preview" },
      h("img", { class: "preview-logo", alt: "" }),
      h("video", { class: "preview-video", muted: true, playsinline: true }),
      // Phones, when nothing plays: the poster starts the channel shown.
      h(
        "button",
        {
          class: "hero-play",
          type: "button",
          "aria-label": "Play",
          onclick: () => heroChannel && onPlay(heroChannel, list.map((x) => x.id)),
        },
        "▶",
      ),
    ),
    h("div", { class: "clock" }),
  );

  const title = h("h2", { class: "rail-title" });
  const clearLangs = h(
    "button",
    {
      class: "btn btn-ghost btn-small focusable",
      type: "button",
      hidden: true,
      onclick: () => setLanguages([]),
    },
    "✕ Show all languages",
  );
  // Phone layout: library and categories as a chip row (no sidebar there).
  const filters = h("nav", {
    class: "chips filter-chips",
    "data-nav-group": "filters",
    "aria-label": "Categories",
    hidden: filter === "fav" || filter === "search",
  });
  const chips = h("div", { class: "chips", "data-nav-group": "chips", role: "toolbar", "aria-label": "Languages" });
  const grid = h("div", { class: "grid", "data-nav-group": "grid", "data-nav-remember": "" });
  const empty = h("p", { class: "empty", hidden: true });
  const rail = h(
    "section",
    { class: "rail" },
    // The app's one search box sits here on phones (the sidebar holds it otherwise).
    filter === "search" && isCompact() ? h("div", { class: "rail-search" }, searchBox()) : null,
    h("div", { class: "rail-head" }, title, clearLangs),
    filters,
    chips,
    grid,
    empty,
  );
  fill(container, hero, rail);
  container.className = "view view-browse";
  container.dataset.filter = filter;

  // ------------------------------------------------------------ clock
  const clock = $(".clock", hero);
  const tick = () => (clock.textContent = fmtTime(Date.now()));
  tick();
  const clockTimer = setInterval(tick, 10_000);

  // ------------------------------------------------------------ EPG on cards
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        io.unobserve(entry.target);
        const id = entry.target.dataset.id;
        fetchEPG(id).then(() => updateCardNow(entry.target));
      }
    },
    { root: rail, rootMargin: "400px 0px" },
  );

  function updateCardNow(card) {
    const { now, next } = nowNext(peekEPG(card.dataset.id));
    const el = $(".card-now", card);
    if (el) el.textContent = now ? now.title : "";
    const bar = $(".card-progress", card);
    if (bar) {
      bar.hidden = !now;
      if (now) {
        const pct = ((Date.now() - now.start) / (now.end - now.start)) * 100;
        $(".progress-fill", bar).style.width = `${Math.min(100, pct)}%`;
      }
    }
    const nx = $(".card-next", card);
    if (nx) nx.textContent = next ? `Next ${fmtTime(next.start)} · ${next.title}` : "";
  }

  // Programmes end; refresh what the visible cards say once a minute.
  const nowTimer = setInterval(() => {
    for (const card of $$(".card", grid)) if (peekEPG(card.dataset.id)) updateCardNow(card);
    if (heroChannel) renderHero(heroChannel, false);
  }, 60_000);

  // ------------------------------------------------------------ cards
  function card(c) {
    const fav = store.isFavorite(c.id);
    const el = h(
      "button",
      {
        class: `card focusable${store.playingId === c.id ? " is-playing" : ""}`,
        type: "button",
        dataset: { id: c.id },
        "aria-label": `${c.number} ${c.name}`,
        onclick: () =>
          onPlay(
            c,
            list.map((x) => x.id),
          ),
        onmouseenter: (e) => focusEl(e.currentTarget, { scroll: false }),
      },
      h(
        "div",
        { class: "tile", style: tileColors(c.id + c.name) },
        h("span", { class: "num" }, c.number),
        c.hd ? h("span", { class: "badge-hd" }, "HD") : null,
        fav ? h("span", { class: "badge-fav", "aria-label": "Favourite" }, "★") : null,
        c.logo
          ? h("img", {
              class: "tile-logo",
              src: c.logo,
              alt: "",
              loading: "lazy",
              decoding: "async",
              onerror: (e) => e.currentTarget.replaceWith(h("span", { class: "tile-fallback" }, initials(c.name))),
            })
          : h("span", { class: "tile-fallback" }, initials(c.name)),
        h("span", { class: "live" }, "LIVE"),
      ),
      h("div", { class: "card-name" }, c.name),
      h("div", { class: "card-now" }),
      // Shown in the phone list layout only.
      h("div", { class: "progress card-progress", hidden: true }, h("div", { class: "progress-fill" })),
      h("div", { class: "card-next" }),
    );
    el._scrollIntoView = () => el.scrollIntoView({ block: "nearest", inline: "nearest" });
    return el;
  }

  function renderChips(base) {
    const counts = new Map();
    for (const c of base) counts.set(c.language, (counts.get(c.language) || 0) + 1);
    const selected = store.settings.languages;
    const chip = (label, count, active, onClick) =>
      h(
        "button",
        {
          class: `chip focusable${active ? " active" : ""}`,
          type: "button",
          "aria-pressed": String(active),
          onclick: onClick,
        },
        label,
        count !== undefined ? h("span", { class: "chip-count" }, count) : null,
      );
    const langs = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    fill(
      chips,
      chip("All languages", undefined, selected.length === 0, () => setLanguages([])),
      langs.map(([id, n]) =>
        chip(LANGUAGES[id] || "Other", n, selected.includes(id), () =>
          setLanguages(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]),
        ),
      ),
    );
    chips.hidden = langs.length < 2 && selected.length === 0;
  }

  function setLanguages(langs) {
    const focusedIndex = $$(".chip", chips).indexOf(document.activeElement);
    store.setSetting("languages", langs); // the store listener re-renders
    const again = $$(".chip", chips)[focusedIndex];
    if (again) focusEl(again, { scroll: false });
  }

  function renderFilters() {
    if (filters.hidden) return;
    const counts = filterCounts();
    const link = (key, label) =>
      h(
        "a",
        { class: `chip focusable${key === filter ? " active" : ""}`, href: `#/browse/${key}` },
        label,
        counts[key] !== undefined ? h("span", { class: "chip-count" }, counts[key]) : null,
      );
    fill(
      filters,
      link("all", "All"),
      counts.recent ? link("recent", "Recent") : null,
      link("hd", "HD"),
      categoryKeys(counts).map((key) => link(key, filterLabel(key))),
    );
    // Keep the active chip in view after navigating.
    const active = $(".chip.active", filters);
    if (active) filters.scrollLeft = Math.max(0, active.offsetLeft - 16);
  }

  function render() {
    const query = store.query;
    const base = baseList(filter, query);
    const langs = store.settings.languages;
    // Library lists (favourites, recent) ignore the language filter.
    // Library lists and search ignore the language filter: searching by name
    // should find every channel.
    const applyLang = !["fav", "recent", "search"].includes(filter);
    list = applyLang && langs.length ? base.filter((c) => langs.includes(c.language)) : base;

    const label = filter === "search" && query.trim() ? `Results for “${query.trim()}”` : filterLabel(filter);
    if (applyLang && langs.length) {
      // Make an active language filter impossible to miss, and easy to clear.
      fill(
        title,
        label,
        h("span", { class: "rail-filter" }, ` · ${languageSummary(langs)}`),
        " ",
        h("span", { class: "rail-count" }, `${fmtCount(list.length)} of ${fmtCount(base.length)}`),
      );
      clearLangs.hidden = false;
    } else {
      fill(title, label, " ", h("span", { class: "rail-count" }, fmtCount(list.length)));
      clearLangs.hidden = true;
    }
    renderFilters();
    if (applyLang && filter !== "search") renderChips(base);
    else chips.hidden = true;

    io.disconnect();
    const frag = document.createDocumentFragment();
    for (const c of list) frag.append(card(c));
    fill(grid, frag);
    for (const el of grid.children) {
      if (peekEPG(el.dataset.id)) updateCardNow(el);
      else io.observe(el);
    }

    empty.hidden = list.length > 0;
    empty.textContent = list.length ? "" : EMPTY[filter] || "No channels match these filters.";
    const playing = store.byId.get(store.playingId);
    const lastWatched = store.byId.get(store.recent[0]);
    if (isCompact() && playing) renderHero(playing, false);
    else if (isCompact() && !heroChannel && lastWatched) renderHero(lastWatched, false);
    else if (!heroChannel && list.length) renderHero(list[0], false);
    if (!list.length && !heroChannel) renderHeroEmpty();
  }

  // ------------------------------------------------------------ hero
  function renderHeroEmpty() {
    $(".eyebrow", hero).textContent = "";
    $(".hero-title", hero).textContent = filterLabel(filter);
    $(".hero-show", hero).textContent = "";
    $(".hero-time", hero).textContent = "";
    $(".hero-next", hero).textContent = "";
    $(".hero-desc", hero).textContent = "";
    $(".progress", hero).hidden = true;
  }

  function toggleHeroFav() {
    if (!heroChannel) return;
    const added = store.toggleFavorite(heroChannel.id);
    toast(added ? `Added ${heroChannel.name} to Favorites` : `Removed ${heroChannel.name} from Favorites`);
  }

  function renderHero(c, schedulePreview = true) {
    heroChannel = c;
    const fav = $(".hero-fav", hero);
    fav.textContent = store.isFavorite(c.id) ? "★" : "☆";
    fav.classList.toggle("on", store.isFavorite(c.id));
    const cat = CATEGORIES[c.category] || "";
    $(".eyebrow", hero).textContent = `Channel ${c.number}${cat ? ` · ${cat}` : ""}${c.hd ? " · HD" : ""}`;
    $(".hero-title", hero).textContent = c.name;
    const logo = $(".preview-logo", hero);
    if (c.logo) logo.src = c.logo;
    else logo.removeAttribute("src");
    $(".hero-preview", hero).setAttribute(
      "style",
      Object.entries(tileColors(c.id + c.name))
        .map(([k, v]) => `${k}:${v}`)
        .join(";"),
    );

    const epg = peekEPG(c.id);
    if (epg) fillHeroEPG(epg);
    else {
      fillHeroEPG(null);
      fetchEPG(c.id, 0, { priority: true }).then((data) => heroChannel === c && fillHeroEPG(data));
    }
    if (schedulePreview) queuePreview(c);
  }

  function fillHeroEPG(epg) {
    const { now, next } = nowNext(epg);
    const show = $(".hero-show", hero);
    const time = $(".hero-time", hero);
    const nextEl = $(".hero-next", hero);
    const desc = $(".hero-desc", hero);
    const bar = $(".progress", hero);
    if (!now) {
      show.textContent = epg ? "No programme information" : "Loading programme…";
      time.textContent = "";
      desc.textContent = "";
      bar.hidden = true;
    } else {
      const t = Date.now();
      show.textContent = now.title;
      time.textContent = `${fmtTime(now.start)} – ${fmtTime(now.end)} · ${fmtDuration(now.end - t)} left`;
      desc.textContent = now.description;
      bar.hidden = false;
      $(".progress-fill", bar).style.width = `${Math.min(100, ((t - now.start) / (now.end - now.start)) * 100)}%`;
    }
    nextEl.textContent = next ? `Up next ${fmtTime(next.start)} ${next.title}` : "";
  }

  // ------------------------------------------------------------ preview
  const previewVideo = $(".preview-video", hero);
  const queuePreview = debounce((c) => startPreview(c), 1200);

  function startPreview(c) {
    // Phones have no "resting on a tile": a tap plays the channel instead.
    if (!store.settings.preview || document.hidden || isCompact()) return;
    // Nothing to preview while a channel plays inline or full screen.
    if (document.body.classList.contains("playing") || document.body.classList.contains("watching")) return;
    // DRM channels need a licence round-trip each time; keep previews cheap.
    if (c.drm) return stopPreview();
    if (previewEngine.channelId === c.id) return;
    previewEngine.engine ||= new Engine(previewVideo);
    previewEngine.channelId = c.id;
    hero.classList.remove("previewing");
    previewEngine.engine.play(liveSource(c, "low"), { muted: true, onError: () => stopPreview() });
  }

  function stopPreview() {
    queuePreview.cancel();
    previewEngine.channelId = null;
    hero.classList.remove("previewing");
    if (previewEngine.engine) previewEngine.engine.stop();
  }

  previewVideo.addEventListener("playing", () => hero.classList.add("previewing"));
  const onVisibility = () => (document.hidden ? stopPreview() : heroChannel && queuePreview(heroChannel));
  document.addEventListener("visibilitychange", onVisibility);

  // ------------------------------------------------------------ events
  grid.addEventListener("focusin", (e) => {
    const el = e.target.closest(".card");
    if (!el) return;
    const c = store.byId.get(el.dataset.id);
    if (isCompact() && store.playingId) return; // phones: keep showing what's playing
    if (c && c !== heroChannel) renderHero(c);
  });

  const renderSearch = debounce(() => render(), 120);

  const unsubscribe = store.on((what) => {
    if (what === "query") {
      if (filter === "search") renderSearch();
      return;
    }
    if (what === "playing") {
      for (const el of grid.children) el.classList.toggle("is-playing", el.dataset.id === store.playingId);
      // On phones the info under the pinned player describes what's playing.
      const playing = store.byId.get(store.playingId);
      if (isCompact() && playing) renderHero(playing, false);
      return;
    }
    if (
      what === "favorites" ||
      what === "settings" ||
      what === "channels" ||
      (what === "recent" && filter === "recent")
    ) {
      const focusedId = document.activeElement && document.activeElement.closest?.(".card")?.dataset.id;
      render();
      if (what === "favorites" && heroChannel) renderHero(heroChannel, false);
      if (focusedId) {
        const again = $(`.card[data-id="${CSS.escape(focusedId)}"]`, grid);
        if (again) focusEl(again, { scroll: false });
      }
    }
  });

  render();

  return {
    focusDefault() {
      if (filter === "search") return focusSearch();
      // Touch screens have no focus cursor; don't highlight a tile on load.
      if (isTouch()) return;
      const preferred = initialFocusId && $(`.card[data-id="${CSS.escape(initialFocusId)}"]`, grid);
      if (preferred) {
        focusEl(preferred);
        preferred.scrollIntoView({ block: "center" });
        return;
      }
      const first = $(".card", grid);
      if (first) {
        rememberIn("grid", first);
        focusEl(first);
      } else focusFirst(document.getElementById("sidebar"), $(".nav-item.active"));
    },
    /** Channel the user is pointing at, for the Favorite key. */
    focusedChannel() {
      const el = document.activeElement && document.activeElement.closest?.(".card");
      return el ? store.byId.get(el.dataset.id) : heroChannel;
    },
    pause: stopPreview,
    /** Where the inline player sits: the hero's preview panel. */
    playerSlot: () => $(".hero-preview", hero),
    resume() {
      if (heroChannel) queuePreview(heroChannel);
    },
    destroy() {
      stopPreview();
      renderSearch.cancel();
      clearInterval(clockTimer);
      clearInterval(nowTimer);
      io.disconnect();
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

