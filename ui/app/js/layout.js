// Layout and device detection shared by the views.
//
// "Compact" is the phone layout: bottom tab bar, chips instead of the
// sidebar, a list instead of the guide timeline. Landscape phones (short and
// touch-driven) count as compact too.

export const compactQuery = window.matchMedia("(max-width: 900px), (pointer: coarse) and (max-height: 500px)");
export const isCompact = () => compactQuery.matches;

/** Touch-first device (phone/tablet): no hover, coarse pointer. */
export const touchQuery = window.matchMedia("(hover: none) and (pointer: coarse)");
export const isTouch = () => touchQuery.matches;

export const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

export const isIOS = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
