#!/usr/bin/env node
// Smoke test: starts the dev server with the mock JioTV Go API, then drives
// Telly in headless Chromium on desktop and phone sizes. CI runs this before
// publishing an image; it exits non-zero if anything fails.
//
//   npm test            (needs ffmpeg for the mock video, and Playwright's Chromium)

const { spawn } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { chromium, devices } = require("playwright");

const PORT = Number(process.env.SMOKE_PORT || 8099);
const BASE = `http://localhost:${PORT}`;
const ROOT = join(__dirname, "..");
let failures = 0;

function check(cond, name) {
  console.log(`${cond ? "  ✓" : "  ✗"} ${name}`);
  if (!cond) failures++;
}

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${BASE}/channels`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("dev server did not start");
}

async function videoAdvances(page) {
  const t1 = await page.evaluate(() => document.querySelector(".player-video")?.currentTime || 0);
  await page.waitForTimeout(1500);
  const t2 = await page.evaluate(() => document.querySelector(".player-video")?.currentTime || 0);
  return t2 > t1;
}

async function desktop(browser) {
  console.log("Desktop");
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(`${BASE}/#/browse/all`);
  await p.waitForSelector(".card");
  check((await p.locator(".card").count()) > 50, "channel grid renders");
  check((await p.locator("input[type=search]").count()) === 1, "exactly one search box");

  await p.keyboard.press("/");
  await p.keyboard.type("news");
  await p.waitForTimeout(400);
  check((await p.textContent(".rail-title")).includes("Results for"), "search shows results");
  await p.click('.nav-item[data-key="all"]');

  // Odd ids get the single-level mock stream.
  const id = await p.evaluate(
    () => [...document.querySelectorAll(".card")].map((c) => c.dataset.id).find((x) => Number(x) % 2 === 1),
  );
  await p.click(`.card[data-id="${id}"]`);
  await p.waitForTimeout(2500);
  check(await p.evaluate(() => document.querySelector(".player")?.classList.contains("inline")), "click plays inline");
  check(await videoAdvances(p), "inline video is playing");
  await p.keyboard.press("Enter");
  await p.waitForTimeout(800);
  check((await p.evaluate(() => location.hash)).startsWith("#/play/"), "Enter on the playing channel goes full screen");
  check(await videoAdvances(p), "full-screen video keeps playing");
  await p.keyboard.press("Escape");
  await p.waitForTimeout(600);
  check(await p.evaluate(() => document.querySelector(".player")?.classList.contains("inline")), "Back returns inline");
  await p.keyboard.press("Escape");
  await p.waitForTimeout(600);
  check(!(await p.$(".player")), "Back again stops playback");

  // Switching channels must not wait for a player that is slow to shut down
  // (a DRM player waiting on a slow request): simulate one that never does.
  await p.evaluate((x) => (location.hash = `#/play/${x}`), id);
  await p.waitForTimeout(3000);
  await p.evaluate(async () => {
    const m = await import("/app/js/engine.js");
    const orig = m.Engine.prototype.stop;
    m.Engine.prototype.stop = function () {
      this.shaka = { destroy: () => new Promise(() => {}) };
      m.Engine.prototype.stop = orig;
      return orig.call(this);
    };
  });
  const before = Date.now();
  await p.keyboard.press("ArrowDown");
  const switched = await p
    .waitForFunction(
      () => {
        const v = document.querySelector(".player-video");
        return v.currentTime > 1 && !v.paused && document.querySelector(".player-spinner").hidden;
      },
      null,
      { timeout: 12000 },
    )
    .then(() => true, () => false);
  check(switched, `channel switch survives a stuck player shutdown (${Date.now() - before} ms)`);
  await p.keyboard.press("Escape");
  await p.waitForTimeout(600);
  await p.keyboard.press("Escape");

  // Quality menu on a two-level stream (even id).
  const even = await p.evaluate(
    () => [...document.querySelectorAll(".card")].map((c) => c.dataset.id).find((x) => Number(x) % 2 === 0),
  );
  await p.evaluate((x) => (location.hash = `#/play/${x}`), even);
  await p.waitForTimeout(4000);
  await p.mouse.move(700, 400);
  check(await p.isVisible(".osd-quality"), "quality button on a multi-level stream");
  check(await p.isVisible(".osd-audio"), "audio button on a multi-language stream");
  await p.keyboard.press("Escape");
  await p.waitForTimeout(600);
  await p.keyboard.press("Escape");

  await p.keyboard.press("g");
  await p.waitForTimeout(1500);
  check((await p.locator(".g-row").count()) > 10, "TV guide timeline renders");

  // Favourites round trip through a file.
  await p.goto(`${BASE}/#/browse/all`);
  await p.waitForSelector(".card");
  await p.hover(".card >> nth=0");
  await p.keyboard.press("f");
  await p.hover(".card >> nth=1");
  await p.keyboard.press("f");
  await p.keyboard.press("s");
  await p.waitForSelector(".modal");
  check((await p.textContent(".modal")).includes("Telly 1."), "Settings shows the version");
  const [download] = await Promise.all([p.waitForEvent("download"), p.click(".modal button >> text=Export")]);
  const file = await download.path();
  const data = JSON.parse(readFileSync(file, "utf8"));
  check(data.format === "telly-favorites" && data.favorites.length === 2, "export writes both favourites");
  await p.evaluate(() => {
    const k = "telly.v1";
    const d = JSON.parse(localStorage.getItem(k));
    d.favorites = [];
    localStorage.setItem(k, JSON.stringify(d));
  });
  await p.reload();
  await p.waitForSelector(".card");
  await p.keyboard.press("s");
  await p.waitForSelector(".modal");
  const [chooser] = await Promise.all([p.waitForEvent("filechooser"), p.click(".modal button >> text=Import")]);
  await chooser.setFiles(file);
  await p.waitForTimeout(500);
  check(
    (await p.evaluate(() => JSON.parse(localStorage.getItem("telly.v1")).favorites.length)) === 2,
    "import restores favourites",
  );
  await p.keyboard.press("Escape");

  // Installable app, and the service worker never caches API or video.
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.reload();
  await p.waitForSelector(".card");
  await p.waitForTimeout(1000);
  const cdp = await ctx.newCDPSession(p);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  check(installabilityErrors.length === 0, "installable as an app");
  const cached = await p.evaluate(async () => {
    const out = [];
    for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
  check(cached.includes("/app/js/main.js"), "service worker caches the app");
  check(!cached.some((u) => /^\/(channels|live|epg|render|catchup|login|classic|mock-)/.test(u)), "no API or video cached");

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  await ctx.close();
}

async function phone(browser) {
  console.log("Phone");
  const ctx = await browser.newContext({ ...devices["Pixel 7"] });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(`${BASE}/#/browse/all`);
  await p.waitForSelector(".card");
  check((await p.isVisible("#tabbar")) && !(await p.isVisible("#sidebar")), "tab bar instead of sidebar");
  await p.waitForTimeout(3000);
  check(
    await p.evaluate(() => {
      const v = document.querySelector(".player.inline video");
      return Boolean(v && v.currentTime > 0.5);
    }),
    "home opens with a channel playing at the top",
  );
  check(
    await p.evaluate(() => getComputedStyle(document.querySelector(".card")).display === "grid"),
    "channels shown as list rows",
  );
  const id = await p.evaluate(
    () => [...document.querySelectorAll(".card")].map((c) => c.dataset.id).find((x) => Number(x) % 2 === 1),
  );
  await p.tap(`.card[data-id="${id}"]`);
  await p.waitForTimeout(2500);
  const box = await p.locator(".player").boundingBox();
  check(box && Math.round(box.width) === 412, "tap plays in a player pinned across the top");
  check(await videoAdvances(p), "pinned video is playing");
  await p.tap(".tab >> text=Guide");
  await p.waitForTimeout(1200);
  check((await p.locator(".gl-row").count()) > 10, "guide list renders");
  await p.tap(".gl-row >> nth=2");
  await p.waitForTimeout(800);
  check(await p.isVisible(".sched-item"), "schedule sheet opens");
  await p.tap(".modal-head button");
  await p.tap(".tab >> text=Settings");
  await p.waitForTimeout(500);
  check(await p.isVisible(".modal .set-row"), "Settings opens from the tab bar");
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  await ctx.close();
}

async function bootErrors(browser) {
  console.log("Startup errors");
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.route("**/channels", (r) => r.fulfill({ status: 404, body: "Not Found" }));
  await p.goto(`${BASE}/`);
  await p.waitForSelector(".splash .btn");
  check((await p.textContent(".splash")).includes("isn't JioTV Go"), "wrong JIOTV_UPSTREAM is explained");
  await ctx.close();
}

(async () => {
  const server = spawn(process.execPath, [join(ROOT, "dev", "serve.mjs")], {
    env: { ...process.env, PORT: String(PORT), JIOTV_URL: "" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  let browser;
  try {
    await waitForServer();
    // Build both mock streams up front (ffmpeg), so no test waits on it.
    await fetch(`${BASE}/live/101`, { redirect: "manual" });
    await fetch(`${BASE}/live/100`, { redirect: "manual" });
    browser = await chromium.launch();
    await desktop(browser);
    await phone(browser);
    await bootErrors(browser);
  } catch (err) {
    console.error(err);
    failures++;
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
  process.exit(failures ? 1 : 0);
})();
