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
export function toast(message, ms = 2600) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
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
