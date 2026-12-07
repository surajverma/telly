// TV guide for phones: a "what's on now" list (channel, current show with
// progress, what's next). Tapping a channel opens its schedule in a bottom
// sheet with a day picker, where live shows play and past ones play
// catch-up. Loads EPG only for rows on screen, like the grid.

import { CATEGORIES, fetchEPG, nowNext, peekEPG } from "../api.js";
import { isTouch } from "../layout.js";
import { closeModal, openSheet } from "../modals.js";
import { focusEl } from "../nav.js";
import { store } from "../store.js";
import { $, $$, fill, fmtDay, fmtTime, h, initials, tileColors } from "../util.js";

const DAYS = [-7, -6, -5, -4, -3, -2, -1, 0, 1];
const CATEGORY_FILTERS = [0, 12, 5, 6, 8, 7, 13, 10, 9, 16, 15, 17];

function logoTile(c, cls) {
  return h(
    "span",
    { class: cls, style: tileColors(c.id + c.name) },
    c.logo
      ? h("img", {
          src: c.logo,
          alt: "",
          loading: "lazy",
          onerror: (e) => e.currentTarget.replaceWith(h("span", { class: "tile-fallback" }, initials(c.name))),
        })
      : h("span", { class: "tile-fallback" }, initials(c.name)),
  );
}

