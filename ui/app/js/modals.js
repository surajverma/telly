// Settings and sign-in dialogs.

import { fetchLoginStatus, logout, rememberLoginStatus, sendOTP, verifyOTP } from "./api.js";
import { isCompact, isTouch } from "./layout.js";
import { focusEl, focusFirst, popScope, pushScope } from "./nav.js";
import { install, installMode } from "./pwa.js";
import { store } from "./store.js";
import { $, fill, h, toast } from "./util.js";
import { BUILD, VERSION } from "./version.js";

const root = () => document.getElementById("modal-root");
let current = null;

export function isModalOpen() {
  return Boolean(current);
}

export function closeModal() {
  if (!current) return false;
  const { el, restore } = current;
  popScope(el);
  el.remove();
  current = null;
  if (restore && restore.isConnected) focusEl(restore, { scroll: false });
  return true;
}

// On phones every dialog is a bottom sheet (CSS); `sheet` marks the ones
// that are sheets on every screen, like a channel's schedule.
function openModal(title, body, { wide = false, sheet = false, initialFocus = null } = {}) {
  closeModal();
  const restore = document.activeElement;
  const el = h(
    "div",
    { class: "modal-backdrop", onclick: (e) => e.target === e.currentTarget && closeModal() },
    h(
      "div",
      {
        class: `modal${wide ? " wide" : ""}${sheet ? " sheet" : ""}`,
        role: "dialog",
        "aria-modal": "true",
        "aria-label": title,
      },
      h("div", { class: "sheet-grip", "aria-hidden": "true" }),
      h(
        "div",
        { class: "modal-head" },
        h("h2", null, title),
        h("button", { class: "osd-btn focusable", type: "button", "aria-label": "Close", onclick: closeModal }, "✕"),
      ),
      body,
    ),
  );
  root().append(el);
  pushScope(el);
  current = { el, restore };
  focusFirst($(".modal-body", el) || el, initialFocus);
  return el;
}

/** A bottom sheet (e.g. a channel's schedule). */
export function openSheet(title, body) {
  return openModal(title, body, { wide: true, sheet: true });
}

// ---------------------------------------------------------------- settings

