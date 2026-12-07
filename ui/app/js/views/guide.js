// TV Guide: channels down the side, a day's timeline across, programmes as
// focusable blocks. Live programmes play the channel; past ones play
// catch-up when the channel supports it.

import { CATEGORIES, fetchEPG } from "../api.js";
import { focusEl } from "../nav.js";
import { store } from "../store.js";
import { $, fill, fmtDay, fmtDuration, fmtTime, h, tileColors } from "../util.js";

const PX_PER_MIN = 5;
const SLOT_MIN = 30;
const CHANNEL_COL = 230;
const DAYS = [-7, -6, -5, -4, -3, -2, -1, 0, 1];
const CATEGORY_FILTERS = [0, 12, 5, 6, 8, 7, 13, 10, 9, 16, 15, 17];

function dayStart(offset) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d.getTime();
}

export function createGuide(container, { onPlay, onCatchup, state = {} }) {
  let day = state.day ?? 0;
  let category = state.category ?? 0;
  let channels = [];

  const playerSlotEl = h("div", { class: "guide-player-slot" });
  const details = h(
    "section",
    { class: "guide-details" },
    h(
      "div",
      { class: "guide-info" },
      h("div", { class: "eyebrow" }),
      h("h1", { class: "guide-title" }),
      h("div", { class: "hero-time" }),
      h("p", { class: "hero-desc" }),
    ),
    playerSlotEl,
    h("div", { class: "clock" }),
  );
  const days = h("div", { class: "chips", "data-nav-group": "guide-days", role: "toolbar", "aria-label": "Day" });
  const cats = h("div", { class: "chips", "data-nav-group": "guide-cats", role: "toolbar", "aria-label": "Category" });
  const timeline = h("div", { class: "g-timeline" });
  const rows = h("div", { class: "g-rows", "data-nav-group": "guide", "data-nav-remember": "" });
  const scroller = h(
    "div",
    { class: "g-scroll" },
    h("div", { class: "g-head" }, h("div", { class: "g-corner" }, "Channel"), timeline),
    rows,
  );
  fill(container, details, h("div", { class: "guide-filters" }, days, cats), scroller);
  container.className = "view view-guide";
  container.style.setProperty("--ch-col", `${CHANNEL_COL}px`);

  const clock = $(".clock", details);
  const tick = () => (clock.textContent = fmtTime(Date.now()));
  tick();

  const width = 24 * 60 * PX_PER_MIN;
  const xOf = (ms) => ((ms - dayStart(day)) / 60000) * PX_PER_MIN;

  // ---------------------------------------------------------- filters
  function chip(label, active, onClick) {
    return h(
      "button",
      {
        class: `chip focusable${active ? " active" : ""}`,
        type: "button",
        "aria-pressed": String(active),
        onclick: onClick,
      },
      label,
    );
  }

  function renderFilters() {
    fill(
      days,
      DAYS.map((d) =>
        chip(fmtDay(d), d === day, () => {
          day = d;
          renderFilters();
          renderGrid();
          focusEl($(".chip.active", days), { scroll: false });
        }),
      ),
    );
    fill(
      cats,
      CATEGORY_FILTERS.map((id) =>
        chip(id ? CATEGORIES[id] : "All", id === category, () => {
          category = id;
          renderFilters();
          renderGrid();
          focusEl($(".chip.active", cats), { scroll: false });
        }),
      ),
    );
  }

  // ---------------------------------------------------------- grid
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        io.unobserve(entry.target);
        loadRow(entry.target);
      }
    },
    { root: scroller, rootMargin: "600px 0px" },
  );

  function renderTimeline() {
    const start = dayStart(day);
    const frag = document.createDocumentFragment();
    for (let m = 0; m < 24 * 60; m += SLOT_MIN) {
      frag.append(h("div", { class: "g-slot", style: { left: `${m * PX_PER_MIN}px` } }, fmtTime(start + m * 60000)));
    }
    fill(timeline, frag);
    timeline.style.width = `${width}px`;
  }

  function placeholder(c, label) {
    return programmeButton(c, null, label);
  }

  function programmeButton(c, p, label) {
    const now = Date.now();
    const left = p ? Math.max(0, xOf(p.start)) : 0;
    const right = p ? Math.min(width, xOf(p.end)) : width;
    const live = p && p.start <= now && now < p.end;
    const past = p && p.end <= now;
    const canCatchup = past && c.catchup;
    const el = h(
      "button",
      {
        class: `g-prog focusable${live ? " on-now" : ""}${past ? " past" : ""}${canCatchup ? " catchup" : ""}${p ? "" : " empty"}`,
        type: "button",
        style: { left: `${left}px`, width: `${Math.max(right - left, 2)}px` },
        onclick: () => {
          if (!p || live) onPlay(c);
          else if (canCatchup) onCatchup(c, p);
        },
        onmouseenter: (e) => focusEl(e.currentTarget, { scroll: false }),
      },
      h("span", { class: "g-prog-title" }, p ? p.title : label),
      p ? h("span", { class: "g-prog-time" }, `${fmtTime(p.start)} – ${fmtTime(p.end)}`) : null,
    );
    el._prog = p;
    el._channel = c;
    el._scrollIntoView = () => ensureVisible(el);
    return el;
  }

  function loadRow(row) {
    const c = store.byId.get(row.dataset.id);
    if (!c) return;
    const target = day;
    fetchEPG(c.id, day).then((list) => {
      if (target !== day || !row.isConnected) return;
      const lane = $(".g-lane", row);
      const hadFocus = lane.contains(document.activeElement);
      const start = dayStart(day);
      const end = start + 24 * 3600 * 1000;
      const progs = list.filter((p) => p.end > start && p.start < end);
      fill(lane, progs.length ? progs.map((p) => programmeButton(c, p)) : placeholder(c, "No programme information"));
      if (hadFocus) {
        const pick = $(".g-prog.on-now", lane) || $(".g-prog", lane);
        focusEl(pick);
      }
    });
  }

  function renderGrid() {
    channels = store.available().filter((c) => !category || c.category === category);
    renderTimeline();
    io.disconnect();
    const frag = document.createDocumentFragment();
    for (const c of channels) {
      const row = h(
        "div",
        { class: "g-row", dataset: { id: c.id } },
        h(
          "button",
          {
            class: "g-ch",
            type: "button",
            tabindex: "-1",
            onclick: () => onPlay(c),
          },
          h("span", { class: "num" }, c.number),
          h(
            "span",
            { class: "g-ch-logo", style: tileColors(c.id + c.name) },
            c.logo ? h("img", { src: c.logo, alt: "", loading: "lazy" }) : null,
          ),
          h("span", { class: "g-ch-name" }, c.name),
        ),
        h("div", { class: "g-lane", style: { width: `${width}px` } }, placeholder(c, "Loading…")),
      );
      frag.append(row);
    }
    fill(rows, frag);
    for (const row of rows.children) io.observe(row);
    rows.style.setProperty("--now-x", `${xOf(Date.now())}px`);
    rows.classList.toggle("show-now", day === 0);
    scrollToNow();
  }

  function scrollToNow() {
    const target = day === 0 ? xOf(Date.now()) - 60 * PX_PER_MIN : 18 * 60 * PX_PER_MIN;
    scroller.scrollLeft = Math.max(0, target);
  }

  // Keep a focused programme readable: long blocks only need their start
  // (or at least a chunk of them) on screen, not the whole thing.
  function ensureVisible(el) {
    const viewLeft = scroller.scrollLeft;
    const colWidth = $(".g-corner", scroller).offsetWidth;
    const viewWidth = scroller.clientWidth - colWidth;
    const left = el.offsetLeft;
    const right = left + el.offsetWidth;
    if (right < viewLeft + 80 || left > viewLeft + viewWidth - 80) {
      scroller.scrollLeft = Math.max(0, left - 40);
    }
    const row = el.closest(".g-row");
    const headH = $(".g-head", scroller).offsetHeight;
    const top = row.offsetTop - headH;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (row.offsetTop + row.offsetHeight > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = row.offsetTop + row.offsetHeight - scroller.clientHeight;
    }
  }

  // ---------------------------------------------------------- details
  rows.addEventListener("focusin", (e) => {
    const el = e.target.closest(".g-prog");
    if (!el) return;
    const c = el._channel;
    const p = el._prog;
    const cat = CATEGORIES[c.category] || "";
    $(".eyebrow", details).textContent = `Channel ${c.number} · ${c.name}${cat ? ` · ${cat}` : ""}`;
    $(".guide-title", details).textContent = p ? p.title : c.name;
    const now = Date.now();
    let when = "";
    if (p) {
      when = `${fmtDay(day)} · ${fmtTime(p.start)} – ${fmtTime(p.end)} · ${fmtDuration(p.end - p.start)}`;
      if (p.start <= now && now < p.end) when += " · On now — press Enter to watch";
      else if (p.end <= now)
        when += c.catchup ? " · Catch-up available — press Enter" : " · No catch-up on this channel";
    }
    $(".hero-time", details).textContent = when;
    $(".hero-desc", details).textContent = p ? p.description : "";
  });

  const timer = setInterval(() => {
    tick();
    rows.style.setProperty("--now-x", `${xOf(Date.now())}px`);
  }, 30_000);

  const unsubscribe = store.on((what) => {
    if (what === "channels" || what === "settings") renderGrid();
  });

  renderFilters();
  renderGrid();

  return {
    state: () => ({ day, category }),
    focusDefault() {
      const firstRow = rows.firstElementChild;
      if (!firstRow) return focusEl($(".chip.active", days));
      // Focus the live programme of the first row once it has loaded.
      const pick = () => $(".g-prog.on-now", firstRow) || $(".g-prog", firstRow);
      focusEl(pick());
      fetchEPG(firstRow.dataset.id, day).then(() =>
        setTimeout(() => {
          if (rows.contains(document.activeElement) && firstRow.contains(document.activeElement)) focusEl(pick());
        }, 0),
      );
    },
    focusedChannel() {
      const el = document.activeElement && document.activeElement.closest?.(".g-prog");
      return el ? el._channel : null;
    },
    pause() {},
    /** Where the inline player sits: beside the programme details. */
    playerSlot: () => playerSlotEl,
    resume() {},
    destroy() {
      clearInterval(timer);
      io.disconnect();
      unsubscribe();
    },
  };
}
