# Telly

**A TV-style web front end for [JioTV Go](https://github.com/jiotv-go/jiotv_go).**

![Telly: browse view](docs/screenshot-browse.webp)

Telly replaces JioTV Go's web interface with one built for the big screen: a dark theme, a sidebar with categories, a "now playing" hero with live preview, colourful channel tiles, a full TV guide with catch-up, and navigation by remote, keyboard, mouse or touch.

It **replaces only the interface**. JioTV Go keeps doing login, token refresh, stream proxying, DRM, EPG and the M3U playlist. You run the official JioTV Go unchanged and put Telly in front of it. Every JioTV Go URL keeps working through Telly, so IPTV apps using `/playlist.m3u` and `/epg.xml.gz` are unaffected.

```
browser / IPTV app ──► your HTTPS proxy (tv.example.com)
                          └─► Telly container :8080
                                ├─ /, /app/*        → Telly UI
                                ├─ /classic         → JioTV Go's original UI
                                └─ everything else  → JioTV Go, passed through unchanged
                                                     (/playlist.m3u, /epg.xml.gz, /live/*, /render.*, …)
```

## Quick start (Docker)

You need a running JioTV Go. Then, on any machine that can reach it:

```bash
mkdir telly && cd telly
curl -O https://raw.githubusercontent.com/surajverma/telly/main/compose.yml
curl -o .env https://raw.githubusercontent.com/surajverma/telly/main/.env.example
```

Edit `.env` and set where JioTV Go runs:

```env
JIOTV_UPSTREAM=http://192.168.1.20:5001
```

Start it:

```bash
docker compose up -d
```

Telly is now on `http://<host>:8080`.

### Put your HTTPS proxy in front

Point the proxy that serves your JioTV Go hostname at Telly instead of at JioTV Go. With Caddy:

```caddy
tv.example.com {
	reverse_proxy 192.168.1.20:8080   # was: reverse_proxy 192.168.1.20:5001
}
```

Keep your existing `tls` settings. HTTPS matters for DRM channels, which browsers only play over HTTPS or on `localhost`.

### Configuration

All settings are environment variables in `.env`:

| Variable | Default | Meaning |
|---|---|---|
| `JIOTV_UPSTREAM` | (required) | Where JioTV Go runs, as reachable from the container: `http://host:port` |
| `TELLY_PORT` | `8080` | Host port Telly listens on |
| `TRUSTED_PROXIES` | `private_ranges` | Proxies whose `X-Forwarded-*` headers Telly keeps, as space-separated CIDRs |

**Why `TRUSTED_PROXIES` matters.** JioTV Go writes the stream URLs in `playlist.m3u` from the `Host` and `X-Forwarded-Proto` headers it receives. Telly must pass on what your proxy sends. Otherwise the playlist switches from `https://` to `http://` links, and IPTV apps may stop playing. The default trusts any private-network address, which covers a proxy on your LAN. Set it explicitly only if your proxy reaches Telly from a public address.

### Updating

```bash
docker compose pull
```

```bash
docker compose up -d
```

Images are published to `ghcr.io/surajverma/telly` for `amd64` and `arm64`, with these tags:
- `latest`: newest build from `main`
- `1.2.3` and `1.2`: releases
- `sha-<commit>`: an exact build, for pinning

## Without Docker

If you already run Caddy, you can serve the UI from it directly. Copy the `ui/` folder to the server, then use this site block (adjust paths and the upstream):

```caddy
tv.example.com {
	@ui path / /index.html /sw.js /app/*
	handle @ui {
		root * /srv/telly          # the ui/ folder
		header Cache-Control "no-cache"
		file_server
	}
	handle /classic {
		rewrite * /
		reverse_proxy 192.168.1.20:5001
	}
	handle {
		reverse_proxy 192.168.1.20:5001 {
			flush_interval -1
		}
	}
}
```

For nginx or Nginx Proxy Manager the same four rules apply:
1. Serve `index.html` at `/`, `sw.js` at `/sw.js` and `ui/app/` at `/app/`.
2. Proxy `/classic` to JioTV Go's `/`.
3. Proxy everything else to JioTV Go, keeping the `Host` header.
4. Turn proxy buffering off.

The UI and JioTV Go **must share an origin**. JioTV Go sends no CORS headers on `/render.ts` (video segments), so a UI hosted elsewhere cannot play streams.

## Features

![Telly: TV guide](docs/screenshot-guide.webp)

- **Browse.**
  - All channels, Recently Watched, Favorites, HD, and every category, with counts.
  - Channels are numbered A–Z; type digits to jump to one.
- **Hero.**
  - The focused channel's current programme, progress, time left, what's on next and a description.
  - A muted live preview after a short pause on a tile.
- **Language filter.** Multi-select, remembered between visits.
- **TV guide.**
  - From 7 days back to tomorrow, filterable by category.
  - Enter on a live programme plays the channel.
  - Enter on a past programme plays catch-up when the channel has it.
- **Inline playback.**
  - Enter on a channel plays it in the enlarged top-right panel, with sound, while you keep browsing.
  - Enter on another channel switches; Enter on the playing one (or the ⛶ button) goes full screen.
  - Back from full screen returns to the grid with the channel still playing; Back again stops it.
  - The TV guide has the same panel. Settings → "Play channels" switches to straight-to-full-screen.
- **Player.**
  - Full-screen on-screen display.
  - Up/Down or Channel +/- zaps through the list you came from.
  - Favourite, mute and full-screen buttons.
  - In catch-up, Left/Right seek 30 s.
  - Quality menu (Auto or a fixed resolution) and audio-track menu, shown only when the stream offers more than one.
  - A frozen stream reconnects by itself, at most 3 times in 2 minutes; then Telly stops and says so instead of retrying forever.
  - If playback fails, the message says why (for example "needs a separate JioTV subscription" or "sign-in may have expired"), with Retry or JioTV Go's own player.
- **Playback.**
  - hls.js for regular channels.
  - Shaka with Widevine for DRM channels, falling back to HLS.
  - Native HLS on Safari.
- **Settings.**
  - Jio sign-in with OTP, and sign-out.
  - Stream quality (Auto/High/Medium/Low).
  - Hide subscription-only channels.
  - Live preview on/off, and inline or full-screen playback.
  - Resume the last channel when Telly opens (off by default).
  - Export and import favourites as a file, to move them between devices.
  - Reload channels, and a link to the classic UI.
- **Phones and tablets.**
  - Player-first home, like the JioTV app: the player sits at the top and starts your last channel when Telly opens (muted until you tap; Settings → "Play on open" turns this off). Below it, the channel list shows each channel's current show, progress and what's next.
  - Bottom tab bar (Home, Guide, Search, Favorites, Settings) and category/language chips.
  - Tap a channel to switch the player; tap the player (or turn the phone sideways) for full screen; swipe up or down to change channel.
  - A "What's on now" guide; tap a channel for its schedule, with catch-up.
- **Installable app (PWA).**
  - "Install" in Settings (Chrome, Edge, Android), or Share → Add to Home Screen on iPhone. It opens in its own window with its own icon.
  - Lock-screen and media-key controls, picture-in-picture.
  - The service worker caches only Telly's own files and channel logos (capped), never streams, EPG or API calls, so it adds no load to JioTV Go. Telly's code is always fetched fresh from the container (the cached copy is only used if it's slow or offline), so an updated image takes effect on the next load. Settings shows the exact build.
  - iPhone/iPad can't play DRM channels (iOS has no Widevine); other channels work.
- **Input.**
  - Spatial navigation for TV remotes and arrow keys.
  - Colour keys: red Settings, green Favorites, yellow toggle favourite, blue Reload.
  - A phone layout below 900 px wide.

**Light on the server.** Telly is built for JioTV Go running on modest hardware:
- The channel list and sign-in status are kept on each device (refreshed every 6 and 12 hours, or with Reload / when Settings opens), so opening Telly doesn't make JioTV Go rebuild them.
- EPG is fetched only for channels on screen, a few at a time, and kept for 30 minutes.
- Logos are cached by the service worker. There is no search across programme titles, since that would mean fetching every channel's guide.
- The live preview (desktop/TV) starts only after you rest on a tile, and can be turned off.

**Keys:** arrows move · Enter selects · Esc/Back returns · `S` settings · `V` favourites · `F` favourite · `R` reload · `/` search · `G` guide · digits jump to a channel.

## Development

There is no build step; all you need is Node 18+.

**Against a real JioTV Go:**

```bash
JIOTV_URL=https://tv.example.com node dev/serve.mjs
```

On Windows PowerShell, set the variable first:

```powershell
$env:JIOTV_URL = "https://tv.example.com"
```

```powershell
node dev/serve.mjs
```

Then open http://localhost:8080. If the JioTV Go certificate is self-signed, also set `JIOTV_INSECURE=1`.

**With mock data (no Jio account needed):**

```bash
node dev/serve.mjs
```

The test video needs ffmpeg. The mock OTP is `123456`.

`dev/serve.mjs` routes like the container: it serves `ui/` and proxies (or mocks) everything else.

Run the smoke test (starts the mock server and drives Telly in headless Chromium; needs ffmpeg):

```bash
npm ci
```

```bash
npx playwright install chromium
```

```bash
npm test
```

CI runs the same test on every push and pull request, and only publishes an image when it passes.

### Releasing

1. Bump the version in `ui/app/js/version.js` and `package.json`, and add a `CHANGELOG.md` entry.
2. Commit, then tag and push the tag (`git tag v1.1.0`, then `git push origin v1.1.0`).
3. CI checks that the tag matches the version, then publishes `ghcr.io/surajverma/telly:1.1.0` and `:1.1`.

To build the image locally:

```bash
docker build -t telly .
```

```bash
docker run --rm -p 8080:8080 -e JIOTV_UPSTREAM=http://192.168.1.20:5001 telly
```

### How Telly talks to JioTV Go

Routes and fields used (checked against JioTV Go v3.22.0):

| Need | Route |
|---|---|
| Channel list | `GET /channels`: `channel_id`, `channel_name`, `logoUrl`, `channelCategoryId`, `channelLanguageId`, `isHD`, `isCatchupAvailable`, `requiresSubscription`, `key_url` (DRM channels only) |
| Live HLS | `GET /live/:id`, `/live/:quality/:id` → `/render.m3u8` |
| Live DRM | `GET /live/mpd/:id`, Widevine licence `POST /live/key/:id`, clock `/dashtime` |
| EPG | `GET /epg/:id/:dayOffset` (`startEpoch`/`endEpoch` in ms, `srno`) |
| Catch-up | `GET /catchup/stream/:id?start=&end=&srno=` → `/render.m3u8` |
| Logos | `GET /jtvimage/:file` |
| Sign-in | `POST /login/sendOTP`, `POST /login/verifyOTP`, `GET /logout` |
| Sign-in status | No JSON route exists. Telly reads a marker in the classic page via `/classic`. |

Stream URLs are built as relative paths, not taken from `channel_url`. That avoids mixed-content blocking when the scheme JioTV Go sees differs from the browser's.

If a JioTV Go release changes one of these routes, `ui/app/js/api.js` is the only file to update.

### Layout

```
ui/index.html            page shell
ui/sw.js                 service worker (app files + logos only)
ui/app/js/main.js        routing, global keys, startup
ui/app/js/layout.js      phone/wide layout and device detection
ui/app/js/pwa.js         install prompt, update prompt
ui/app/js/api.js         JioTV Go client (the only file that knows its routes)
ui/app/js/store.js       channels, favourites, recent, settings (localStorage)
ui/app/js/nav.js         spatial navigation for remotes
ui/app/js/engine.js      hls.js / Shaka playback
ui/app/js/player.js      inline + full-screen player, OSD, touch gestures
ui/app/js/sidebar.js     sidebar, phone tab bar, the search box
ui/app/js/views/         browse grid, TV guide (timeline; list on phones)
ui/app/js/modals.js      settings, OTP sign-in
ui/app/css/app.css       styles
ui/app/vendor/           hls.js 1.7.4, Shaka Player 5.3.7 (Apache-2.0)
ui/app/js/version.js     app version (shown in Settings)
Dockerfile, docker/      the container (nginx config template, proxy settings)
docker-entrypoint.sh     builds the nginx config from the environment
dev/serve.mjs            dev server: proxy to a real instance, or mock API
tests/smoke.cjs          end-to-end smoke test (CI gate for the image)
tests/container.sh       builds the image and checks it against the mock (CI)
```

## License

Telly is released under the [MIT License](LICENSE). The bundled player libraries in `ui/app/vendor/` (hls.js, Shaka Player) are Apache-2.0; their licences are alongside them.

## Credits

Streams, EPG and sign-in come from [JioTV Go](https://github.com/jiotv-go/jiotv_go) (CC BY 4.0). Telly is an independent interface on top of it, not affiliated with Jio or the JioTV Go project.