export function openSettings({ onReload }) {
  const body = h("div", { class: "modal-body settings" });

  const row = (label, hint, control) =>
    h(
      "div",
      { class: "set-row" },
      h("div", null, h("div", { class: "set-label" }, label), hint ? h("div", { class: "set-hint" }, hint) : null),
      control,
    );

  const toggle = (key) => {
    const b = h("button", { class: "toggle focusable", type: "button", role: "switch" });
    const sync = () => {
      b.setAttribute("aria-checked", String(Boolean(store.settings[key])));
      b.textContent = store.settings[key] ? "On" : "Off";
    };
    b.addEventListener("click", () => {
      store.setSetting(key, !store.settings[key]);
      sync();
    });
    sync();
    return b;
  };

  const QUALITIES = ["auto", "high", "medium", "low"];
  const quality = h("button", { class: "toggle focusable", type: "button" });
  const syncQ = () => (quality.textContent = store.settings.quality[0].toUpperCase() + store.settings.quality.slice(1));
  quality.addEventListener("click", () => {
    const i = QUALITIES.indexOf(store.settings.quality);
    store.setSetting("quality", QUALITIES[(i + 1) % QUALITIES.length]);
    syncQ();
  });
  syncQ();

  const playMode = h("button", { class: "toggle focusable", type: "button" });
  const syncMode = () => (playMode.textContent = store.settings.playMode === "full" ? "Full screen" : "Inline");
  playMode.addEventListener("click", () => {
    store.setSetting("playMode", store.settings.playMode === "full" ? "inline" : "full");
    syncMode();
  });
  syncMode();

  const account = h("div", { class: "set-account" });
  const renderAccount = () => {
    const state = store.loggedIn;
    const label = state === true ? "Signed in" : state === false ? "Not signed in" : "Unknown";
    fill(
      account,
      h("span", { class: `status ${state === true ? "ok" : state === false ? "bad" : ""}` }, label),
      state === true
        ? h(
            "button",
            {
              class: "btn btn-ghost focusable",
              type: "button",
              onclick: async (e) => {
                // Two presses, so a stray Enter on a remote can't sign out.
                const b = e.currentTarget;
                if (!b.dataset.confirm) {
                  b.dataset.confirm = "1";
                  b.textContent = "Press again to sign out";
                  return;
                }
                await logout();
                rememberLoginStatus(false);
                store.loggedIn = await fetchLoginStatus({ maxAge: 0 });
                toast("Signed out");
                renderAccount();
  // Opening Settings re-checks the account (one request, only on demand).
  fetchLoginStatus({ maxAge: 0 }).then((state) => {
    if (state === store.loggedIn) return;
    store.loggedIn = state;
    if (account.isConnected) renderAccount();
  });
              },
            },
            "Sign out",
          )
        : h("button", { class: "btn focusable", type: "button", onclick: () => openLogin() }, "Sign in"),
    );
  };
  renderAccount();
  // Opening Settings re-checks the account (one request, only on demand).
  fetchLoginStatus({ maxAge: 0 }).then((state) => {
    if (state === store.loggedIn) return;
    store.loggedIn = state;
    if (account.isConnected) renderAccount();
  });

  fill(
    body,
    row("JioTV account", "Sign in with your Jio number and an OTP.", account),
    row("Stream quality", "Auto lets the player adapt. Fixed levels help on slow Wi-Fi.", quality),
    row("Hide subscription channels", "Channels JioTV only plays with a separate subscription.", toggle("hidePremium")),
    installRow(row),
    isTouch()
      ? null
      : row("Live preview", "Play the focused channel, muted, in the top panel.", toggle("preview")),
    row("Play channels", "Inline plays in the top panel first; select it again for full screen.", playMode),
    isCompact()
      ? row(
          "Play on open",
          "Start the last channel you watched (muted) at the top when Telly opens.",
          toggle("resumePhone"),
        )
      : row("Resume last channel", "Start playing the channel you watched last when Telly opens.", toggle("resumeLast")),
    row(
      "Reload channel list",
      "Fetch channels again from JioTV Go.",
      h(
        "button",
        { class: "btn btn-ghost focusable", type: "button", onclick: () => (closeModal(), onReload()) },
        "Reload",
      ),
    ),
    row(
      "Favourites",
      "Save your favourites to a file, or load them on another device or browser.",
      h(
        "div",
        { class: "set-actions" },
        h("button", { class: "btn btn-ghost focusable", type: "button", onclick: exportFavorites }, "Export"),
        h("button", { class: "btn btn-ghost focusable", type: "button", onclick: importFavorites }, "Import"),
      ),
    ),
    row(
      "Classic interface",
      "The original JioTV Go web UI.",
      h("a", { class: "btn btn-ghost focusable", href: "/classic", target: "_blank", rel: "noopener" }, "Open"),
    ),
    h(
      "p",
      { class: "set-about" },
      isTouch()
        ? "Tap a channel to play it at the top; tap the player for full screen. In full screen, swipe up or down to change channel. "
        : "Keys: arrows move · Enter selects · Back/Esc returns · S settings · V favourites · F favourite · R reload · / search · G guide · M mute · digits jump to a channel. ",
      "Streams, EPG and sign-in come from ",
      h("a", { href: "https://github.com/jiotv-go/jiotv_go", target: "_blank", rel: "noopener" }, "JioTV Go"),
      " (CC BY 4.0). This is an alternative interface on top of it. ",
      h("span", { class: "set-version" }, `Telly ${VERSION} · build ${BUILD}`),
    ),
  );
  openModal("Settings", body, { wide: true, initialFocus: quality });
}

// ---------------------------------------------------------------- favourites file

const FAV_FORMAT = "telly-favorites";

function exportFavorites() {
  const favorites = store.favorites
    .map((id) => store.byId.get(id))
    .filter(Boolean)
    .map((c) => ({ id: c.id, name: c.name }));
  if (!favorites.length) return toast("No favourites to export yet");
  const data = { format: FAV_FORMAT, version: 1, app: `Telly ${VERSION}`, exported: new Date().toISOString(), favorites };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = h("a", { href: url, download: "telly-favorites.json" });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`Exported ${favorites.length} favourite${favorites.length === 1 ? "" : "s"}`);
}

/** Merge favourites from a file. Exported for tests. */
export function mergeFavorites(data) {
  if (!data || data.format !== FAV_FORMAT || !Array.isArray(data.favorites)) throw new Error("not a Telly favourites file");
  const byName = new Map(store.channels.map((c) => [c.name.toLowerCase(), c]));
  let added = 0;
  let missing = 0;
  const merged = [...store.favorites];
  for (const f of data.favorites) {
    // Match by id; fall back to the name in case ids changed.
    const c = store.byId.get(String(f.id)) || byName.get(String(f.name || "").toLowerCase());
    if (!c) missing++;
    else if (!merged.includes(c.id)) {
      merged.push(c.id);
      added++;
    }
  }
  store.favorites.splice(0, store.favorites.length, ...merged);
  store.persist();
  store.emit("favorites");
  return { added, missing };
}

