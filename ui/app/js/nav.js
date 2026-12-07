// Spatial navigation for arrow keys / TV remotes, so the whole UI works
// without a mouse. Focusable things are real <button>/<a>/<input> elements
// with the `.focusable` class; Enter activates them natively.
//
// Groups (`data-nav-group`) remember their last focused element, so moving
// from the grid back to the sidebar lands on the active item, not on whatever
// happens to be geometrically closest.

const lastInGroup = new Map();
const scopes = []; // stack of containers that trap focus (modals, player)

export function pushScope(el) {
  scopes.push(el);
}

export function popScope(el) {
  const i = scopes.lastIndexOf(el);
  if (i !== -1) scopes.splice(i, 1);
}

function scopeRoot() {
  return scopes[scopes.length - 1] || document.getElementById("app");
}

function isVisible(el) {
  if (el.disabled || el.closest("[hidden],[inert]")) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

export function focusables(root = scopeRoot()) {
  return [...root.querySelectorAll(".focusable")].filter(isVisible);
}

/** Focus an element and keep it in view. */
export function focusEl(el, { scroll = true } = {}) {
  if (!el) return;
  el.focus({ preventScroll: true });
  const group = el.closest("[data-nav-group]");
  if (group) lastInGroup.set(group.dataset.navGroup, el);
  if (scroll) {
    if (typeof el._scrollIntoView === "function") el._scrollIntoView();
    else el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

const AXES = {
  left: { dx: -1, dy: 0 },
  right: { dx: 1, dy: 0 },
  up: { dx: 0, dy: -1 },
  down: { dx: 0, dy: 1 },
};

function gapBetween(a1, a2, b1, b2) {
  if (b2 < a1) return a1 - b2;
  if (b1 > a2) return b1 - a2;
  return 0; // overlapping
}

/** Best candidate in `dir` from `from`, or null. */
function findNext(from, dir, candidates) {
  const r = from.getBoundingClientRect();
  const { dx, dy } = AXES[dir];
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  let best = null;
  let bestScore = Infinity;
  for (const el of candidates) {
    if (el === from) continue;
    const c = el.getBoundingClientRect();
    let primary;
    let secondary;
    let offset;
    if (dx) {
      const inDir = dx > 0 ? c.left >= r.right - 4 : c.right <= r.left + 4;
      if (!inDir) continue;
      primary = dx > 0 ? c.left - r.right : r.left - c.right;
      secondary = gapBetween(r.top, r.bottom, c.top, c.bottom);
      offset = Math.abs(c.top + c.height / 2 - cy);
    } else {
      const inDir = dy > 0 ? c.top >= r.bottom - 4 : c.bottom <= r.top + 4;
      if (!inDir) continue;
      primary = dy > 0 ? c.top - r.bottom : r.top - c.bottom;
      secondary = gapBetween(r.left, r.right, c.left, c.right);
      offset = Math.abs(c.left + c.width / 2 - cx);
    }
    const score = Math.max(0, primary) + secondary * 3 + offset * 0.05;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

export function move(dir) {
  const list = focusables();
  if (!list.length) return false;
  const current = document.activeElement;
  if (!current || !list.includes(current)) {
    focusEl(list[0]);
    return true;
  }
  const fromGroup = current.closest("[data-nav-group]");

  // A group can name where a direction should go first, e.g. the sidebar
  // sends Right back to the last focused card rather than the nearest chip.
  const exits = fromGroup && fromGroup.dataset[`navExit${dir[0].toUpperCase()}${dir.slice(1)}`];
  if (exits) {
    for (const name of exits.split(/\s+/)) {
      const remembered = lastInGroup.get(name);
      if (remembered && remembered.isConnected && list.includes(remembered)) {
        focusEl(remembered);
        return true;
      }
    }
  }

  let target = findNext(current, dir, list);
  if (!target) return false;

  // Entering a different group: prefer its remembered element.
  const toGroup = target.closest("[data-nav-group]");
  if (toGroup && toGroup !== fromGroup && toGroup.dataset.navRemember !== undefined) {
    const remembered = lastInGroup.get(toGroup.dataset.navGroup);
    if (remembered && remembered.isConnected && list.includes(remembered)) target = remembered;
  }
  focusEl(target);
  return true;
}

/** Focus the first focusable inside `root` (or a preferred element). */
export function focusFirst(root, preferred) {
  if (preferred && preferred.isConnected && isVisible(preferred)) return focusEl(preferred);
  const el = focusables(root)[0];
  if (el) focusEl(el);
}

export function rememberIn(group, el) {
  lastInGroup.set(group, el);
}

const KEY_DIRS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };

/**
 * Handle arrow keys. Returns true if the event was consumed. Text inputs keep
 * Left/Right for the caret unless the caret is already at the edge.
 */
export function handleArrow(e) {
  const dir = KEY_DIRS[e.key];
  if (!dir) return false;
  const t = e.target;
  if (t && t.tagName === "INPUT" && (dir === "left" || dir === "right") && t.type !== "checkbox") {
    const atStart = t.selectionStart === 0 && t.selectionEnd === 0;
    const atEnd = t.selectionStart === t.value.length;
    if ((dir === "left" && !atStart) || (dir === "right" && !atEnd)) return false;
  }
  if (move(dir)) {
    e.preventDefault();
    return true;
  }
  return false;
}
