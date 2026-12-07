// Installable-app support: service worker registration, the "new version"
// prompt, and the browser's install prompt.

import { isIOS, isStandalone } from "./layout.js";
import { toast } from "./util.js";

let installEvent = null;

window.addEventListener("beforeinstallprompt", (e) => {
  // Keep the browser's prompt for the Install button in Settings.
  e.preventDefault();
  installEvent = e;
});

window.addEventListener("appinstalled", () => {
  installEvent = null;
  toast("Telly is installed");
});

/** "prompt": the browser can install; "ios": show the Share-menu hint; null: nothing to offer. */
export function installMode() {
  if (isStandalone()) return null;
  if (installEvent) return "prompt";
  if (isIOS()) return "ios";
  return null;
}

export async function install() {
  if (!installEvent) return false;
  installEvent.prompt();
  const { outcome } = await installEvent.userChoice;
  installEvent = null;
  return outcome === "accepted";
}

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data && e.data.type === "update-available") {
      toast("A new version of Telly is available", 15000, {
        action: { label: "Reload", onClick: () => location.reload() },
      });
    }
  });
  navigator.serviceWorker.register("/sw.js").catch((err) => console.warn("Service worker not registered", err));
}

if (isStandalone()) document.documentElement.classList.add("standalone");
