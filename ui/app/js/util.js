// Small DOM and formatting helpers shared by every view.

/**
 * Create an element. `attrs` keys starting with "on" become listeners,
 * `class` sets className, `dataset` merges into data-*, `style` accepts an
 * object of CSS properties (custom properties included).
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "style" && typeof value === "object") {
      for (const [prop, v] of Object.entries(value)) el.style.setProperty(prop, v);
    } else if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "html") el.innerHTML = value;
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, value);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/** Replace an element's children; arrays are flattened, nullish skipped. */
export function fill(el, ...children) {
  clear(el);
  append(el, children);
  return el;
}

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

const pad = (n) => String(n).padStart(2, "0");

/** 24-hour clock, matching the TV app: 12:27 */
export function fmtTime(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDuration(ms) {
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest ? `${hrs} h ${rest} min` : `${hrs} h`;
}

export function fmtDay(offset) {
  if (offset === 0) return "Today";
  if (offset === -1) return "Yesterday";
  if (offset === 1) return "Tomorrow";
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

/** Stable 32-bit hash for picking card colours. */
export function hash(str) {
  let x = 2166136261;
  for (let i = 0; i < str.length; i++) {
    x ^= str.charCodeAt(i);
    x = Math.imul(x, 16777619);
  }
  return x >>> 0;
}

// Vivid gradient pairs in the spirit of the Tizen app's channel tiles.
const PALETTE = [
  ["#2f80ff", "#4338ca"],
  ["#ff4d5e", "#e8458b"],
  ["#d946ef", "#a21caf"],
  ["#eab308", "#84cc16"],
  ["#22c55e", "#16a34a"],
  ["#14b8a6", "#22c55e"],
  ["#f59e0b", "#ec4899"],
  ["#06b6d4", "#3b82f6"],
  ["#ec4899", "#f43f5e"],
  ["#8b5cf6", "#6366f1"],
  ["#f97316", "#ef4444"],
  ["#10b981", "#06b6d4"],
];

export function tileColors(key) {
  const [a, b] = PALETTE[hash(key) % PALETTE.length];
  return { "--c1": a, "--c2": b };
}

let toastTimer;
/**
 * Show a short message. `action` ({label, onClick}) adds a button, e.g.
 * "Reload" when a new version is available.
 */
export function toast(message, ms = 2600, { action } = {}) {
  const el = document.getElementById("toast");
  fill(el, h("span", null, message));
  if (action) {
    el.append(
      h(
        "button",
        {
          class: "toast-action",
          type: "button",
          onclick: () => {
            el.classList.remove("show");
            action.onClick();
          },
        },
        action.label,
      ),
    );
  }
  el.classList.toggle("has-action", Boolean(action));
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
}

// Line icons (24×24, stroke = currentColor) for the tab bar and player.
const ICON_PATHS = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  guide: "M3 5h18M3 12h18M3 19h18M8 3v4M8 10v4M8 17v4",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.6-4.6",
  star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z",
  settings:
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 13a7.5 7.5 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-1.7-1L15 3.5h-4l-.3 2.5a7.5 7.5 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.5 7.5 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 1.7 1l.3 2.5h4l.3-2.5a7.5 7.5 0 0 0 1.7-1l2.4 1 2-3.4z",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  pip: "M3 5h18v14H3zM12 12h7v5h-7z",
  close: "M6 6l12 12M18 6 6 18",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  audio: "M4 15v-3a8 8 0 0 1 16 0v3M4 15a2 2 0 0 0 2 2h1v-6H6a2 2 0 0 0-2 2zM20 15a2 2 0 0 1-2 2h-1v-6h1a2 2 0 0 1 2 2z",
};

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", `icon icon-${name}`);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICON_PATHS[name] || "");
  svg.append(path);
  return svg;
}

const loadedScripts = new Map();
/** Load a classic script once (used for the large player libraries). */
export function loadScript(src) {
  if (!loadedScripts.has(src)) {
    loadedScripts.set(
      src,
      new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = src;
        s.onload = resolve;
        s.onerror = () => {
          loadedScripts.delete(src);
          reject(new Error(`Failed to load ${src}`));
        };
        document.head.append(s);
      }),
    );
  }
  return loadedScripts.get(src);
}

/** Run async tasks with at most `limit` in flight. */
export function limiter(limit) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= limit || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn()
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  return (fn, { front = false } = {}) =>
    new Promise((resolve, reject) => {
      queue[front ? "unshift" : "push"]({ fn, resolve, reject });
      next();
    });
}

/** Up to two initials for a logo placeholder. */
export function initials(name) {
  return name
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
}