function importFavorites() {
  const input = h("input", { type: "file", accept: ".json,application/json", hidden: true });
  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    input.remove();
    if (!file) return;
    try {
      const { added, missing } = mergeFavorites(JSON.parse(await file.text()));
      toast(
        `Imported ${added} favourite${added === 1 ? "" : "s"}${missing ? ` · ${missing} not found on this server` : ""}`,
        4000,
      );
    } catch (err) {
      toast(`Couldn't import: ${err.message}`, 4000);
    }
  });
  document.body.append(input);
  input.click();
}

function installRow(row) {
  const mode = installMode();
  if (mode === "prompt") {
    return row(
      "Install app",
      "Add Telly to your home screen or desktop. It opens in its own window, like a native app.",
      h(
        "button",
        {
          class: "btn focusable",
          type: "button",
          onclick: async (e) => {
            if (await install()) e.currentTarget.closest(".set-row")?.remove();
          },
        },
        "Install",
      ),
    );
  }
  if (mode === "ios") {
    return row("Install app", "In Safari, tap Share, then “Add to Home Screen”.", h("span", { class: "set-hint" }, "Safari only"));
  }
  return null;
}

// ---------------------------------------------------------------- login

export function openLogin() {
  const body = h("div", { class: "modal-body login" });
  const number = h("input", {
    class: "field focusable",
    type: "tel",
    inputmode: "numeric",
    maxlength: "10",
    placeholder: "10-digit Jio number",
    autocomplete: "tel-national",
    "aria-label": "Jio mobile number",
  });
  const otp = h("input", {
    class: "field focusable",
    type: "text",
    inputmode: "numeric",
    maxlength: "6",
    placeholder: "OTP",
    autocomplete: "one-time-code",
    "aria-label": "OTP",
  });
  const error = h("p", { class: "login-error", role: "alert" });
  const sendBtn = h("button", { class: "btn focusable", type: "button" }, "Send OTP");
  const verifyBtn = h("button", { class: "btn focusable", type: "button" }, "Verify & sign in");
  const step2 = h(
    "div",
    { class: "login-step", hidden: true },
    h("label", null, "Enter the OTP sent to your number"),
    otp,
    verifyBtn,
  );

  const busy = (b, on, label) => {
    b.disabled = on;
    if (label) b.textContent = label;
  };

  sendBtn.addEventListener("click", async () => {
    error.textContent = "";
    const n = number.value.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
    if (n.length !== 10) {
      error.textContent = "Enter your 10-digit Jio number.";
      return;
    }
    busy(sendBtn, true, "Sending…");
    try {
      await sendOTP(n);
      step2.hidden = false;
      focusEl(otp);
      busy(sendBtn, false, "Resend OTP");
    } catch {
      error.textContent = "Couldn't send the OTP. Check the number and try again.";
      busy(sendBtn, false, "Send OTP");
    }
  });

  verifyBtn.addEventListener("click", async () => {
    error.textContent = "";
    const n = number.value.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
    const code = otp.value.replace(/\D/g, "");
    if (!code) {
      error.textContent = "Enter the OTP.";
      return;
    }
    busy(verifyBtn, true, "Verifying…");
    try {
      if (await verifyOTP(n, code)) {
        store.loggedIn = true;
        rememberLoginStatus(true);
        closeModal();
        toast("Signed in to JioTV");
        store.emit("login");
      } else {
        error.textContent = "The OTP is incorrect or expired.";
      }
    } catch {
      error.textContent = "Couldn't verify the OTP. Try again.";
    }
    busy(verifyBtn, false, "Verify & sign in");
  });

  for (const [input, button] of [
    [number, sendBtn],
    [otp, verifyBtn],
  ]) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        button.click();
      }
    });
  }

  body.append(
    h("p", { class: "set-hint" }, "JioTV Go needs your Jio account to fetch streams. The OTP goes to your Jio number."),
    h(
      "div",
      { class: "login-step" },
      h("label", null, "Jio mobile number"),
      h("div", { class: "phone" }, h("span", null, "+91"), number),
      sendBtn,
    ),
    step2,
    error,
  );
  openModal("Sign in to JioTV", body);
}