export function createGuideList(container, { onPlay, onCatchup, state = {} }) {
  let category = state.category ?? 0;

  const slot = h("div", { class: "gl-player-slot" });
  const cats = h("nav", { class: "chips filter-chips", "data-nav-group": "guide-cats", "aria-label": "Category" });
  const list = h("div", { class: "gl-list", "data-nav-group": "guide", "data-nav-remember": "" });
  const scroller = h("div", { class: "gl-scroll" }, h("h2", { class: "rail-title" }, "TV Guide"), cats, list);
  fill(container, slot, scroller);
  container.className = "view view-guide-list";

  // ---------------------------------------------------------- rows
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        io.unobserve(entry.target);
        fetchEPG(entry.target.dataset.id).then(() => updateRow(entry.target));
      }
    },
    { root: scroller, rootMargin: "300px 0px" },
  );

  function updateRow(row) {
    const { now, next } = nowNext(peekEPG(row.dataset.id));
    const t = Date.now();
    $(".gl-now", row).textContent = now ? now.title : peekEPG(row.dataset.id) ? "No programme information" : "";
    $(".gl-next", row).textContent = next ? `Next ${fmtTime(next.start)} · ${next.title}` : "";
    const bar = $(".gl-progress", row);
    bar.hidden = !now;
    if (now) $(".progress-fill", bar).style.width = `${Math.min(100, ((t - now.start) / (now.end - now.start)) * 100)}%`;
  }

  function row(c) {
    const el = h(
      "button",
      {
        class: `gl-row focusable${store.playingId === c.id ? " is-playing" : ""}`,
        type: "button",
        dataset: { id: c.id },
        onclick: () => openSchedule(c),
      },
      logoTile(c, "gl-logo"),
      h(
        "span",
        { class: "gl-info" },
        h("span", { class: "gl-name" }, h("span", { class: "gl-num" }, c.number), c.name),
        h("span", { class: "gl-now" }),
        h("span", { class: "progress gl-progress", hidden: true }, h("span", { class: "progress-fill" })),
        h("span", { class: "gl-next" }),
      ),
      h("span", { class: "gl-chevron", "aria-hidden": "true" }, "›"),
    );
    return el;
  }

  function renderCats() {
    fill(
      cats,
      CATEGORY_FILTERS.map((id) =>
        h(
          "button",
          {
            class: `chip focusable${id === category ? " active" : ""}`,
            type: "button",
            onclick: () => {
              category = id;
              renderCats();
              renderList();
            },
          },
          id ? CATEGORIES[id] : "All",
        ),
      ),
    );
  }

  function renderList() {
    const channels = store.available().filter((c) => !category || c.category === category);
    io.disconnect();
    const frag = document.createDocumentFragment();
    for (const c of channels) frag.append(row(c));
    fill(list, frag);
    for (const el of list.children) {
      if (peekEPG(el.dataset.id)) updateRow(el);
      else io.observe(el);
    }
    scroller.scrollTop = 0;
  }

  // ---------------------------------------------------------- schedule sheet
  function openSchedule(c, day = 0) {
    const dayChips = h("div", { class: "chips sheet-days", role: "toolbar", "aria-label": "Day" });
    const items = h("div", { class: "sched-list" }, h("p", { class: "sched-empty" }, "Loading…"));
    const watch = h(
      "button",
      {
        class: "btn focusable",
        type: "button",
        onclick: () => {
          closeModal();
          onPlay(c);
        },
      },
      "▶ Watch live",
    );
    const body = h(
      "div",
      { class: "modal-body sched" },
      h("div", { class: "sched-head" }, logoTile(c, "gl-logo"), h("div", { class: "sched-sub" }, `Channel ${c.number}`), watch),
      dayChips,
      items,
    );

    const showDay = (d) => {
      fill(
        dayChips,
        DAYS.map((x) =>
          h(
            "button",
            { class: `chip focusable${x === d ? " active" : ""}`, type: "button", onclick: () => showDay(x) },
            fmtDay(x),
          ),
        ),
      );
      const activeChip = $(".chip.active", dayChips);
      if (activeChip) dayChips.scrollLeft = Math.max(0, activeChip.offsetLeft - 40);
      fill(items, h("p", { class: "sched-empty" }, "Loading…"));
      fetchEPG(c.id, d, { priority: true }).then((progs) => {
        if (!items.isConnected) return;
        const t = Date.now();
        if (!progs.length) return fill(items, h("p", { class: "sched-empty" }, "No programme information"));
        fill(
          items,
          progs.map((p) => {
            const live = p.start <= t && t < p.end;
            const past = p.end <= t;
            const canCatchup = past && c.catchup;
            const status = live ? "On now" : canCatchup ? "↺ Catch-up" : "";
            return h(
              "button",
              {
                class: `sched-item focusable${live ? " on-now" : ""}${past ? " past" : ""}${canCatchup ? " catchup" : ""}`,
                type: "button",
                disabled: !(live || canCatchup),
                onclick: () => {
                  closeModal();
                  if (live) onPlay(c);
                  else onCatchup(c, p);
                },
              },
              h("span", { class: "sched-time" }, fmtTime(p.start)),
              h("span", { class: "sched-title" }, p.title, p.description ? h("small", null, p.description) : null),
              status ? h("span", { class: "sched-status" }, status) : null,
            );
          }),
        );
        const now = $(".sched-item.on-now", items);
        if (now) now.scrollIntoView({ block: "center" });
      });
    };
    openSheet(c.name, body);
    showDay(day);
  }

  // ---------------------------------------------------------- lifecycle
  const timer = setInterval(() => {
    for (const el of list.children) if (peekEPG(el.dataset.id)) updateRow(el);
  }, 60_000);

  const unsubscribe = store.on((what) => {
    if (what === "channels" || what === "settings") renderList();
    if (what === "playing") for (const el of list.children) el.classList.toggle("is-playing", el.dataset.id === store.playingId);
  });

  renderCats();
  renderList();

  return {
    state: () => ({ category }),
    focusDefault() {
      if (isTouch()) return;
      const first = list.firstElementChild;
      if (first) focusEl(first);
    },
    focusedChannel() {
      const el = document.activeElement?.closest?.(".gl-row");
      return el ? store.byId.get(el.dataset.id) : null;
    },
    pause() {},
    playerSlot: () => slot,
    resume() {},
    destroy() {
      clearInterval(timer);
      io.disconnect();
      unsubscribe();
      for (const el of $$(".gl-row", list)) io.unobserve(el);
    },
  };
}
