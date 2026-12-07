// Left navigation: library shortcuts, categories with counts, key legend.

import { CATEGORIES } from "./api.js";
import { store } from "./store.js";
import { rememberIn } from "./nav.js";
import { h, fill } from "./util.js";

// Shown in this order when a category has channels.
const CATEGORY_ORDER = [12, 5, 6, 8, 7, 13, 10, 9, 16, 15, 17, 18, 19];

const ICONS = {
  search: "⌕",
  all: "▦",
  recent: "↺",
  fav: "★",
  hd: "◆",
  guide: "☷",
};

export function filterCounts() {
  const visible = store.visible();
  const counts = {
    all: visible.length,
    recent: store.recent.filter((id) => store.byId.has(id)).length,
    fav: store.favorites.filter((id) => store.byId.has(id)).length,
    hd: visible.filter((c) => c.hd).length,
  };
  for (const c of visible) counts[`cat-${c.category}`] = (counts[`cat-${c.category}`] || 0) + 1;
  return counts;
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

/**
 * Render the sidebar. `active` is the current route key ("all", "cat-12",
 * "guide", "search" …). `actions` maps legend keys to handlers.
 */
export function renderSidebar(root, active, actions) {
  const counts = filterCounts();
  const item = (key, label, href, icon, count) =>
    h(
      "a",
      {
        class: `nav-item focusable${key === active ? " active" : ""}`,
        href,
        dataset: { key },
      },
      h("span", { class: "nav-icon", "aria-hidden": "true" }, icon),
      h("span", { class: "nav-label" }, label),
      count !== undefined ? h("span", { class: "nav-count" }, count) : null,
    );

  const categories = CATEGORY_ORDER.filter((id) => counts[`cat-${id}`]).map((id) =>
    item(`cat-${id}`, CATEGORIES[id], `#/browse/cat-${id}`, "•", counts[`cat-${id}`]),
  );
  // Categories jiotv_go might add later still get listed.
  for (const key of Object.keys(counts)) {
    const id = Number(key.slice(4));
    if (key.startsWith("cat-") && !CATEGORY_ORDER.includes(id)) {
      categories.push(item(key, CATEGORIES[id] || "Other", `#/browse/${key}`, "•", counts[key]));
    }
  }

  const legend = (color, label, key, onClick) =>
    h(
      "button",
      { class: "legend-item focusable", type: "button", onclick: onClick, title: `${label} (${key.toUpperCase()})` },
      h("span", { class: `legend-swatch ${color}` }),
      h("span", null, label),
      h("kbd", null, key.toUpperCase()),
    );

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
      item("search", "Search", "#/browse/search", ICONS.search),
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
  // Moving left into the sidebar lands on the active item.
  const activeEl = root.querySelector(".nav-item.active");
  if (activeEl) rememberIn("sidebar", activeEl);
}
