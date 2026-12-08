// App state: channels plus the bits persisted in localStorage (favourites,
// recently watched, settings). Views subscribe to "change" events.

const KEY = "telly.v1";

const DEFAULT_SETTINGS = {
  quality: "auto", // auto | high | medium | low
  hidePremium: true, // hide channels that need a separate subscription
  preview: true, // live preview of the focused channel in the hero
  playMode: "inline", // inline: play in the hero first | full: straight to full screen
  resumeLast: false, // play the last-watched channel when Telly opens
  resumePhone: true, // same on phones, where the player-first home makes it the default
  languages: [], // language ids to show; empty = all
};

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
    return {
      favorites: Array.isArray(raw.favorites) ? raw.favorites : [],
      recent: Array.isArray(raw.recent) ? raw.recent : [],
      settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
    };
  } catch {
    return { favorites: [], recent: [], settings: { ...DEFAULT_SETTINGS } };
  }
}

const saved = load();
const listeners = new Set();

export const store = {
  channels: [],
  byId: new Map(),
  byNumber: new Map(),
  favorites: saved.favorites,
  recent: saved.recent,
  settings: saved.settings,
  loggedIn: null, // true | false | null (unknown)
  playingId: null, // channel playing now (inline or full), for card highlights
  query: "", // search text (one search box for the whole app)

  setQuery(q) {
    if (q === this.query) return;
    this.query = q;
    this.emit("query");
  },

  on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  emit(what) {
    for (const fn of listeners) fn(what);
  },

  persist() {
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({ favorites: this.favorites, recent: this.recent, settings: this.settings }),
      );
    } catch {
      /* storage full or disabled: keep working in memory */
    }
  },

  setChannels(list) {
    this.channels = list;
    this.byId = new Map(list.map((c) => [c.id, c]));
    this.byNumber = new Map(list.map((c) => [c.number, c]));
    this.emit("channels");
  },

  isFavorite(id) {
    return this.favorites.includes(id);
  },

  toggleFavorite(id) {
    const i = this.favorites.indexOf(id);
    if (i === -1) this.favorites.unshift(id);
    else this.favorites.splice(i, 1);
    this.persist();
    this.emit("favorites");
    return i === -1;
  },

  addRecent(id) {
    this.recent = [id, ...this.recent.filter((x) => x !== id)].slice(0, 30);
    this.persist();
    this.emit("recent");
  },

  setSetting(key, value) {
    this.settings[key] = value;
    this.persist();
    this.emit("settings");
  },

  /** Channels the user can watch: everything minus hidden subscription channels. */
  available(list = this.channels) {
    return list.filter((c) => !(this.settings.hidePremium && c.premium));
  },

  /**
   * Available channels after the language filter. The filter belongs to the
   * channel grid, where it is always shown with a way to clear it; counts in
   * the sidebar and the TV guide use available() so nothing looks missing.
   */
  visible(list = this.channels) {
    const langs = this.settings.languages;
    return this.available(list).filter((c) => !langs.length || langs.includes(c.language));
  },
};
