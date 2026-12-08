# Changelog

## Unreleased

- **Phones: player-first home.** The player is always at the top and starts the last channel (muted) when Telly opens; channels are a list with current show, progress and what's next; a poster with ▶ when stopped. "Play on open" in Settings turns autoplay off.
- **Container:** nginx instead of Caddy. The image drops from about 50 MB to about 9 MB and uses a few MB of memory; it now runs as a non-root user. Same settings (`JIOTV_UPSTREAM`, `TELLY_PORT`, `TRUSTED_PROXIES`) and behaviour.
- **Channel switching** no longer waits for a DRM player that's slow to shut down.
- **Playback warnings** clear themselves once the picture moves, and can be dismissed.
- **Language filter** is shown on the grid with a way to clear it; sidebar and guide show all channels.

## 1.0.0

First release.

- **Browse:** channel grid with categories, languages, favourites, recently watched and HD; a hero with the current programme and a live preview; one search box.
- **Inline playback:** play in the hero panel while browsing; select the playing channel again for full screen.
- **TV guide:** day timeline on wide screens, "what's on now" list with a schedule sheet on phones; catch-up for past programmes.
- **Player:** on-screen display, channel zapping and number entry, quality and audio-track menus, picture-in-picture, lock-screen controls, automatic reconnect (at most 3 times in 2 minutes).
- **Phones:** tab bar, pinned player, swipe to change channel, landscape full screen.
- **Installable app (PWA):** icons, shortcuts, offline-capable shell, logo cache, update prompt.
- **Light on the server:** channel list and sign-in status cached on the device; EPG only for what's on screen.
- **Settings:** Jio sign-in, stream quality, subscription channels, inline/full-screen playback, resume last channel, favourites export/import.
- **Container:** Caddy-based image configured with `JIOTV_UPSTREAM`, published for amd64 and arm64 after a smoke test.
