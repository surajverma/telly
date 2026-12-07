// Navigation chrome: the sidebar (wide layout), the bottom tab bar and the
// app bar (compact/phone layout), and the one search box.

import { CATEGORIES } from "./api.js";
import { isCompact } from "./layout.js";
import { store } from "./store.js";
import { focusEl, rememberIn } from "./nav.js";
import { fill, fmtTime, h, icon } from "./util.js";

// Shown in this order when a category has channels.
export const CATEGORY_ORDER = [12, 5, 6, 8, 7, 13, 10, 9, 16, 15, 17, 18, 19];

const ICONS = {
  all: "▦",
  recent: "↺",
  fav: "★",
  hd: "◆",
  guide: "☷",
};

export function filterCounts() {
  // Real totals: the language filter is shown (and cleared) on the grid itself.
  const visible = store.available();
  const counts = {
    all: visible.length,
    recent: store.recent.filter((id) => store.byId.has(id)).length,
    fav: store.favorites.filter((id) => store.byId.has(id)).length,
    hd: visible.filter((c) => c.hd).length,
  };
  for (const c of visible) counts[`cat-${c.category}`] = (counts[`cat-${c.category}`] || 0) + 1;
  return counts;
}

/** Category filters that have channels, in display order. */
export function categoryKeys(counts = filterCounts()) {
  const keys = CATEGORY_ORDER.filter((id) => counts[`cat-${id}`]).map((id) => `cat-${id}`);
  // Categories jiotv_go might add later still get listed.
  for (const key of Object.keys(counts)) {
    if (key.startsWith("cat-") && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

export function filterLabel(filter) {
  if (filter === "all") return "All Channels";
  if (filter === "recent") return "Recently Watched";
  if (filter === "fav") return "Favorites";
  if (filter === "hd") return "HD Channels";
  if (filter === "search") return "Search";
  if (filter.startsWith("cat-")) return CATEGORIES[filter.slice(4)] || "Other";
  return "Channels";
}

// ---------------------------------------------------------------- search box

// One search input for the whole app. It lives in the sidebar on wide
// screens and is moved to the top of the results on phones (which have no
// sidebar), so there is never a second box. It is created once and reused,
// because the sidebar re-renders when counts change and must not drop what
// the user is typing.
let searchWrap;
let searchInput;

export function searchBox() {
  if (searchWrap) return searchWrap;
  searchInput = h("input", {
    class: "nav-search-input focusable",
    type: "search",
    placeholder: "Search channels",
    autocomplete: "off",
    spellcheck: "false",
    enterkeyhint: "search",
    "aria-label": "Search channels by name or number",
  });
  searchInput.addEventListener("input", () => {
    store.setQuery(searchInput.value);
    if (!location.hash.startsWith("#/browse/search")) location.hash = "#/browse/search";
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const first = document.querySelector("#view .card");
    if (first) focusEl(first);
  });
  searchWrap = h(
    "label",
    { class: "nav-item nav-search", dataset: { key: "search" } },
    h("span", { class: "nav-icon", "aria-hidden": "true" }, "⌕"),
    searchInput,
  );
  return searchWrap;
}

export function focusSearch() {
  searchBox();
  focusEl(searchInput);
}

/** Clear the query, e.g. when leaving the search page. */
export function clearSearch() {
  searchBox();
  if (searchInput.value || store.query) {
    searchInput.value = "";
    store.setQuery("");
  }
}

// ---------------------------------------------------------------- sidebar

/**
 * Render the sidebar. `active` is the current route key ("all", "cat-12",
 * "guide", "search" …). `actions` maps legend keys to handlers.
 */
export function renderSidebar(root, active, actions) {
  const counts = filterCounts();
  const item = (key, label, href, glyph, count) =>
    h(
      "a",
      {
        class: `nav-item focusable${key === active ? " active" : ""}`,
        href,
        dataset: { key },
      },
      h("span", { class: "nav-icon", "aria-hidden": "true" }, glyph),
      h("span", { class: "nav-label" }, label),
      count !== undefined ? h("span", { class: "nav-count" }, count) : null,
    );

  const categories = categoryKeys(counts).map((key) =>
    item(key, CATEGORIES[key.slice(4)] || "Other", `#/browse/${key}`, "•", counts[key]),
  );

  const legend = (color, label, key, onClick) =>
    h(
      "button",
      { class: "legend-item focusable", type: "button", onclick: onClick, title: `${label} (${key.toUpperCase()})` },
      h("span", { class: `legend-swatch ${color}` }),
      h("span", null, label),
      h("kbd", null, key.toUpperCase()),
    );

  const search = searchBox();
  search.classList.toggle("active", active === "search");
  const hadFocus = search.contains(document.activeElement);

  fill(
    root,
    h(
      "a",
      { class: "brand", href: "#/browse/all", tabindex: "-1" },
      h("img", { src: "/app/img/logo.svg", alt: "" }),
      h("span", null, "Telly"),
    ),
    h(
      "nav",
      { class: "nav", "aria-label": "Library" },
      // On phones the search box is moved into the results instead.
      isCompact() ? null : search,
      item("all", "All Channels", "#/browse/all", ICONS.all, counts.all),
      item("recent", "Recently Watched", "#/browse/recent", ICONS.recent, counts.recent),
      item("fav", "Favorites", "#/browse/fav", ICONS.fav, counts.fav),
      item("hd", "HD Channels", "#/browse/hd", ICONS.hd, counts.hd),
      item("guide", "TV Guide", "#/guide", ICONS.guide),
      h("hr", { class: "nav-sep" }),
      categories,
    ),
    h(
      "div",
      { class: "legend" },
      legend("red", "Settings", "s", actions.settings),
      legend("green", "Favorites", "v", actions.favorites),
      legend("yellow", "Favorite", "f", actions.toggleFavorite),
      legend("blue", "Reload", "r", actions.reload),
    ),
  );
  if (hadFocus && search.isConnected) searchInput.focus({ preventScroll: true });
  // Moving left into the sidebar lands on the active item.
  const activeEl = root.querySelector(".nav-item.active");
  if (activeEl) rememberIn("sidebar", activeEl);
}

// ---------------------------------------------------------------- phone chrome

/** Bottom tab bar for the compact layout. */
export function renderTabbar(root, active, { homeHref, onSettings }) {
  const tab = (key, label, iconName, attrs) =>
    h(
      attrs.href ? "a" : "button",
      {
        class: `tab focusable${key === active ? " active" : ""}`,
        ...(attrs.href ? {} : { type: "button" }),
        "aria-current": key === active ? "page" : null,
        ...attrs,
      },
      icon(iconName),
      h("span", { class: "tab-label" }, label),
    );
  fill(
    root,
    tab("home", "Home", "home", { href: homeHref }),
    tab("guide", "Guide", "guide", { href: "#/guide" }),
    tab("search", "Search", "search", { href: "#/browse/search" }),
    tab("fav", "Favorites", "star", { href: "#/browse/fav" }),
    tab("settings", "Settings", "settings", { onclick: onSettings }),
  );
}

let appbarClock;
/** Top app bar for the compact layout: brand and clock. */
export function renderAppbar(root) {
  if (root.childElementCount) return;
  const clock = h("span", { class: "appbar-clock" });
  const tick = () => (clock.textContent = fmtTime(Date.now()));
  tick();
  clearInterval(appbarClock);
  appbarClock = setInterval(tick, 15_000);
  fill(
    root,
    h(
      "a",
      { class: "appbar-brand", href: "#/browse/all" },
      h("img", { src: "/app/img/logo.svg", alt: "" }),
      h("span", null, "Telly"),
    ),
    clock,
  );
}
