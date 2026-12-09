// NAME: Download Song
// AUTHOR: achrafguemati
// VERSION: 2.8.1
// DESCRIPTION: Download Spotify tracks, playlists, and albums as tagged MP3s into
// Local Files. One-click helper setup, clean context menu, playlist subfolders,
// interactive popups with Open Song / Open Folder actions, and Download Settings.

(function DownloadSong() {
  "use strict";

  const GUARD = "__downloadSongV3";
  if (window[GUARD]) return;

  const SpicetifyApi = window.Spicetify;
  if (!SpicetifyApi || !SpicetifyApi.ContextMenu || !SpicetifyApi.Player ||
      !(SpicetifyApi.Platform && SpicetifyApi.Platform.GraphQLLoader)) {
    setTimeout(DownloadSong, 200);
    return;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Config & Constants
  // ───────────────────────────────────────────────────────────────────────────
  const VERSION = "2.8.3";
  const SERVER_PORTS = [7879, 7880, 7881, 7882, 7883];
  const SERVER_HOSTS = ["127.0.0.1", "localhost"];
  const POLL_MS = 650;
  const JOB_TIMEOUT_MS = 8 * 60 * 1000;
  const MAX_SELECTION = 50;

  const REPO_RAW = "https://raw.githubusercontent.com/achrafguemati/download-song/main";
  const SETUP_COMMAND = "irm " + REPO_RAW + "/install.ps1 | iex";
  const SETUP_POLL_MS = 1500;

  const SETTINGS_KEY = "download-song:settings:v1";
  const LEGACY_QUALITY_KEY = "download-song:quality";
  const QUALITY_LABELS = {
    v0: "Best (V0 ~245 kbps)",
    "320": "320 kbps MP3",
    "256": "256 kbps MP3",
    "192": "192 kbps MP3",
    "128": "128 kbps MP3",
  };
  const FORMAT_LABELS = {
    "artist-title": "Artist - Title.mp3",
    "title-artist": "Title - Artist.mp3",
    title: "Title.mp3",
    "index-artist-title": "01 - Artist - Title.mp3",
  };
  const DEFAULT_SETTINGS = {
    saveDir: "",
    quality: "v0",
    filenameFormat: "artist-title",
    playlistSubfolders: true,
    embedCover: true,
    embedTags: true,
    registerLocalFiles: true,
    skipExisting: true,
    concurrency: 2,
  };

  const TRACK_URI_RE = /^spotify:track:([A-Za-z0-9]{22})$/;
  const PLAYLIST_URI_RE = /^spotify:(?:user:[^:]+:)?playlist:([A-Za-z0-9]{22})$/;
  const ALBUM_URI_RE = /^spotify:album:([A-Za-z0-9]{22})$/;
  const TRACK_DEFS = ["getTrack", "queryTrack", "fetchTrack", "track"];

  // Search backends (search only — streaming happens on the local server).
  const PIPED_INSTANCES = [
    "https://api.piped.private.coffee",
    "https://pipedapi.ducks.party",
  ];
  // Only public instance that currently serves the API with CORS.
  const INVIDIOUS_INSTANCES = [
    "https://yt.chocolatemoo53.com",
  ];
  // A provider that just failed is skipped for a while instead of costing every
  // search another timeout. Its results were empty anyway, so skipping it does
  // not change which video wins.
  const PROVIDER_REST_MS = 5 * 60 * 1000;
  const PROVIDER_REST_SHORT_MS = 60 * 1000;
  const providerRest = new Map();

  const POSITIVE_MARKERS = [
    "official audio", "audio officiel", "official music video", "official video",
    "clip officiel", "video officiel", "officiel", "official lyric", "lyrics",
    "paroles", "videoclip", "video clip", "music video", "vevo", "topic",
  ];
  const PENALTY_MARKERS = [
    "cover", "karaoke", "instrumental", "nightcore", "slowed", "reverb",
    "sped up", "8d audio", "8d", "reaction", "review", "tutorial", "piano", "guitar",
    "violin", "drum", "remix", "bootleg", "mashup", "medley", "best of",
    "album complet", "full album", "concert", "festival",
    "extrait", "teaser", "trailer", "snippet", "ringtone", "shorts", "#shorts",
  ];

  // Uploads that are not the song itself: scenes, sketches, nostalgia
  // montages, TV-schedule clips, interviews, etc.
  const CLIP_MARKERS = [
    "ذكريات", "سكيتش", "كشف", "تحولات", "مشهد", "مشاهد", "مقطع", "مقاطع",
    "لقطات", "حلقه", "حلقة", "حلقات", "الحلقه", "الحلقة", "برنامج", "لقاء",
    "كواليس", "اعلان", "إعلان", "تيزر", "فاصل", "مواعيد", "تشاهدون", "تحدي",
    "مقتطف", "ميدلي", "medley", "dance mix", "ريمكس", "remix", "challenge",
    "compilation", "بدون موسيقي", "بدون موسيقى", "كاريوكي", "karaoke",
    "مسرعه", "مسرعة", "بطيئه", "بطيئة",
    // Scene/moment cuts, recaps and re-encoded audio are not the song.
    "لحظة", "ملخص", "slowed", "reverb", "8d", "nightcore", "cover", "راب",
  ];

  // Words that signal a real song/theme upload.
  const SONG_MARKERS = [
    "اغنيه", "اغنية", "أغنية", "شاره", "شارة", "مقدمه", "مقدمة", "opening",
    "intro", "official audio", "official video", "official lyric", "lyrics",
    "كلمات", "vevo", "topic", "song",
  ];

  // Different instalments of the same franchise are different songs.
  const SEQUEL_MARKERS = [
    "زد", "كاي", "z", "kai", "سوبر", "super", "gt", "شيبودن", "shippuden",
    "الموسم", "موسم", "season", "بروثيرود", "brotherhood", "جديد", "جديده", "new",
  ];

  // Words that decorate a song title but do not change which song it is.
  const DECORATION_WORDS = new Set([
    "شاره", "بدايه", "نهايه", "اغنيه", "مع", "الكلمات", "كلمات", "بدون",
    "موسيقي", "official", "audio", "video", "lyrics", "lyric", "clip",
    "opening", "intro", "ending", "ost", "hd", "hq", "4k", "remaster",
    "remastered", "version", "clean", "explicit", "سبيس", "تون", "سبيستون",
    "spacetoon", "كرتون", "انمي", "anime", "tv", "full", "song", "track",
    "topic", "vevo", "music", "قناه", "channel", "حفله", "live", "لايف",
    "concert", "من", "في", "علي", "الي", "و", "the", "a", "of", "and",
    "feat", "ft", "with", "اصلي", "اصليه", "رسمي", "رسميه", "كامل", "كامله",
    "قديم", "قديمه", "جديد", "جديده", "new",
  ].map((w) => normalizeText(w)));

  function stemWord(word) {
    let s = String(word || "");
    if (s.length > 3 && s.startsWith("ال")) s = s.slice(2);
    if (s.length > 4 && s.endsWith("ات")) s = s.slice(0, -2);
    if (s.length > 3 && s.endsWith("ه")) s = s.slice(0, -1);
    return s;
  }

  // Title matching only folds the plural/singular difference. The definite
  // article stays significant here, otherwise "محقق كونان" would start
  // matching "المحقق كونان" and could promote a lyrics montage.
  function pluralStem(word) {
    let s = String(word || "");
    if (s.length > 4 && s.endsWith("ات")) s = s.slice(0, -2);
    if (s.length > 3 && s.endsWith("ه")) s = s.slice(0, -1);
    return s;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // State
  // ───────────────────────────────────────────────────────────────────────────
  const metadataCache = new Map();
  const ytMatchCache = new Map();
  const downloadedFiles = new Map(); // spotify track id -> local mp3 path
  const busyUris = new Set();        // uris currently downloading
  const queue = [];                  // pending single/batch track jobs
  const activeBatches = new Map();   // batchId -> { cancelled, total, done, skipped, failed, ... }

  let settings = loadLocalSettings();
  let running = 0;
  let serverBase = null;
  let serverPort = null;
  let serverUp = false;
  let serverTools = {};
  let setupDone = false;
  let setupNotified = false;
  let warnedServerDown = false;

  // ───────────────────────────────────────────────────────────────────────────
  // Settings Persistence
  // ───────────────────────────────────────────────────────────────────────────
  function sanitizeSettings(raw) {
    const out = { ...DEFAULT_SETTINGS };
    if (!raw || typeof raw !== "object") return out;
    if (typeof raw.saveDir === "string") out.saveDir = raw.saveDir.trim();
    if (QUALITY_LABELS[raw.quality]) out.quality = raw.quality;
    if (FORMAT_LABELS[raw.filenameFormat]) out.filenameFormat = raw.filenameFormat;
    for (const k of ["playlistSubfolders", "embedCover", "embedTags", "registerLocalFiles", "skipExisting"]) {
      if (typeof raw[k] === "boolean") out[k] = raw[k];
    }
    const c = Number(raw.concurrency);
    if (c >= 1 && c <= 3) out.concurrency = Math.round(c);
    return out;
  }

  function loadLocalSettings() {
    try {
      const raw = Spicetify.LocalStorage && Spicetify.LocalStorage.get(SETTINGS_KEY);
      if (raw) return sanitizeSettings(JSON.parse(raw));
      const oldQ = Spicetify.LocalStorage && Spicetify.LocalStorage.get(LEGACY_QUALITY_KEY);
      if (QUALITY_LABELS[oldQ]) return { ...DEFAULT_SETTINGS, quality: oldQ };
    } catch {}
    return { ...DEFAULT_SETTINGS };
  }

  function saveLocalSettings(next) {
    settings = sanitizeSettings(next);
    try {
      if (Spicetify.LocalStorage) {
        Spicetify.LocalStorage.set(SETTINGS_KEY, JSON.stringify(settings));
      }
    } catch {}
    return settings;
  }

  async function syncSettingsWithServer() {
    if (!serverUp) return;
    try {
      const res = await apiGet("/config", 4000);
      if (res && res.config) {
        const merged = { ...res.config, ...settings };
        // Keep server's saveDir as authoritative path display
        merged.saveDir = res.config.saveDir || settings.saveDir || "";
        saveLocalSettings(merged);
      }
    } catch {}
  }

  async function pushSettingsToServer(next) {
    const saved = saveLocalSettings(next);
    if (!serverUp) return { ok: false, offline: true, config: saved };
    try {
      const res = await apiPost("/config", saved, 6000);
      if (res && res.config) {
        saveLocalSettings(res.config);
        serverTools.saveDir = res.config.saveDir || settings.saveDir || serverTools.saveDir;
      }
      await loadHistory();
      return { ok: true, config: settings };
    } catch (e) {
      return { ok: false, error: friendlyError(e), config: saved };
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Utilities
  // ───────────────────────────────────────────────────────────────────────────
  function notify(msg, isError = false) {
    try { Spicetify.showNotification(msg, isError); }
    catch { console[isError ? "error" : "log"]("[download-song]", msg); }
  }
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  function trackId(uri) {
    const m = TRACK_URI_RE.exec(uri || "");
    return m ? m[1] : null;
  }
  function isTrackUri(uri) { return typeof uri === "string" && TRACK_URI_RE.test(uri); }
  function isPlaylistUri(uri) { return typeof uri === "string" && PLAYLIST_URI_RE.test(uri); }
  function isAlbumUri(uri) { return typeof uri === "string" && ALBUM_URI_RE.test(uri); }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function normalizeText(str) {
    return String(str || "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      // Fold Arabic so hamza/alef/ya/ta-marbuta variants compare equal.
      .replace(/[\u064B-\u065F\u0670]/g, "")
      .replace(/\u0640/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ي")
      .replace(/ء/g, "")
      .replace(/[\[\(][^\]\)]*(?:feat|ft|with|official|audio|video|remaster|version|clean|explicit)[^\]\)]*[\]\)]/gi, " ")
      .replace(/[^a-z0-9\u0600-\u06ff\u0400-\u04ff]+/gi, " ")
      .replace(/\s+/g, " ")
      // Transliterations of foreign titles vary ("وان بيس" / "ون بيس"). Fold
      // the standalone token only, so normal words are untouched.
      .replace(/(^|\s)وان(?=\s|$)/g, "$1ون")
      .trim();
  }
  function cleanTitleForQuery(title) {
    return String(title || "")
      // Drop a leading "(Live)" marker so search uses the bare song name.
      .replace(/^\s*[\[\(]\s*(?:live|لايف|حفلة|حفله|حفل|concert)(?:\s+(?:version|edit|recording|session))?\s*[\]\)]\s*/i, "")
      .replace(/\s*[\[\(](?:feat\.?|ft\.?|with)\s+[^\]\)]+[\]\)]/gi, "")
      .replace(/\s+-\s+(?:remaster(?:ed)?|single version|album version|explicit|clean).*$/i, "")
      .replace(/\s+/g, " ").trim();
  }

  // YouTube often uploads a theme under its singular name while Spotify uses
  // the plural: "حكايات فرحان" on Spotify, "حكاية فرحان" on YouTube.
  function singularizeArabicTitle(title) {
    return String(title || "").replace(/([\u0600-\u06FF]{3,})ات(?=\s|$)/g, "$1ة");
  }

  // The candidate title names the same work even when one side uses a plural
  // or another Arabic inflection. Extra words are handled separately by the
  // theme cleanliness check.
  function titleMatchesTarget(title, target) {
    const t = normalizeText(title);
    const g = normalizeText(target);
    if (!g) return false;
    if (t === g || t.startsWith(g + " ") || t.endsWith(" " + g)) return true;
    const targetWords = g.split(" ").filter(w => w.length >= 2);
    if (!targetWords.length) return false;
    const stems = new Set(t.split(" ").filter(Boolean).map(pluralStem));
    return targetWords.every(w => stems.has(pluralStem(w)));
  }
  function extractYouTubeId(urlOrId) {
    if (!urlOrId) return null;
    if (/^[A-Za-z0-9_-]{11}$/.test(urlOrId)) return urlOrId;
    const m = String(urlOrId).match(/(?:v=|\/embed\/|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  }
  function resolveCoverUrl(url) {
    if (!url || typeof url !== "string") return "";
    const trimmed = url.trim();
    const sp = /^spotify:image:([A-Za-z0-9]+)$/.exec(trimmed);
    if (sp) return "https://i.scdn.co/image/" + sp[1];
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return "";
  }
  function pickLargestImage(arr) {
    if (!Array.isArray(arr) || !arr.length) return "";
    const sorted = [...arr].sort((a, b) => (Number(b && b.width) || 0) - (Number(a && a.width) || 0));
    for (const item of sorted) {
      const u = resolveCoverUrl(item && item.url);
      if (u) return u;
    }
    return "";
  }
  function debounce(fn, ms) {
    let t = null;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch { return false; }
  }

  async function downloadRemote(url, filename) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      let bytes = await res.arrayBuffer();
      // GitHub serves text blobs with LF; Windows batch files are safest with CRLF.
      if (/\.(bat|cmd)$/i.test(filename)) {
        const text = new TextDecoder("utf-8").decode(bytes).replace(/\r?\n/g, "\r\n");
        bytes = new TextEncoder().encode(text);
      }
      const blob = new Blob([bytes], { type: "application/octet-stream" });
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(href); a.remove(); }, 2500);
      return true;
    } catch (e) {
      console.error("[download-song] download failed", e);
      return false;
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Styles
  // ───────────────────────────────────────────────────────────────────────────
  function injectStyles() {
    if (document.getElementById("ds3-styles")) return;
    const s = document.createElement("style");
    s.id = "ds3-styles";
    s.textContent = `
      main [role="row"][data-ds-uri] .main-trackList-rowSectionEnd {
        position: relative !important; overflow: visible !important;
      }
      main [role="row"] .ds3-row-btn {
        position: absolute; right: calc(100% + 6px); top: 50%; transform: translateY(-50%);
        display: inline-flex; align-items: center; justify-content: center;
        width: 26px; height: 26px; border: none; border-radius: 50%;
        background: transparent; color: var(--spice-subtext, #b3b3b3);
        cursor: pointer; opacity: 0 !important; pointer-events: none; padding: 0; z-index: 2;
        transition: opacity .12s ease, color .12s ease, background .12s ease, transform .08s ease;
      }
      main [role="row"][data-pu-unplayable="true"] .ds3-row-btn,
      main [role="row"]:has(.pu-row-sign) .ds3-row-btn {
        right: calc(100% + 34px);
      }
      main [role="row"]:hover .ds3-row-btn,
      main [role="row"] .ds3-row-btn.is-busy {
        opacity: 1 !important; pointer-events: auto;
      }
      .ds3-row-btn:hover { color: var(--spice-button, #1ed760); background: rgba(30,215,96,.12); transform: translateY(-50%) scale(1.1); }
      .ds3-row-btn:active { transform: translateY(-50%) scale(.94); }
      .ds3-row-btn.is-busy { color: var(--spice-button, #1ed760); pointer-events: none; }
      .ds3-row-btn.is-busy svg { animation: ds3-spin 1s linear infinite; }
      .ds3-row-btn.is-done { color: #1ed760; }
      .ds3-row-btn.is-done:hover { color: #1ed760; background: rgba(30,215,96,.16); }
      @keyframes ds3-spin { from { transform: rotate(0); } to { transform: rotate(360deg); } }

      #ds3-player-btn {
        position: relative; background: none; border: none; cursor: pointer;
        color: var(--spice-subtext, #b3b3b3); width: 32px; height: 32px; padding: 0;
        display: inline-flex; align-items: center; justify-content: center;
        border-radius: 50%; flex-shrink: 0;
        transition: color .15s, transform .1s, background .15s;
      }
      #ds3-player-btn:hover { color: var(--spice-text, #fff); background: rgba(255,255,255,.07); transform: scale(1.06); }
      #ds3-player-btn.server-up:hover { color: var(--spice-button, #1ed760); }
      #ds3-player-btn:active { transform: scale(.94); }
      #ds3-player-btn.is-busy svg { animation: ds3-spin 1s linear infinite; }
      #ds3-player-btn::after {
        content: ""; position: absolute; bottom: 4px; right: 4px;
        width: 5px; height: 5px; border-radius: 50%;
        background: #b3261e; box-shadow: 0 0 0 1.5px var(--spice-player, #121212);
        transition: background .2s;
      }
      #ds3-player-btn.server-up::after { background: #1ed760; }

      .ds3-collection-btn {
        display: flex; align-items: center; justify-content: center;
        align-self: center; margin: 0; position: relative;
        width: 32px; height: 56px; padding: 0; border: 0; border-radius: 50%;
        flex-shrink: 0; background: transparent;
        color: var(--spice-subtext, #b3b3b3); cursor: pointer;
        transition: color .15s, transform .1s;
      }
      .ds3-collection-btn::before {
        content: ""; position: absolute; left: 50%; top: 50%;
        width: 48px; height: 48px; border-radius: 50%;
        transform: translate(-50%, -50%);
        background: transparent; transition: background .15s;
        pointer-events: none;
      }
      .ds3-collection-btn svg {
        width: 32px; height: 32px; flex-shrink: 0;
        position: relative; z-index: 1;
      }
      .ds3-collection-btn:hover { color: #fff; transform: scale(1.04); }
      .ds3-collection-btn:hover::before { background: rgba(255,255,255,.1); }
      .ds3-collection-btn:active { transform: scale(.96); }

      /* Popups / Toasts */
      #ds3-toasts {
        position: fixed; right: 20px; bottom: 96px; z-index: 99999;
        display: flex; flex-direction: column; gap: 10px; pointer-events: none;
        max-width: 380px;
      }
      .ds3-toast {
        pointer-events: auto; background: #1b1b1b; color: #fff;
        border-radius: 12px; padding: 12px 14px; width: 360px;
        box-shadow: 0 12px 34px rgba(0,0,0,.62);
        border: 1px solid rgba(255,255,255,.1);
        backdrop-filter: blur(12px);
        animation: ds3-in .22s ease; font-family: var(--font-family, sans-serif);
        transition: opacity .22s ease, transform .22s ease;
      }
      @keyframes ds3-in { from { opacity: 0; transform: translateY(10px) scale(.98); } to { opacity: 1; transform: none; } }
      .ds3-toast-head { display: flex; align-items: center; gap: 11px; }
      .ds3-toast-art {
        width: 40px; height: 40px; border-radius: 7px; flex-shrink: 0;
        background: rgba(255,255,255,.07); overflow: hidden;
        display: flex; align-items: center; justify-content: center;
        position: relative; color: #1ed760;
      }
      .ds3-toast-art img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .ds3-toast-badge {
        position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
        background: rgba(0,0,0,.45); opacity: 0; transition: opacity .15s;
      }
      .ds3-toast.is-busy .ds3-toast-art.has-art .ds3-toast-badge,
      .ds3-toast.is-done .ds3-toast-art.has-art .ds3-toast-badge,
      .ds3-toast.is-error .ds3-toast-art.has-art .ds3-toast-badge { opacity: 1; }
      .ds3-toast-ic { width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; color: #1ed760; }
      .ds3-toast-ic.is-busy svg { animation: ds3-spin 1s linear infinite; }
      .ds3-toast-ic.is-error { color: #f15e6c; }
      .ds3-toast-txt { min-width: 0; flex: 1; }
      .ds3-toast-title { font-size: 13.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.25; }
      .ds3-toast-sub { font-size: 11.5px; color: #b3b3b3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 3px; }
      .ds3-toast-close {
        background: transparent; border: none; color: #8c8c8c; cursor: pointer;
        width: 24px; height: 24px; border-radius: 50%; display: inline-flex;
        align-items: center; justify-content: center; flex-shrink: 0; padding: 0;
        transition: background .15s, color .15s;
      }
      .ds3-toast-close:hover { background: rgba(255,255,255,.1); color: #fff; }
      .ds3-toast-bar { height: 3px; border-radius: 2px; background: rgba(255,255,255,.12); margin-top: 10px; overflow: hidden; }
      .ds3-toast-fill { height: 100%; width: 0%; background: #1ed760; border-radius: 2px; transition: width .3s ease; }
      .ds3-toast.is-error .ds3-toast-fill { background: #f15e6c; }
      .ds3-toast-actions {
        display: flex; align-items: center; gap: 7px; margin-top: 10px; flex-wrap: wrap;
      }
      .ds3-pill-btn {
        display: inline-flex; align-items: center; gap: 5px;
        height: 26px; padding: 0 11px; border-radius: 999px;
        font-size: 11.5px; font-weight: 700; cursor: pointer;
        border: 1px solid rgba(255,255,255,.15);
        background: rgba(255,255,255,.08); color: #fff;
        transition: background .15s, border-color .15s, transform .08s, color .15s;
      }
      .ds3-pill-btn:hover { background: rgba(255,255,255,.16); border-color: rgba(255,255,255,.32); }
      .ds3-pill-btn:active { transform: scale(.96); }
      .ds3-pill-btn.primary {
        background: #1ed760; border-color: #1ed760; color: #000;
      }
      .ds3-pill-btn.primary:hover { background: #3be477; border-color: #3be477; }
      .ds3-pill-btn.danger { color: #ff7b89; border-color: rgba(241,94,108,.35); }
      .ds3-pill-btn.danger:hover { background: rgba(241,94,108,.16); }

      /* Download Settings Modal */
      .ds3-modal { display: flex; flex-direction: column; gap: 16px; color: var(--spice-text, #fff); font-family: var(--font-family, sans-serif); }
      .ds3-status-card {
        display: flex; align-items: center; justify-content: space-between; gap: 12px;
        padding: 12px 14px; border-radius: 10px;
        background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.09);
      }
      .ds3-status-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
      .ds3-dot { width: 9px; height: 9px; border-radius: 50%; background: #f15e6c; flex-shrink: 0; }
      .ds3-dot.up { background: #1ed760; box-shadow: 0 0 8px rgba(30,215,96,.6); }
      .ds3-status-title { font-size: 13px; font-weight: 700; }
      .ds3-status-sub { font-size: 11.5px; color: var(--spice-subtext, #b3b3b3); margin-top: 2px; }
      .ds3-chips { display: flex; gap: 6px; flex-wrap: wrap; }
      .ds3-chip {
        font-size: 11px; font-weight: 600; padding: 3px 8px; border-radius: 999px;
        background: rgba(255,255,255,.08); color: #ddd;
      }
      .ds3-chip.ok { background: rgba(30,215,96,.16); color: #1ed760; }
      .ds3-chip.warn { background: rgba(241,94,108,.16); color: #ff8592; }

      .ds3-section { display: flex; flex-direction: column; gap: 10px; }
      .ds3-sec-label { font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--spice-subtext, #a7a7a7); }
      .ds3-field { display: flex; flex-direction: column; gap: 6px; }
      .ds3-field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
      .ds3-label { font-size: 13px; font-weight: 600; color: var(--spice-text, #fff); }
      .ds3-hint { font-size: 11.5px; color: var(--spice-subtext, #a7a7a7); }
      .ds3-path-row { display: flex; gap: 8px; align-items: center; }
      .ds3-input, .ds3-select {
        width: 100%; height: 36px; border-radius: 8px; padding: 0 10px;
        background: rgba(255,255,255,.07); color: #fff; font-size: 13px;
        border: 1px solid rgba(255,255,255,.12); outline: none;
        box-sizing: border-box;
      }
      .ds3-input:focus, .ds3-select:focus { border-color: #1ed760; }
      .ds3-select option { background: #1f1f1f; color: #fff; }
      .ds3-btn {
        height: 36px; padding: 0 14px; border-radius: 999px; font-size: 12.5px; font-weight: 700;
        cursor: pointer; border: 1px solid rgba(255,255,255,.18);
        background: rgba(255,255,255,.08); color: #fff; white-space: nowrap;
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        transition: background .15s, border-color .15s, transform .08s;
      }
      .ds3-btn:hover { background: rgba(255,255,255,.15); border-color: rgba(255,255,255,.32); }
      .ds3-btn:active { transform: scale(.97); }
      .ds3-btn.primary { background: #1ed760; border-color: #1ed760; color: #000; }
      .ds3-btn.primary:hover { background: #3be477; border-color: #3be477; }

      .ds3-toggles {
        display: flex; flex-direction: column; gap: 8px;
        padding: 10px 12px; border-radius: 10px;
        background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.07);
      }
      .ds3-toggle-row {
        display: flex; align-items: center; justify-content: space-between; gap: 12px;
        padding: 4px 0; cursor: pointer;
      }
      .ds3-switch {
        position: relative; width: 38px; height: 22px; flex-shrink: 0;
        background: rgba(255,255,255,.22); border-radius: 999px;
        transition: background .18s; border: none; padding: 0; cursor: pointer;
      }
      .ds3-switch[aria-checked="true"] { background: #1ed760; }
      .ds3-switch::after {
        content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px;
        border-radius: 50%; background: #fff; transition: transform .18s;
      }
      .ds3-switch[aria-checked="true"]::after { transform: translateX(16px); }

      .ds3-seg { display: flex; gap: 6px; }
      .ds3-seg button {
        flex: 1; height: 34px; border-radius: 8px; border: 1px solid rgba(255,255,255,.14);
        background: rgba(255,255,255,.05); color: #ccc; font-size: 12.5px; font-weight: 700; cursor: pointer;
      }
      .ds3-seg button.active { background: rgba(30,215,96,.18); border-color: #1ed760; color: #1ed760; }

      .ds3-modal-foot {
        display: flex; align-items: center; justify-content: space-between; gap: 10px;
        padding-top: 6px; border-top: 1px solid rgba(255,255,255,.08);
      }
      .ds3-foot-left { display: flex; gap: 8px; flex-wrap: wrap; }

      /* One-time setup */
      .ds3-toast-ic.is-warn { color: #f5c451; }
      .ds3-toast.is-warn .ds3-toast-fill { background: #f5c451; }
      .ds3-setup { gap: 14px; }
      .ds3-setup-hero {
        display: flex; align-items: center; gap: 14px; padding: 14px 16px;
        border-radius: 12px; border: 1px solid rgba(30,215,96,.25);
        background: linear-gradient(135deg, rgba(30,215,96,.13), rgba(30,215,96,.03));
      }
      .ds3-setup-badge {
        width: 44px; height: 44px; border-radius: 12px; flex-shrink: 0;
        display: flex; align-items: center; justify-content: center;
        background: rgba(30,215,96,.16); color: #1ed760;
      }
      .ds3-setup-badge svg { width: 22px; height: 22px; }
      .ds3-setup-title { font-size: 16px; font-weight: 800; letter-spacing: .1px; }
      .ds3-setup-sub { font-size: 12px; line-height: 1.5; color: var(--spice-subtext, #a7a7a7); margin-top: 3px; max-width: 58ch; }
      .ds3-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 11px; }
      .ds3-steps li { display: flex; align-items: flex-start; gap: 10px; font-size: 13px; line-height: 1.35; }
      .ds3-steps code, .ds3-hint code, .ds3-setup-note code {
        font-family: ui-monospace, Consolas, monospace; font-size: 11px;
        background: rgba(255,255,255,.1); padding: 1px 5px; border-radius: 4px; color: #d6ffe2;
      }
      .ds3-setup-note {
        font-size: 12.5px; line-height: 1.6; color: var(--spice-subtext, #a7a7a7);
        padding: 12px 14px; border-radius: 10px;
        background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.09);
      }
      .ds3-step-n {
        width: 22px; height: 22px; border-radius: 50%; flex-shrink: 0; margin-top: 1px;
        display: inline-flex; align-items: center; justify-content: center;
        background: rgba(255,255,255,.1); color: #fff; font-size: 11px; font-weight: 800;
      }
      .ds3-cmd-box {
        display: flex; align-items: center; gap: 10px; padding: 10px 12px;
        border-radius: 10px; background: #0c0c0c; border: 1px solid rgba(255,255,255,.14);
      }
      .ds3-cmd-label {
        flex-shrink: 0; font-size: 10px; font-weight: 800; letter-spacing: .08em;
        text-transform: uppercase; color: #6fbf87;
      }
      .ds3-setup-actions { display: flex; gap: 8px; flex-wrap: wrap; }
      .ds3-setup-actions .ds3-btn { height: 38px; padding: 0 18px; }
      .ds3-cmd-box code {
        flex: 1; min-width: 0; font-family: ui-monospace, Consolas, monospace;
        font-size: 11.5px; line-height: 1.5; color: #c9f7d7; word-break: break-all;
        user-select: all;
      }
      .ds3-setup-status {
        display: flex; align-items: center; gap: 10px; padding: 12px 14px;
        border-radius: 10px; background: rgba(255,255,255,.05);
        border: 1px solid rgba(255,255,255,.09);
      }
      .ds3-setup-status .ds3-status-left { flex: 1; }
      .ds3-setup-status.is-up { border-color: rgba(30,215,96,.4); background: rgba(30,215,96,.08); }
    `;
    document.head.appendChild(s);
  }

  // Spotify's own download icon (circle + arrow), matching the native button.
  const ICON_DL = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M1 12C1 5.925 5.925 1 12 1s11 4.925 11 11-4.925 11-11 11S1 18.075 1 12"></path><path d="M12 6.05a1 1 0 0 1 1 1v7.486l1.793-1.793a1 1 0 1 1 1.414 1.414L12 18.364l-4.207-4.207a1 1 0 1 1 1.414-1.414L11 14.536V7.05a1 1 0 0 1 1-1"></path></svg>`;
  const ICON_SPIN = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 4V2A10 10 0 0 0 2 12h2a8 8 0 0 1 8-8z"/></svg>`;
  const ICON_CHECK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="#1ed760"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>`;
  const ICON_ERR = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 1 21h22L12 2zm1 15h-2v-2h2v2zm0-4h-2V9h2v4z"/></svg>`;
  const ICON_CLOSE = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M18.3 5.71 12 12l6.3 6.29-1.41 1.42L10.59 13.4 4.29 19.71 2.88 18.29 9.17 12 2.88 5.71 4.29 4.29l6.3 6.3 6.29-6.3z"/></svg>`;
  const ICON_PLAY = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
  const ICON_FOLDER = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>`;
  const ICON_SETTINGS = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M19.14 12.94a7.43 7.43 0 0 0 .05-.94 7.43 7.43 0 0 0-.05-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.28 7.28 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.49-.42h-3.84a.5.5 0 0 0-.49.42l-.36 2.54a7.28 7.28 0 0 0-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.71 8.84a.5.5 0 0 0 .12.64l2.03 1.58a7.43 7.43 0 0 0-.05.94c0 .32.02.63.05.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32a.5.5 0 0 0 .6.22l2.39-.96c.5.39 1.05.71 1.63.94l.36 2.54a.5.5 0 0 0 .49.42h3.84a.5.5 0 0 0 .49-.42l.36-2.54c.58-.23 1.13-.55 1.63-.94l2.39.96a.5.5 0 0 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z"/></svg>`;

  const CTX_DL = ICON_DL;

  // ───────────────────────────────────────────────────────────────────────────
  // Toasts (cover art, hover-paused auto-hide, multi-action pills)
  // ───────────────────────────────────────────────────────────────────────────
  const toastTimers = new Map();
  const toastHovered = new Set();

  function toastRoot() {
    let r = document.getElementById("ds3-toasts");
    if (!r) { r = document.createElement("div"); r.id = "ds3-toasts"; document.body.appendChild(r); }
    return r;
  }

  function scheduleToastHide(id, ms) {
    if (toastTimers.has(id)) { clearTimeout(toastTimers.get(id)); toastTimers.delete(id); }
    if (!ms || ms <= 0) return;
    const t = setTimeout(() => {
      if (toastHovered.has(id)) {
        scheduleToastHide(id, 2500);
        return;
      }
      hideToast(id);
    }, ms);
    toastTimers.set(id, t);
  }

  function showToast(id, title, sub, opts = {}) {
    let el = document.getElementById("ds3-toast-" + id);
    if (!el) {
      el = document.createElement("div");
      el.className = "ds3-toast";
      el.id = "ds3-toast-" + id;
      el.innerHTML =
        `<div class="ds3-toast-head">
           <div class="ds3-toast-art"><div class="ds3-toast-badge"><div class="ds3-toast-ic"></div></div></div>
           <div class="ds3-toast-txt">
             <div class="ds3-toast-title"></div>
             <div class="ds3-toast-sub"></div>
           </div>
           <button class="ds3-toast-close" type="button" title="Dismiss">${ICON_CLOSE}</button>
         </div>
         <div class="ds3-toast-bar"><div class="ds3-toast-fill"></div></div>
         <div class="ds3-toast-actions" style="display:none"></div>`;
      el.querySelector(".ds3-toast-close").addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        if (typeof el._onClose === "function") el._onClose();
        hideToast(id);
      });
      el.addEventListener("mouseenter", () => toastHovered.add(id));
      el.addEventListener("mouseleave", () => toastHovered.delete(id));
      toastRoot().appendChild(el);
    }

    el._onClose = opts.onClose || null;
    el.querySelector(".ds3-toast-title").textContent = title || "";
    el.querySelector(".ds3-toast-sub").textContent = sub || "";

    const art = el.querySelector(".ds3-toast-art");
    if (opts.cover && art.dataset.cover !== opts.cover) {
      art.dataset.cover = opts.cover;
      const oldImg = art.querySelector("img");
      if (oldImg) oldImg.remove();
      const img = document.createElement("img");
      img.src = opts.cover;
      img.alt = "";
      img.onerror = () => { img.remove(); art.classList.remove("has-art"); };
      art.prepend(img);
      art.classList.add("has-art");
    }

    const ic = el.querySelector(".ds3-toast-ic");
    ic.classList.toggle("is-busy", !!opts.busy);
    ic.classList.toggle("is-error", !!opts.error);
    ic.classList.toggle("is-warn", !!opts.warn);
    ic.innerHTML = (opts.error || opts.warn) ? ICON_ERR : (opts.busy ? ICON_SPIN : ICON_CHECK);

    el.classList.toggle("is-busy", !!opts.busy);
    el.classList.toggle("is-error", !!opts.error);
    el.classList.toggle("is-warn", !!opts.warn);
    el.classList.toggle("is-done", !!opts.done);

    const fill = el.querySelector(".ds3-toast-fill");
    fill.style.width = Math.max(0, Math.min(100, opts.progress ?? 0)) + "%";

    const actionsEl = el.querySelector(".ds3-toast-actions");
    const actions = Array.isArray(opts.actions) ? opts.actions.filter(Boolean) : [];
    if (!actions.length && opts.actionLabel && opts.onAction) {
      actions.push({ label: opts.actionLabel, primary: true, onClick: opts.onAction });
    }
    actionsEl.innerHTML = "";
    if (actions.length) {
      actionsEl.style.display = "flex";
      for (const a of actions) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ds3-pill-btn" + (a.primary ? " primary" : "") + (a.danger ? " danger" : "");
        b.innerHTML = (a.icon ? a.icon : "") + `<span>${escapeHtml(a.label)}</span>`;
        b.addEventListener("click", (e) => {
          e.preventDefault(); e.stopPropagation();
          if (a.closeToast) hideToast(id);
          try { a.onClick && a.onClick(); } catch (err) { console.error("[download-song]", err); }
        });
        actionsEl.appendChild(b);
      }
    } else {
      actionsEl.style.display = "none";
    }

    if (opts.autoHide) scheduleToastHide(id, opts.autoHide);
    else if (toastTimers.has(id)) { clearTimeout(toastTimers.get(id)); toastTimers.delete(id); }
    return el;
  }

  function hideToast(id) {
    toastHovered.delete(id);
    if (toastTimers.has(id)) { clearTimeout(toastTimers.get(id)); toastTimers.delete(id); }
    const el = document.getElementById("ds3-toast-" + id);
    if (el) {
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      setTimeout(() => el.remove(), 220);
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // One-time helper setup (guided, auto-detects when the helper comes online)
  // ───────────────────────────────────────────────────────────────────────────
  let setupPollTimer = null;

  function showSetupToast(opts = {}) {
    showToast(
      "setup",
      "Download Song needs a one-time setup",
      "Local helper install — about 30 seconds",
      {
        warn: true,
        progress: 0,
        autoHide: 18000,
        actions: [
          { label: "Set Up", primary: true, closeToast: true, onClick: () => openSetupModal(opts) },
          { label: "Settings", closeToast: true, onClick: () => openSettingsModal() },
        ],
      }
    );
  }

  async function openSetupModal(opts = {}) {
    const after = typeof opts.after === "function" ? opts.after : null;
    await refreshServerState();
    if (serverUp) {
      notify("Download Song helper is already running");
      if (after) { try { after(); } catch {} }
      return;
    }

    if (setupPollTimer) { clearInterval(setupPollTimer); setupPollTimer = null; }

    const wrap = document.createElement("div");
    wrap.className = "ds3-modal ds3-setup";

    const isWindows = /win/i.test(
      (navigator.userAgentData && navigator.userAgentData.platform) ||
      navigator.platform ||
      navigator.userAgent ||
      ""
    );

    const setupBody = isWindows
      ? `
      <ol class="ds3-steps">
        <li><span class="ds3-step-n">1</span><div><b>Download the setup file</b><div class="ds3-hint">A tiny installer that checks Python, ffmpeg and yt-dlp, and only installs what is missing — with a yes/no prompt each time.</div></div></li>
        <li><span class="ds3-step-n">2</span><div><b>Open it from your Downloads folder</b><div class="ds3-hint">Double-click <code>install.bat</code> and let the window finish. If Windows asks, choose Run.</div></div></li>
        <li><span class="ds3-step-n">3</span><div><b>Leave this window open</b><div class="ds3-hint">It detects the helper automatically and starts your download for you.</div></div></li>
      </ol>

      <div class="ds3-setup-actions">
        <button type="button" class="ds3-btn primary" id="ds3-setup-download">Download setup</button>
        <button type="button" class="ds3-btn" id="ds3-setup-copy">Copy PowerShell command</button>
      </div>

      <div class="ds3-cmd-box">
        <span class="ds3-cmd-label">PowerShell</span>
        <code>${escapeHtml(SETUP_COMMAND)}</code>
      </div>`
      : `
      <div class="ds3-setup-note">
        Automatic setup is available on Windows. On macOS or Linux, install <b>Python 3</b>, <b>ffmpeg</b> and <b>yt-dlp</b>, then run
        <code>python3 song-server.py</code> from the project folder. This window detects the helper automatically.
      </div>`;

    wrap.innerHTML = `
      <div class="ds3-setup-hero">
        <div class="ds3-setup-badge">${ICON_DL}</div>
        <div>
          <div class="ds3-setup-title">One-time setup</div>
          <div class="ds3-setup-sub">A small local helper converts your tracks to MP3.${isWindows ? " It installs only what is missing, runs hidden, and keeps itself alive afterwards." : ""}</div>
        </div>
      </div>

      ${setupBody}

      <div class="ds3-setup-status" id="ds3-setup-status">
        <div class="ds3-status-left">
          <div class="ds3-dot" id="ds3-setup-dot"></div>
          <div>
            <div class="ds3-status-title" id="ds3-setup-state">Waiting for the helper…</div>
            <div class="ds3-status-sub" id="ds3-setup-state-sub">Not connected yet — follow the steps above.</div>
          </div>
        </div>
        <div class="ds3-chips" id="ds3-setup-chips"></div>
      </div>

      <div class="ds3-modal-foot">
        <div class="ds3-foot-left">
          <button type="button" class="ds3-btn" id="ds3-setup-check">Check now</button>
        </div>
        <button type="button" class="ds3-btn" id="ds3-setup-close">Close</button>
      </div>
    `;

    const card = wrap.querySelector("#ds3-setup-status");
    const dot = wrap.querySelector("#ds3-setup-dot");
    const stateTitle = wrap.querySelector("#ds3-setup-state");
    const stateSub = wrap.querySelector("#ds3-setup-state-sub");
    const chips = wrap.querySelector("#ds3-setup-chips");

    const stopPolling = () => {
      if (setupPollTimer) { clearInterval(setupPollTimer); setupPollTimer = null; }
    };

    const startedAt = Date.now();
    let finishing = false;

    const finish = async () => {
      if (finishing) return;
      finishing = true;
      stopPolling();
      card.classList.add("is-up");
      dot.classList.add("up");
      stateTitle.textContent = `Helper connected (port ${serverPort})`;
      stateSub.textContent = after ? "Ready — starting your download…" : "Ready — downloads are enabled.";
      chips.innerHTML = `<span class="ds3-chip ok">v${escapeHtml(serverTools.version || VERSION)}</span>`;
      try { await ensureSetup(); } catch {}
      try { await syncSettingsWithServer(); } catch {}
      try { await loadHistory(); } catch {}
      setTimeout(() => {
        const stillOpen = document.body.contains(wrap);
        if (stillOpen && Spicetify.PopupModal && typeof Spicetify.PopupModal.hide === "function") {
          Spicetify.PopupModal.hide();
        }
        if (after) {
          if (stillOpen) { try { after(); } catch (e) { console.error("[download-song]", e); } }
          else { notify("Helper connected — click download again"); }
        } else if (stillOpen) {
          notify("Download Song is ready");
        }
      }, 900);
    };

    const tick = async () => {
      if (finishing) return;
      // Stop cleanly if the modal was closed by Spotify (X / Escape / backdrop).
      if (!document.body.contains(wrap)) { stopPolling(); return; }
      const up = await refreshServerState();
      if (finishing) return;
      if (!document.body.contains(wrap)) { stopPolling(); return; }
      if (up) { await finish(); return; }
      const secs = Math.round((Date.now() - startedAt) / 1000);
      if (secs >= 3) {
        stateSub.textContent = secs < 45
          ? `Still waiting (${secs}s) — the command window may still be installing ffmpeg…`
          : `Still waiting (${secs}s). Check the command window for errors, then press Check now.`;
      }
    };

    const copyBtn = wrap.querySelector("#ds3-setup-copy");
    if (copyBtn) {
      copyBtn.addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        const ok = await copyText(SETUP_COMMAND);
        btn.textContent = ok ? "Copied - paste in PowerShell" : "Select the command below";
        setTimeout(() => { btn.textContent = "Copy PowerShell command"; }, 2400);
      });
    }

    wrap.querySelector("#ds3-setup-check").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Checking…";
      await tick();
      btn.disabled = false;
      btn.textContent = "Check now";
    });

    const downloadBtn = wrap.querySelector("#ds3-setup-download");
    if (downloadBtn) {
      downloadBtn.addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "Downloading…";
        const ok = await downloadRemote(REPO_RAW + "/install.bat", "install.bat");
        btn.textContent = ok ? "Downloaded - open install.bat" : "Download failed";
        stateSub.textContent = ok
          ? "Open install.bat from your Downloads folder, then leave this window open."
          : "Download failed. Use the PowerShell command above instead.";
        setTimeout(() => { btn.disabled = false; btn.textContent = "Download setup"; }, 4000);
      });
    }

    wrap.querySelector("#ds3-setup-close").addEventListener("click", () => {
      finishing = true;
      stopPolling();
      if (Spicetify.PopupModal && typeof Spicetify.PopupModal.hide === "function") {
        Spicetify.PopupModal.hide();
      }
    });

    if (Spicetify.PopupModal && typeof Spicetify.PopupModal.display === "function") {
      Spicetify.PopupModal.display({
        title: "Download Song — Setup",
        content: wrap,
        isLarge: true,
      });
    } else {
      notify("Spicetify PopupModal unavailable", true);
      return;
    }

    setupPollTimer = setInterval(tick, SETUP_POLL_MS);
    setTimeout(tick, 500);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Server client (auto-discovery across ports + hosts)
  // ───────────────────────────────────────────────────────────────────────────
  async function fetchJson(url, timeoutMs, fetchOpts = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal, cache: "no-store", ...fetchOpts });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally { clearTimeout(t); }
  }

  async function pingCandidate(host, port) {
    try {
      const d = await fetchJson(`http://${host}:${port}/ping`, 900);
      if (d && d.ok && d.app === "download-song") return { host, port, data: d };
    } catch {}
    return null;
  }

  async function detectServer() {
    const pairs = [];
    for (const port of SERVER_PORTS) for (const host of SERVER_HOSTS) pairs.push([host, port]);
    const results = await Promise.all(pairs.map(([h, p]) => pingCandidate(h, p)));
    const hit = results.find(Boolean);
    if (hit) {
      serverBase = `http://${hit.host}:${hit.port}`;
      serverPort = hit.port;
      serverUp = true;
      serverTools = hit.data || {};
    } else {
      serverBase = null;
      serverPort = null;
      serverUp = false;
      serverTools = {};
    }
    updatePlayerDot();
    return serverUp;
  }

  async function refreshServerState() {
    if (serverBase && serverPort) {
      const hit = await pingCandidate(SERVER_HOSTS[0], serverPort);
      if (hit) {
        serverUp = true;
        serverTools = hit.data || {};
        updatePlayerDot();
        return true;
      }
      serverBase = null;
      serverPort = null;
      serverUp = false;
      setupDone = false;
      updatePlayerDot();
    }
    return detectServer();
  }

  async function apiGet(path, timeoutMs = 6000) {
    if (!serverBase) throw new Error("SERVER_OFFLINE");
    try {
      return await fetchJson(serverBase + path, timeoutMs);
    } catch (e) {
      if (e && (e.name === "TypeError" || e.name === "AbortError")) {
        serverUp = false;
        updatePlayerDot();
      }
      throw e;
    }
  }

  async function apiPost(path, body, timeoutMs = 6000) {
    if (!serverBase) throw new Error("SERVER_OFFLINE");
    try {
      return await fetchJson(serverBase + path, timeoutMs, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      });
    } catch (e) {
      if (e && (e.name === "TypeError" || e.name === "AbortError")) {
        serverUp = false;
        updatePlayerDot();
      }
      throw e;
    }
  }

  async function openLocalFile(filePath) {
    try {
      if (!serverUp) await refreshServerState();
      if (!serverUp) { showSetupToast({ after: () => openLocalFile(filePath) }); return; }
      await apiGet("/open-file?file=" + encodeURIComponent(filePath), 4000);
    } catch { notify("Could not open downloaded song", true); }
  }

  async function revealInFolder(opts = {}) {
    try {
      if (!serverUp) await refreshServerState();
      if (!serverUp) { showSetupToast({ after: () => revealInFolder(opts) }); return; }
      const qs = [];
      if (opts.file) qs.push("file=" + encodeURIComponent(opts.file));
      if (opts.dir) qs.push("dir=" + encodeURIComponent(opts.dir));
      await apiGet("/reveal" + (qs.length ? "?" + qs.join("&") : ""), 4000);
    } catch { notify("Could not open folder", true); }
  }

  async function ensureSetup() {
    if (setupDone) return;
    try {
      const d = await apiGet("/setup", 5000);
      setupDone = true;
      if (d && d.added && !setupNotified) {
        setupNotified = true;
        notify("Local Files folder registered - restart Spotify once to see downloads");
      }
    } catch {}
  }

  async function startJob(params) {
    const qs = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    const d = await apiGet("/download?" + qs, 12000);
    if (!d || !d.jobId) throw new Error("No jobId from server");
    return d.jobId;
  }

  async function pollJob(jobId, onUpdate, cancelRef) {
    const deadline = Date.now() + JOB_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (cancelRef && cancelRef.cancelled) throw new Error("CANCELLED");
      let job = null;
      try { job = await apiGet("/job/" + jobId, 6000); }
      catch (e) {
        if (String(e && e.message) === "SERVER_OFFLINE") throw e;
      }
      if (job) {
        if (onUpdate) onUpdate(job);
        if (job.status === "done") return job;
        if (job.status === "error") throw new Error(job.error || "Download failed");
      }
      await sleep(POLL_MS);
    }
    throw new Error("Download timed out");
  }

  async function loadHistory() {
    try {
      const d = await apiGet("/history", 5000);
      if (d && Array.isArray(d.items)) {
        downloadedFiles.clear();
        for (const it of d.items) {
          if (it.spotify_id && it.exists !== false) {
            downloadedFiles.set(it.spotify_id, it.file || "");
          }
        }
        refreshAllRowButtons();
      }
    } catch {}
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Track & Collection Metadata
  // ───────────────────────────────────────────────────────────────────────────
  function extractArtists(t) {
    const out = [], seen = new Set();
    const push = (a) => {
      const name = a && ((a.profile && a.profile.name) || a.name);
      if (name && !seen.has(name)) { seen.add(name); out.push({ name, uri: a.uri || "" }); }
    };
    for (const arr of [t && t.artists && t.artists.items,
                       t && t.firstArtist && t.firstArtist.items,
                       t && t.otherArtists && t.otherArtists.items,
                       Array.isArray(t && t.artists) ? t.artists : null]) {
      if (Array.isArray(arr)) for (const a of arr) push(a);
    }
    return out;
  }
  function extractCover(t) {
    const src = (t && t.albumOfTrack && t.albumOfTrack.coverArt && t.albumOfTrack.coverArt.sources) ||
                (t && t.coverArt && t.coverArt.sources) ||
                (t && t.visualIdentity && t.visualIdentity.squareCoverImage &&
                 t.visualIdentity.squareCoverImage.image &&
                 t.visualIdentity.squareCoverImage.image.data &&
                 t.visualIdentity.squareCoverImage.image.data.sources) || [];
    return pickLargestImage(src);
  }

  function domMeta(uri) {
    const btn = document.querySelector(`.ds3-row-btn[data-ds-uri="${CSS.escape(uri)}"]`);
    const row = btn && btn.closest('[role="row"]');
    if (!row) return null;
    const titleEl = row.querySelector(
      '.main-trackList-rowMainContentTitle, .main-trackList-rowMainContent > div:first-child, [data-testid="internal-track-link"], [class*="rowTitle"]'
    );
    const artists = Array.from(row.querySelectorAll('a[href^="/artist/"]'))
      .map(a => (a.textContent || "").trim()).filter(Boolean);
    const img = row.querySelector("img");
    return {
      name: (titleEl && titleEl.textContent || "").trim(),
      artists,
      cover: resolveCoverUrl(img && (img.currentSrc || img.src)),
    };
  }

  async function getMetadata(uri) {
    const cached = metadataCache.get(uri) || {};
    const cachedCover = resolveCoverUrl(cached.cover);
    const defs = Spicetify.GraphQL && Spicetify.GraphQL.Definitions;
    const loader = Spicetify.Platform && Spicetify.Platform.GraphQLLoader;

    const cur = Spicetify.Player && Spicetify.Player.data && Spicetify.Player.data.item;
    if (cur && cur.uri === uri && cur.name) {
      const artists = (cur.artists || []).map(a => a && a.name).filter(Boolean);
      const durMs = (cur.duration && cur.duration.milliseconds) || cur.duration_ms || 0;
      const curCover =
        pickLargestImage(cur.album && cur.album.images) ||
        resolveCoverUrl(cur.metadata && (cur.metadata.image_xlarge_url || cur.metadata.image_large_url || cur.metadata.image_url)) ||
        cachedCover;
      const merged = {
        uri, name: cur.name, artists,
        album: (cur.album && cur.album.name) || cached.album || "",
        cover: curCover || "",
        durationMs: durMs || cached.durationMs || 0,
      };
      metadataCache.set(uri, merged);
      if (merged.cover) return merged;
    }

    if (cached.name && cachedCover) return { ...cached, cover: cachedCover };

    if (defs && loader) {
      for (const name of TRACK_DEFS) {
        const def = defs[name];
        if (!def) continue;
        try {
          const res = await Promise.race([
            loader(def, { uri }),
            new Promise((r) => setTimeout(() => r(null), 1600)),
          ]);
          const data = res && (res.data || res);
          const t = data && (data.trackUnion || data.track || data.trackV2 || data.track_v2);
          if (!t || !t.name) continue;
          const artists = extractArtists(t).map(a => a.name);
          const merged = {
            uri, name: t.name,
            artists: artists.length ? artists : cached.artists || [],
            album: (t.albumOfTrack && t.albumOfTrack.name) || cached.album || "",
            cover: extractCover(t) || cachedCover || "",
            durationMs: Number(t.duration && t.duration.totalMilliseconds) || cached.durationMs || 0,
          };
          metadataCache.set(uri, merged);
          return merged;
        } catch {}
      }
    }

    if (defs && loader && defs.getTrackName) {
      try {
        const res = await loader(defs.getTrackName, { uri });
        const t = res && res.data && (res.data.trackUnion || res.data.track);
        if (t && t.name) {
          const merged = { uri, name: t.name, artists: cached.artists || [], album: cached.album || "", cover: cachedCover || "", durationMs: cached.durationMs || 0 };
          metadataCache.set(uri, merged);
          return merged;
        }
      } catch {}
    }

    const dom = domMeta(uri);
    if (dom && dom.name) {
      const merged = { uri, name: dom.name, artists: dom.artists, album: cached.album || "", cover: dom.cover || cachedCover || "", durationMs: cached.durationMs || 0 };
      metadataCache.set(uri, merged);
      return merged;
    }

    return { uri, name: cached.name || "", artists: cached.artists || [], album: cached.album || "", cover: cachedCover || "", durationMs: cached.durationMs || 0 };
  }

  function normalizePlaylistItem(it) {
    if (!it) return null;
    const t = it.item && it.item.uri ? it.item : it;
    const uri = t.uri || (t.track && t.track.uri);
    if (!isTrackUri(uri)) return null;
    const name = t.name || "";
    const artists = (Array.isArray(t.artists) ? t.artists : extractArtists(t))
      .map(a => typeof a === "string" ? a : (a && (a.name || (a.profile && a.profile.name))))
      .filter(Boolean);
    const album = (t.album && t.album.name) || (t.albumOfTrack && t.albumOfTrack.name) || "";
    const cover =
      pickLargestImage(t.album && t.album.images) ||
      pickLargestImage(t.images) ||
      extractCover(t) || "";
    const durationMs = Number((t.duration && (t.duration.milliseconds || t.duration.totalMilliseconds)) || t.duration_ms || 0);
    if (name) {
      metadataCache.set(uri, { uri, name, artists, album, cover, durationMs });
    }
    return { uri, name, artists, album, cover, durationMs };
  }

  async function fetchCollectionTracks(uri) {
    let name = "";
    let cover = "";
    let tracks = [];

    if (isPlaylistUri(uri)) {
      // 1) Spicetify Platform PlaylistAPI (fastest & supports Liked/private/collab playlists)
      const api = Spicetify.Platform && Spicetify.Platform.PlaylistAPI;
      if (api) {
        try {
          if (typeof api.getPlaylist === "function") {
            const pl = await api.getPlaylist(uri, {}, { limit: 1000 });
            if (pl) {
              name = (pl.metadata && pl.metadata.name) || pl.name || "";
              const imgs = (pl.metadata && pl.metadata.images) || pl.images || [];
              cover = pickLargestImage(imgs);
              const rawItems = (pl.contents && pl.contents.items) || [];
              tracks = rawItems.map(normalizePlaylistItem).filter(Boolean);
            }
          }
          if (!tracks.length && typeof api.getContents === "function") {
            const [meta, cont] = await Promise.all([
              typeof api.getMetadata === "function" ? api.getMetadata(uri).catch(() => null) : null,
              api.getContents(uri, { limit: 1000 }).catch(() => null),
            ]);
            if (meta) {
              name = meta.name || name;
              cover = pickLargestImage(meta.images) || cover;
            }
            if (cont && Array.isArray(cont.items)) {
              tracks = cont.items.map(normalizePlaylistItem).filter(Boolean);
            }
          }
        } catch {}
      }

      // 2) CosmosAsync fallback
      if (!tracks.length && Spicetify.CosmosAsync) {
        try {
          const res = await Spicetify.CosmosAsync.get(`sp://core-playlist/v1/playlist/${uri}`);
          if (res) {
            name = (res.playlist && res.playlist.name) || name;
            const rawItems = res.items || [];
            tracks = rawItems.map(normalizePlaylistItem).filter(Boolean);
          }
        } catch {}
      }
    } else if (isAlbumUri(uri)) {
      const defs = Spicetify.GraphQL && Spicetify.GraphQL.Definitions;
      const loader = Spicetify.Platform && Spicetify.Platform.GraphQLLoader;
      if (defs && loader && (defs.getAlbum || defs.albumUnion)) {
        try {
          const def = defs.getAlbum || defs.albumUnion;
          const res = await loader(def, { uri, locale: "", offset: 0, limit: 300 });
          const alb = res && res.data && (res.data.albumUnion || res.data.album);
          if (alb) {
            name = alb.name || "";
            cover = extractCover(alb);
            const items = (alb.tracksV2 && alb.tracksV2.items) || (alb.tracks && alb.tracks.items) || [];
            tracks = items.map(it => {
              const t = (it && it.track) || it;
              if (!t || !t.uri) return null;
              const n = t.name || "";
              const artists = extractArtists(t).map(a => a.name);
              const durationMs = Number(t.duration && t.duration.totalMilliseconds) || 0;
              if (n) metadataCache.set(t.uri, { uri: t.uri, name: n, artists, album: name, cover, durationMs });
              return { uri: t.uri, name: n, artists, album: name, cover, durationMs };
            }).filter(Boolean);
          }
        } catch {}
      }
      if (!tracks.length && Spicetify.CosmosAsync) {
        const albumId = ALBUM_URI_RE.exec(uri)[1];
        try {
          const alb = await Spicetify.CosmosAsync.get(`https://api.spotify.com/v1/albums/${albumId}`);
          if (alb) {
            name = alb.name || name;
            cover = pickLargestImage(alb.images) || cover;
            const items = (alb.tracks && alb.tracks.items) || [];
            tracks = items.map(t => {
              const turi = t && t.uri;
              if (!isTrackUri(turi)) return null;
              const artists = (t.artists || []).map(a => a.name).filter(Boolean);
              const durationMs = Number(t.duration_ms) || 0;
              if (t.name) metadataCache.set(turi, { uri: turi, name: t.name, artists, album: name, cover, durationMs });
              return { uri: turi, name: t.name || "", artists, album: name, cover, durationMs };
            }).filter(Boolean);
          }
        } catch {}
      }
    }

    if (!name) {
      const h1 = document.querySelector("main h1");
      name = (h1 && h1.textContent && h1.textContent.trim()) || "Playlist";
    }
    return { uri, name, cover, tracks };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // YouTube best match
  // ───────────────────────────────────────────────────────────────────────────
  async function searchPiped(base, q) {
    const d = await fetchJson(`${base}/search?q=${encodeURIComponent(q)}&filter=videos`, 3600);
    return (Array.isArray(d.items) ? d.items : []).map((it, rank) => {
      const id = extractYouTubeId(it.url); if (!id) return null;
      return { videoId: id, title: it.title || "", channel: it.uploaderName || "", channelId: parseChannelId(it.uploaderUrl), verified: !!it.uploaderVerified, duration: Number(it.duration) || 0, views: Number(it.views) || 0, rank };
    }).filter(Boolean);
  }
  // YouTube shows a ♪ badge on real songs. The public API does not expose it,
  // but Piped's music filters return the same YouTube Music catalog.
  async function searchPipedMusic(base, q, filter) {
    const d = await fetchJson(`${base}/search?q=${encodeURIComponent(q)}&filter=${filter}`, 3600);
    return (Array.isArray(d.items) ? d.items : []).map((it, rank) => {
      const id = extractYouTubeId(it.url); if (!id) return null;
      return { videoId: id, title: it.title || "", channel: it.uploaderName || "", channelId: parseChannelId(it.uploaderUrl), verified: !!it.uploaderVerified, duration: Number(it.duration) || 0, views: Math.max(0, Number(it.views) || 0), rank, music: true };
    }).filter(Boolean);
  }
  async function searchInvidious(base, q) {
    const d = await fetchJson(`${base}/api/v1/search?q=${encodeURIComponent(q)}&type=video`, 3600);
    return (Array.isArray(d) ? d : []).map((it, rank) => {
      const id = extractYouTubeId(it.videoId); if (!id) return null;
      return { videoId: id, title: it.title || "", channel: it.author || "", channelId: it.authorId || "", verified: !!it.authorVerified, duration: Number(it.lengthSeconds) || 0, views: Number(it.viewCount) || 0, rank };
    }).filter(Boolean);
  }

  // The official Spacetoon channel's auto-generated "Songs" playlist. Search
  // providers routinely hide these uploads, yet they are the reference version
  // of a Spacetoon theme ("ون بيس", "أدغال الديجيتال", "ريمي").
  const SPACETOON_CHANNEL_ID = "UCuQKih3Ac3NABADQKQdeV6A";
  const SPACETOON_SONGS_PLAYLIST = "PLbwI0LE0f2MGGf4-6FKuKXBCpvceLNjV8";
  const SPACETOON_CATALOG_TTL = 24 * 60 * 60 * 1000;
  const SPACETOON_CATALOG_KEY = "download-song:spacSongs:v1";
  let spacetoonCatalog = null;
  let spacetoonCatalogAt = 0;
  let spacetoonCatalogPromise = null;

  async function loadSpacetoonCatalog() {
    if (spacetoonCatalog && Date.now() - spacetoonCatalogAt < SPACETOON_CATALOG_TTL) {
      return spacetoonCatalog;
    }
    if (spacetoonCatalogPromise) return spacetoonCatalogPromise;
    spacetoonCatalogPromise = (async () => {
      try {
        const cached = JSON.parse(window.localStorage.getItem(SPACETOON_CATALOG_KEY) || "null");
        if (Array.isArray(cached && cached.items) && cached.items.length &&
          Date.now() - (Number(cached.at) || 0) < SPACETOON_CATALOG_TTL) {
          spacetoonCatalog = cached.items;
          spacetoonCatalogAt = Number(cached.at) || 0;
          return spacetoonCatalog;
        }
      } catch (error) {
        // Ignore broken cache entries.
      }
      const reads = INVIDIOUS_INSTANCES.map(async (base) => {
        const data = await fetchJson(
          `${base}/api/v1/playlists/${SPACETOON_SONGS_PLAYLIST}?fields=title,videos`,
          8000
        );
        const videos = Array.isArray(data && data.videos) ? data.videos : [];
        const items = videos
          .filter((video) => video && video.videoId && video.type !== "playlist")
          .map((video, index) => ({
            videoId: video.videoId,
            title: video.title || "",
            channel: video.author || "Spacetoon",
            channelId: parseChannelId(video.authorId) || SPACETOON_CHANNEL_ID,
            verified: true,
            duration: Number(video.lengthSeconds) || 0,
            views: 0,
            rank: 200 + index,
            catalog: true,
          }));
        if (!items.length) throw new Error("Empty Spacetoon catalog");
        return items;
      });
      const items = await Promise.any(reads);
      spacetoonCatalog = items;
      spacetoonCatalogAt = Date.now();
      try {
        window.localStorage.setItem(
          SPACETOON_CATALOG_KEY,
          JSON.stringify({ items, at: spacetoonCatalogAt })
        );
      } catch (error) {
        // Storage is only a speed-up.
      }
      return items;
    })();
    spacetoonCatalogPromise.finally(() => { spacetoonCatalogPromise = null; });
    return await spacetoonCatalogPromise;
  }

  // Playlist entries carry no view count. This public counter answers in
  // ~100 ms and lets the most watched official upload win among parts.
  const viewCountCache = new Map();
  const VIEW_COUNT_TTL = 6 * 60 * 60 * 1000;

  async function fetchVideoViewCount(videoId) {
    if (!videoId) return 0;
    const cached = viewCountCache.get(videoId);
    if (cached && Date.now() - cached.at < VIEW_COUNT_TTL) return cached.views;
    try {
      const data = await fetchJson(
        `https://returnyoutubedislikeapi.com/votes?videoId=${encodeURIComponent(videoId)}`,
        2200
      );
      const views = Number(data && data.viewCount);
      if (!Number.isFinite(views) || views < 0) throw new Error("No view count");
      viewCountCache.set(videoId, { views, at: Date.now() });
      return views;
    } catch (error) {
      viewCountCache.set(videoId, { views: 0, at: Date.now() - VIEW_COUNT_TTL / 2 });
      return 0;
    }
  }

  async function mergeThemeCatalogCandidates(byId, meta) {
    if (!isThemeTrack(meta)) return;
    const targetTitle = normalizeText(cleanTitleForQuery(meta.name));
    const targetSec = meta.durationMs ? Math.round(meta.durationMs / 1000) : 0;
    const catalog = await loadSpacetoonCatalog().catch(() => []);
    const matches = (catalog || []).filter((candidate) => {
      if (!titleMatchesTarget(candidate.title, targetTitle)) return false;
      if (isClipUpload(candidate, targetTitle)) return false;
      if (isThemeCoverUpload(candidate)) return false;
      if (hasMismatchedEdition(candidate.title, targetTitle)) return false;
      if (extraThemeTitleWords(candidate.title, targetTitle, meta.artists || []).length) return false;
      if (!durationNearTarget(candidate, meta, 30)) return false;
      if (PART_MARKER_RE.test(targetTitle) && hasMismatchedVersion(candidate, targetTitle)) return false;
      return true;
    });
    matches.sort((a, b) => {
      const da = targetSec ? Math.abs((a.duration || 0) - targetSec) : 0;
      const db = targetSec ? Math.abs((b.duration || 0) - targetSec) : 0;
      return da - db;
    });
    await Promise.all(matches.slice(0, 4).map(async (candidate) => {
      const existing = byId.get(candidate.videoId);
      if (existing && Number(existing.views) > 0) return;
      const views = await fetchVideoViewCount(candidate.videoId);
      if (!(views > 0)) return;
      const entry = existing || candidate;
      entry.views = views;
      if (!existing) byId.set(candidate.videoId, entry);
    }));
    for (const candidate of matches) {
      if (!byId.has(candidate.videoId)) byId.set(candidate.videoId, { ...candidate });
    }
  }

  // A channel name alone can be faked. Subscriber counts (cached) separate a
  // real artist profile from a throwaway look-alike account.
  const channelSubsCache = new Map();
  const CHANNEL_SUBS_TTL = 6 * 60 * 60 * 1000;

  function parseChannelId(raw) {
    const match = /UC[\w-]{20,}/.exec(String(raw || ""));
    return match ? match[0] : "";
  }

  function extractChannelId(candidate) {
    return candidate.channelId || parseChannelId(candidate.uploaderUrl || candidate.authorId || "");
  }

  async function fetchChannelSubs(channelId) {
    if (!channelId) return null;
    const cached = channelSubsCache.get(channelId);
    if (cached && Date.now() - cached.at < CHANNEL_SUBS_TTL) return cached.value;
    const reads = [
      ...PIPED_INSTANCES.map(async (base) => {
        const data = await fetchJson(`${base}/channel/${channelId}`, 2000);
        const subs = Number(data?.subscriberCount);
        if (!(Number.isFinite(subs) && subs >= 0)) throw new Error("no subs");
        return subs;
      }),
      ...INVIDIOUS_INSTANCES.map(async (base) => {
        const data = await fetchJson(`${base}/api/v1/channels/${channelId}`, 2000);
        const subs = Number(data?.subCount);
        if (!(Number.isFinite(subs) && subs >= 0)) throw new Error("no subs");
        return subs;
      }),
    ];
    try {
      const subs = await Promise.any(reads);
      channelSubsCache.set(channelId, { value: subs, at: Date.now() });
      return subs;
    } catch {
      channelSubsCache.set(channelId, { value: null, at: Date.now() });
      return null;
    }
  }

  // Only artist-named channels need this, and only when YouTube has not already
  // verified them. Cap the lookups so a search never waits on many channels.
  async function attachChannelSubs(candidates, meta) {
    if (isThemeTrack(meta)) return;
    const ids = new Set();
    for (const candidate of candidates) {
      if (candidate.verified) continue;
      if (!isArtistChannel(candidate, meta)) continue;
      const channelId = extractChannelId(candidate);
      if (channelId) ids.add(channelId);
      if (ids.size >= 4) break;
    }
    if (!ids.size) return;
    const values = new Map();
    const lookup = Promise.all(
      [...ids].map(async (channelId) => {
        values.set(channelId, await fetchChannelSubs(channelId));
      })
    );
    await Promise.race([lookup, new Promise((resolve) => setTimeout(resolve, 1200))]);
    for (const candidate of candidates) {
      const channelId = extractChannelId(candidate);
      if (channelId && values.has(channelId)) candidate.channelSubs = values.get(channelId);
    }
  }

  // Topic channels are generated by YouTube and verified channels are confirmed
  // by it. Any other channel claiming the artist's name needs a real audience;
  // a handful of subscribers is a look-alike and loses to the most-viewed song.
  function channelLooksReal(candidate) {
    const channel = normalizeText(candidate.channel || candidate.uploader || "");
    if (/(?:^|\s)topic$/.test(channel)) return true;
    if (candidate.verified) return true;
    const subs = Number(candidate.channelSubs);
    return Number.isFinite(subs) && subs >= 1000;
  }

  // "الجزء"/"الموسم" variants are different songs. For a base theme, use the
  // first song in the search list, in YouTube order. This includes instalment
  // uploads: whatever the list shows first is the version people mean. A
  // specific instalment track keeps the normal scoring so that part wins.
  const PART_MARKER_RE = /الجز|الموسم|موسم|season|part/i;

  // "شارة النهاية" is a different song from "شارة البداية", yet both reduce to
  // the show name once the labels are dropped, so the closing theme used to
  // beat the real opening.
  const ENDING_EDITION_RE = /(?:^|\s)(?:النهايه|نهايه|نهاية|النهاية|ending|end)(?:\s|$)/i;

  function hasMismatchedEdition(title, targetTitle) {
    const cand = normalizeText(title);
    const target = normalizeText(targetTitle);
    return ENDING_EDITION_RE.test(cand) && !ENDING_EDITION_RE.test(target);
  }

  function hasMarker(text, markers) {
    for (const marker of markers) {
      const norm = normalizeText(marker);
      if (norm && text.includes(norm)) return true;
    }
    return false;
  }

  function isSongUpload(candidate) {
    const title = normalizeText(candidate.title);
    const channel = normalizeText(candidate.channel);
    return (
      hasMarker(title, SONG_MARKERS) ||
      hasMarker(channel, SONG_MARKERS) ||
      hasMarker(title, POSITIVE_MARKERS) ||
      hasMarker(channel, POSITIVE_MARKERS)
    );
  }

  function isClipUpload(candidate, targetTitle) {
    const title = normalizeText(candidate.title);
    const channel = normalizeText(candidate.channel);
    for (const marker of CLIP_MARKERS) {
      const norm = normalizeText(marker);
      if (norm && !targetTitle.includes(norm) && (title.includes(norm) || channel.includes(norm))) {
        return true;
      }
    }
    return false;
  }

  // A theme upload counts as the song itself when it is marked as a song
  // (شارة/أغنية/opening…), comes from an official Spacetoon/Tarek channel,
  // carries theme wording in its title, or is titled exactly like the theme.
  // Scene clips, recaps and interviews are not songs even when they name the show.
  function isThemeSongUpload(candidate, targetTitle) {
    return (
      isSongUpload(candidate) ||
      hasThemeContext(candidate.title) ||
      isSpacetoonChannel(candidate) ||
      isTarekChannel(candidate) ||
      (targetTitle && normalizeText(candidate.title) === targetTitle)
    );
  }

  function isThemeTrack(meta) {
    const artists = (meta.artists || []).map(normalizeText);
    return artists.some((artist) =>
      artist.includes("spacetoon") ||
      artist.includes("سبيستون") ||
      artist.includes("سبيس تون")
    );
  }

  // Anime rap/cover channels title their uploads with the real show name, so
  // title matching alone cannot tell them apart. For a theme track, a title or
  // channel that combines "anime" with a cover/adaptation marker is not the
  // real opening.
  const THEME_COVER_MARKERS = new Set([
    "rap", "cover", "covers", "remix", "reggae", "lofi", "piano",
    "instrumental", "karaoke", "nightcore", "slowed", "reverb", "8d",
    "tribute", "parody", "fanmade",
  ]);

  function isThemeCoverUpload(candidate) {
    const text = normalizeText(
      `${candidate.channel || candidate.uploader || ""} ${candidate.title || ""}`
    );
    const words = new Set(text.split(" ").filter(Boolean));
    if (!words.has("anime")) return false;
    for (const marker of THEME_COVER_MARKERS) {
      if (words.has(marker)) return true;
    }
    return false;
  }

  // Words that appear in theme uploads but do not name another song:
  // "الجزء الثاني", "شارة العمل", "opening", "TV size", ...
  const THEME_FILLER_WORDS = new Set(
    [
      "جز", "اول", "اولي", "ثاني", "ثانيه", "ثالث", "ثالثه",
      "رابع", "رابعه", "خامس", "خامسه", "سادس", "اخير", "اخيره",
      "عمل", "نسخه", "كورس", "part", "season", "version", "opening",
      "ending", "theme", "ost", "op", "ed", "tv", "size", "ver",
      "vol", "volume", "first", "second", "third", "fourth", "fifth",
      "final", "last",
    ].map((w) => normalizeText(w))
  );

  // Significant words a candidate adds to the show title. A clean theme
  // upload is the show name (plus artist, decoration, or instalment words).
  // Anything else ("دروب ريمي", "أمي كم أهواها") is another song. Channel
  // names are not trusted: a fan channel can smuggle its own name into the
  // title and make a different song look clean.
  function extraThemeTitleWords(title, targetTitle, artists) {
    const words = normalizeText(title).split(" ").filter(Boolean);
    const allowed = new Set();
    const add = (word) => {
      if (!word) return;
      allowed.add(word);
      allowed.add(stemWord(word));
    };
    for (const word of targetTitle.split(" ")) add(word);
    for (const artist of artists || []) {
      for (const word of normalizeText(artist).split(" ")) add(word);
    }

    const targetIsArabic = /[\u0600-\u06FF]/.test(targetTitle);
    return words.filter((word) => {
      if (word.length < 3) return false;
      // Ignore the other script: bilingual titles are translations.
      if (/[\u0600-\u06FF]/.test(word) !== targetIsArabic) return false;
      if (allowed.has(word) || allowed.has(stemWord(word))) return false;
      if (DECORATION_WORDS.has(word) || DECORATION_WORDS.has(stemWord(word))) return false;
      if (THEME_FILLER_WORDS.has(word) || THEME_FILLER_WORDS.has(stemWord(word))) return false;
      return true;
    });
  }

  // Altered/reuploaded versions. These must never be auto-picked when the
  // Spotify track is the normal song, but stay allowed when its title asks
  // for that version (e.g. "Song (Remix)").
  const WRONG_VERSION_MARKERS = [
    "slowed", "reverb", "nightcore", "sped up", "speed up", "8d",
    "bass boosted", "karaoke", "instrumental", "cover", "remix",
    "bootleg", "mashup", "medley", "ringtone", "reaction", "tutorial",
    "piano", "guitar", "violin", "remake",
  ];

  function isWrongVersionTitle(title, targetTitle) {
    const raw = String(title || "").toLowerCase();
    const target = normalizeText(targetTitle);
    for (const marker of WRONG_VERSION_MARKERS) {
      const norm = normalizeText(marker);
      if (!norm || target.includes(norm)) continue;
      // Check the raw title: normalizeText drops whole bracketed groups such
      // as "(Official Reaction)", which would hide the marker.
      const re = new RegExp(
        `(?:^|[^a-z0-9])${norm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^a-z0-9]|$)`
      );
      if (re.test(raw)) return true;
    }
    return false;
  }

  const THEME_CONTEXT_WORDS = new Set(
    ["شاره", "بدايه", "مقدمه", "اغنيه", "opening", "intro", "theme", "soundtrack", "ost"].map(
      (w) => normalizeText(w)
    )
  );

  function hasThemeContext(title) {
    const words = normalizeText(title).split(" ").filter(Boolean);
    for (const word of words) {
      if (THEME_CONTEXT_WORDS.has(word)) return true;
      const stem = stemWord(word);
      for (const marker of THEME_CONTEXT_WORDS) {
        if (stemWord(marker) === stem) return true;
      }
    }
    return false;
  }

  // Official/Topic/verified channels carry the real audio; fan reuploads often
  // add an intro or replace the vocal. This is only a tiebreak, never a filter.
  function isOfficialThemeChannel(candidate, meta) {
    const channel = normalizeText(candidate.channel || candidate.uploader || "");
    if (!channel) return false;
    if (/(?:^|\s)topic$/.test(channel)) return true;
    if (candidate.verified) return true;
    const compact = channel.replace(/\s+/g, "");
    return (meta.artists || [])
      .map(normalizeText)
      .some((artist) => artist && artist.replace(/\s+/g, "") === compact);
  }

  // The official Spacetoon upload is the reference audio for a Spacetoon song;
  // fan channels ("Spacetoon Legend", "أغاني سبيس تون", singer channels) are
  // not interchangeable with it.
  const SPACETOON_CHANNELS = new Set(
    ["spacetoon", "سبيستون", "spacetoon tv", "spacetoon channel", "قناه سبيستون"].map(normalizeText)
  );

  function isSpacetoonChannel(candidate) {
    const channel = normalizeText(candidate.channel || candidate.uploader || "");
    if (!channel) return false;
    if (SPACETOON_CHANNELS.has(channel)) return true;
    // Dual-named channels such as "Spacetoon - سبيستون".
    const parts = channel.split(/[-|]/).map((part) => part.trim()).filter(Boolean);
    return parts.length === 2 && parts.every((part) => SPACETOON_CHANNELS.has(part));
  }

  // Tarek Tourgane performs most (not all) of the Spacetoon themes and owns
  // the artist channels for them. Used only to recognise official uploads..
  function isTarekChannel(candidate) {
    const channel = normalizeText(candidate.channel || candidate.uploader || "");
    return Boolean(channel) && /tarek tourgane|طارق العربي طرقان/.test(channel);
  }

  // A sequel/instalment upload ("Part 3", "Season 2", "new") is a different
  // song from the base theme even when the show name matches.
  function hasMismatchedVersion(candidate, targetTitle) {
    const cand = normalizeText(candidate.title);
    const target = normalizeText(targetTitle);
    if (/الجز/.test(cand) && !/الجز/.test(target)) return true;
    const stems = (text) =>
      new Set(
        normalizeText(text)
          .split(" ")
          .filter(Boolean)
          .map(stemWord)
      );
    const candStems = stems(candidate.title);
    const targetStems = stems(targetTitle);
    return SEQUEL_MARKERS.some((marker) => {
      const stem = stemWord(normalizeText(marker));
      return stem && candStems.has(stem) && !targetStems.has(stem);
    });
  }

  // Show names often lead with a generic word ("مغامرات سوسان",
  // "حكايات فرحان"). Those words alone cannot identify the song, so drop them
  // before comparing; every remaining word must appear in the candidate title.
  const THEME_TITLE_PREFIXES = new Set([
    "مغامرات",
    "ابطال",
    "حكايات",
    "عالم",
    "رحله",
    "جزيره",
    "مدينه",
  ]);

  function sharesThemeHeadline(candidate, targetTitle) {
    const targetWords = normalizeText(targetTitle).split(" ").filter(Boolean);
    const core = targetWords.filter(
      (word) => word.length >= 3 && !THEME_TITLE_PREFIXES.has(word)
    );
    if (!core.length) return false;
    const candWords = new Set(
      normalizeText(candidate.title).split(" ").filter(Boolean).map(stemWord)
    );
    return core.every((word) => candWords.has(stemWord(word)));
  }

  function isOfficialThemeArtist(candidate) {
    return isSpacetoonChannel(candidate) || isTarekChannel(candidate);
  }

  // A concert taping ("كوميك كون دبي", "حفلة ...") is not the studio theme, and
  // a short cut is not the full song. Everything else competes by views.
  const THEME_EVENT_MARKERS = [
    "كوميك كون",
    "comic con",
    "حفله",
    "حفلة",
    "مهرجان",
    "festival",
    "concert",
    "live at",
    "live from",
  ];

  function isThemeEventUpload(candidate, targetTitle) {
    const title = normalizeText(candidate.title);
    const target = normalizeText(targetTitle);
    return THEME_EVENT_MARKERS.some((marker) => {
      const norm = normalizeText(marker);
      return norm && title.includes(norm) && !target.includes(norm);
    });
  }

  // Among the official uploads of a theme, take the one with the most views
  // that is a full studio-length upload; a near-length version breaks ties.
  function pickThemeUpload(list, targetTitle, meta) {
    const target = meta.durationMs ? Math.round(meta.durationMs / 1000) : 0;
    let best = null;
    let bestKey = null;
    for (const candidate of list || []) {
      const offSong =
        isThemeEventUpload(candidate, targetTitle) ||
        (target > 0 && candidate.duration > 0 && candidate.duration < target * 0.8);
      const versionExtra =
        PART_MARKER_RE.test(normalizeText(targetTitle)) &&
        hasMismatchedVersion(candidate, targetTitle)
          ? 1
          : 0;
      const delta =
        target > 0 && candidate.duration > 0
          ? Math.abs(candidate.duration - target)
          : 999;
      // Only an explicit part/season in the Spotify name makes the version
      // decisive. Otherwise views choose among the official uploads, even when
      // one is labelled "Part 2" or "Season 3".
      const key = [
        offSong ? 1 : 0,
        versionExtra,
        -(Number(candidate.views) || 0),
        delta,
      ];
      if (
        !bestKey ||
        key[0] < bestKey[0] ||
        (key[0] === bestKey[0] &&
          (key[1] < bestKey[1] ||
            (key[1] === bestKey[1] &&
              (key[2] < bestKey[2] ||
                (key[2] === bestKey[2] && key[3] < bestKey[3])))))
      ) {
        best = candidate;
        bestKey = key;
      }
    }
    return best;
  }

  // Music-catalog uploads mirror YouTube's song badge. Keep only candidates
  // that look like the actual song, then prefer the official Spacetoon channel
  // and otherwise the most viewed upload. Duration only breaks a view tie.
  function pickMusicSong(list, targetTitle, meta) {
    const target = meta.durationMs ? Math.round(meta.durationMs / 1000) : 0;
    let best = null;
    let bestKey = null;
    for (const candidate of list || []) {
      if (candidate._titleMatched === false) continue;
      if ((Number(candidate.score) || 0) <= 0) continue;
      const official = isSpacetoonChannel(candidate) ? 1 : 0;
      const delta =
        target > 0 && candidate.duration > 0 ? Math.abs(candidate.duration - target) : 999;
      const key = [-official, -(Number(candidate.views) || 0), delta];
      const better =
        !bestKey ||
        key[0] < bestKey[0] ||
        (key[0] === bestKey[0] &&
          (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2])));
      if (better) {
        best = candidate;
        bestKey = key;
      }
    }
    return best;
  }

  // Among equally valid uploads, the one with the most views is the version
  // people actually listen to (and the one YouTube itself ranks highest).
  function pickMostViewed(list) {
    let best = null;
    for (const candidate of list || []) {
      if (!best) {
        best = candidate;
        continue;
      }
      const views = Number(candidate.views) || 0;
      const bestViews = Number(best.views) || 0;
      const score = Number(candidate.score) || 0;
      const bestScore = Number(best.score) || 0;
      if (views > bestViews || (views === bestViews && score > bestScore)) {
        best = candidate;
      }
    }
    return best;
  }

  function durationNearTarget(candidate, meta, slackSec) {
    const target = meta.durationMs ? Math.round(meta.durationMs / 1000) : 0;
    if (!(target > 0) || !(candidate.duration > 0)) return true;
    return Math.abs(candidate.duration - target) <= Math.max(slackSec, target * 0.4);
  }

  // Artist-run channels and Topic channels are the authoritative upload for a
  // normal song. Verified channels are a weaker signal; lyrics/fan reuploads
  // have neither.
  function isArtistChannel(candidate, meta) {
    const channel = normalizeText(candidate.channel || candidate.uploader || "");
    if (!channel) return false;
    const topic = /^(.*?)\s*-\s*topic$/.exec(channel);
    const base = (topic ? topic[1] : channel).replace(/\s+/g, "");
    if (!base) return false;
    const artists = (meta.artists || []).map(normalizeText).filter(Boolean);
    if (artists.some((artist) => artist.replace(/\s+/g, "") === base)) return true;
    return Boolean(candidate.verified) && artists.some((artist) => artist && channel.includes(artist));
  }

  function candidateAuthority(candidate, meta) {
    return isArtistChannel(candidate, meta) ? 2 : 0;
  }

  // A non-live Spotify track should not resolve to a concert/theatre upload
  // just because it has more views. Tracks that ask for a live version are
  // handled by the caller and stay allowed.
  function isLiveVersionTitle(title) {
    const raw = String(title || "").toLowerCase();
    if (/(?:^|[^a-z])(?:live|concert)(?:[^a-z]|$)/.test(raw)) return true;
    return /(?:^|[\s\-\[\(])(?:حفلة|حفله|لايف|مسرح)(?:[\s\]\)\-]|$)/.test(raw);
  }

  function targetAsksForLive(name) {
    const raw = String(name || "").toLowerCase();
    return (
      /(?:^|[^a-z])(?:live|concert)(?:[^a-z]|$)/.test(raw) ||
      /حفلة|حفله|لايف|مسرح/.test(raw)
    );
  }

  // Normal songs: the artist's own channel/Topic upload wins when it exists
  // ("first artist"); otherwise take the most-viewed valid match from the
  // search list. A barely-viewed clone must not beat the popular upload.
  function pickAuthoritativeSong(entries, meta) {
    const list = (entries || []).map((entry) => entry.candidate);
    const targetTitle = normalizeText(cleanTitleForQuery(meta.name));
    const owned = list.filter(
      (candidate) =>
        candidateAuthority(candidate, meta) > 0 &&
        channelLooksReal(candidate) &&
        titleMatchesTarget(candidate.title, targetTitle)
    );
    const pool = owned.length ? owned : list;
    // Among equally valid artist uploads, the one YouTube lists as music (♪)
    // is the real song rather than a fan reupload.
    const music = pool.filter((candidate) => candidate.music && titleMatchesTarget(candidate.title, targetTitle));
    return pickMostViewed(music.length ? music : pool);
  }

  function pickFirstListSong(candidates, meta, preferArtist) {
    const targetTitle = normalizeText(cleanTitleForQuery(meta.name));
    if (PART_MARKER_RE.test(targetTitle)) return null;
    const normArtists = (meta.artists || []).map(normalizeText).filter(Boolean);

    let first = null;
    let firstKey = null;
    let firstClean = null;
    let firstCleanKey = null;
    const cleans = [];
    const normals = [];
    const passed = [];
    // Providers each number their own list from zero, so two real uploads can
    // share the same rank. Break that tie by views (then score) instead of
    // letting provider merge order decide.
    const betterThan = (candidate, key, best, bestKey) => {
      if (!bestKey) return true;
      if (key[0] !== bestKey[0]) return key[0] < bestKey[0];
      if (key[1] !== bestKey[1]) return key[1] < bestKey[1];
      const views = Number(candidate.views) || 0;
      const bestViews = Number(best.views) || 0;
      if (views !== bestViews) return views > bestViews;
      return (Number(candidate.score) || 0) > (Number(best.score) || 0);
    };
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      if (candidate._titleMatched === false) continue;
      if (!(candidate.duration >= 45 && candidate.duration <= 600)) continue;
      // A 75-second theme is not the same song as a 186-second track that
      // happens to share its name. Keep theme uploads near the Spotify length.
      if (!preferArtist && !durationNearTarget(candidate, meta, 30)) continue;
      if (!preferArtist && isThemeCoverUpload(candidate)) continue;
      const titleNorm = normalizeText(candidate.title);
      const channelNorm = normalizeText(candidate.channel || candidate.uploader || "");
      const extras = preferArtist
        ? []
        : extraThemeTitleWords(candidate.title, targetTitle, meta.artists);
      // The artist must lead the title or the channel: "Amon - Let It Go"
      // matches, but "Let It Go by Morissette Amon" is another artist.
      const artistLeads = (text) =>
        normArtists.some(
          (artist) => text === artist || text.startsWith(artist + " ")
        );
      const artistMatched = preferArtist && (artistLeads(titleNorm) || artistLeads(channelNorm));
      // A normal song must name its artist and its title: that keeps a
      // same-titled song by someone else out of the pick. A theme upload can
      // instead be titled like the show itself, or marked as a song.
      if (preferArtist) {
        if (!artistMatched) continue;
      } else if (!isSongUpload(candidate) && !titleMatchesTarget(titleNorm, targetTitle)) {
        const officialAlias =
          isThemeTrack(meta) &&
          isOfficialThemeArtist(candidate) &&
          sharesThemeHeadline(candidate, targetTitle);
        if (!officialAlias) continue;
      }
      if (preferArtist && !targetAsksForLive(meta.name) && isLiveVersionTitle(candidate.title)) {
        continue;
      }
      if (isClipUpload(candidate, targetTitle)) continue;
      if (isWrongVersionTitle(candidate.title, targetTitle)) continue;
      passed.push(candidate);
      // A normal song is found through "artist + title", so that list is
      // authoritative. A Spacetoon theme is found through the bare show name,
      // but only near the top: deeper results are unrelated.
      const bare = Number(candidate.bareRank);
      const artist = Number(candidate.artistRank);
      const primary = preferArtist
        ? artist
        : (Number.isFinite(bare) && bare <= 5 ? bare : undefined);
      const secondary = preferArtist ? bare : artist;
      let key;
      if (Number.isFinite(primary)) key = [0, primary];
      else if (Number.isFinite(secondary)) key = [1, secondary];
      else key = [2, Number.isFinite(Number(candidate.rank)) ? Number(candidate.rank) : i];
      if (betterThan(candidate, key, first, firstKey)) {
        firstKey = key;
        first = candidate;
      }
      if (preferArtist) {
        normals.push({ candidate, key });
      }
      // A base theme may be uploaded with an instalment suffix, but a title
      // that names a different song/show must not be trusted just because
      // YouTube ranked it first.
      if (!preferArtist && extras.length === 0) {
        cleans.push({ candidate, key });
        if (betterThan(candidate, key, firstClean, firstCleanKey)) {
          firstCleanKey = key;
          firstClean = candidate;
        }
      }
    }

    // Start from the best-ranked candidate. A cleaner title can break the tie,
    // but only inside the same small window: a 488-view "2022" clip must not
    // beat the real upload just because it says "أغنية".
    let selected = first;
    let selectedKey = firstKey;
    if (
      !preferArtist &&
      firstClean &&
      firstKey &&
      firstCleanKey[0] === firstKey[0] &&
      firstCleanKey[1] <= firstKey[1] + 2
    ) {
      selected = firstClean;
      selectedKey = firstCleanKey;
    }
    if (preferArtist && normals.length) {
      selected = pickAuthoritativeSong(normals, meta) || selected;
    }
    if (!preferArtist && selected && cleans.length && !isOfficialThemeChannel(selected, meta)) {
      cleans.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1]);
      // A title that says "شارة"/"opening" is the actual theme; a bare show
      // name may be a clip. Stay inside the same top window.
      const contextPick = cleans.find(
        (entry) =>
          selectedKey &&
          entry.key[0] === selectedKey[0] &&
          entry.key[1] <= selectedKey[1] + 2 &&
          hasThemeContext(entry.candidate.title) &&
          durationNearTarget(entry.candidate, meta, 30)
      );
      if (contextPick) {
        selected = contextPick.candidate;
        selectedKey = contextPick.key;
      }
      // A clean official upload of exactly this song, near the Spotify
      // length, beats a fan reupload even when it ranks a little lower.
      if (!isOfficialThemeChannel(selected, meta)) {
        const official = cleans.find(
          (entry) =>
            isOfficialThemeChannel(entry.candidate, meta) &&
            normalizeText(entry.candidate.title) === targetTitle &&
            durationNearTarget(entry.candidate, meta, 15)
        );
        if (official) selected = official.candidate;
      }
    }
    // Spacetoon songs live on the Spacetoon channel, and most of their themes
    // are performed by Tarek Tourgane. Preference order: official Spacetoon
    // channel, then his artist channels, then whatever matched best.
    if (!preferArtist && passed.length) {
      const onSong = passed.filter(
        (candidate) =>
          durationNearTarget(candidate, meta, 25) &&
          (titleMatchesTarget(candidate.title, targetTitle) ||
            (isOfficialThemeArtist(candidate) && sharesThemeHeadline(candidate, targetTitle))) &&
          // The closing theme shares the show name but is a different song.
          !hasMismatchedEdition(candidate.title, targetTitle) &&
          // A part/season label disqualifies a fan upload, but the official
          // Spacetoon channel is still the reference for the show. It is ranked
          // below an exact-version upload instead of being dropped.
          (!hasMismatchedVersion(candidate, targetTitle) || isSpacetoonChannel(candidate))
      );
      // Official Spacetoon channel first, then the most-watched valid song.
      // A scene/recap upload that merely names the show must never win.
      const songish = onSong.filter((candidate) => isThemeSongUpload(candidate, targetTitle));
      const pool = songish.length ? songish : onSong;
      const spacPick = pickThemeUpload(pool.filter(isSpacetoonChannel), targetTitle, meta);
      // Music-badged uploads can carry bare titles, so look at the full song
      // pool rather than only the theme-word subset.
      const musicPool = onSong.filter((candidate) => candidate.music);
      selected = spacPick || pickMusicSong(musicPool, targetTitle, meta) || pickMostViewed(pool) || selected;
    }
    return selected;
  }

  function scoreCandidate(c, meta) {
    const nt = normalizeText(c.title), nc = normalizeText(c.channel);
    const combined = nt + " " + nc;
    const target = normalizeText(cleanTitleForQuery(meta.name));
    const spC = nt.replace(/\s+/g, ""), spT = target.replace(/\s+/g, "");
    const artists = (meta.artists || []).map(normalizeText).filter(Boolean);
    const primary = artists[0] || "";
    const durSec = meta.durationMs ? Math.round(meta.durationMs / 1000) : 0;
    let score = 0;

    if (c.duration <= 0) score -= 250; else if (c.duration < 45) score -= 180;
    else if (durSec > 0 && durSec < 480 && c.duration > 900) score -= 140;

    let titleMatched = true;
    const candStems = new Set(nt.split(" ").filter(Boolean).map(stemWord));
    if (target) {
      if (nt === target) score += 80;
      else if (nt.includes(target) || (spT.length >= 4 && spC.includes(spT))) score += 65;
      else if (titleMatchesTarget(nt, target)) score += 55;
      else {
        // Compare whole words, never substrings, so short words like "el" do
        // not match inside unrelated words (e.g. "officiel").
        const words = target.split(" ").filter(w => w.length >= 2);
        const strongWords = words.filter(w => w.length >= 3);
        const countWord = (w) => new RegExp(`(?:^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`).test(nt) ||
          candStems.has(stemWord(w));
        const hits = words.filter(countWord).length;
        const strongHits = strongWords.filter(countWord).length;
        const denom = strongWords.length || words.length;
        const num = strongWords.length ? strongHits : hits;
        if (denom) score += Math.round((num / denom) * 45);
        const enough = denom ? num >= Math.max(1, Math.ceil(denom * 0.6)) : true;
        if (!enough) { score -= 260; titleMatched = false; }
      }
    }
    if (primary) {
      if (nc === primary || nc === primary + "vevo" || nc === primary + " topic") score += 105;
      else if (nc.includes(primary)) score += c.verified ? 85 : 55;
      else if (nt.includes(primary)) score += 32; else score -= 35;
    }
    for (const extra of artists.slice(1, 3)) if (combined.includes(extra)) score += 12;
    if (c.verified) score += 28;
    if (c.music) score += 12;
    if (/- topic$/i.test(c.channel)) score += 60; else if (/\bvevo\b/i.test(c.channel)) score += 40;
    for (const m of POSITIVE_MARKERS) {
      if (nt.includes(m) || nc.includes(m)) {
        if (m.includes("official audio") || m.includes("audio officiel")) score += 48;
        else if (m.includes("official") || m.includes("officiel")) score += 24; else score += 10;
        break;
      }
    }
    for (const bad of PENALTY_MARKERS) if (!target.includes(bad) && nt.includes(bad)) score -= 85;

    // Reject scenes, sketches, montages, TV clips, etc.
    for (const clip of CLIP_MARKERS) {
      const marker = normalizeText(clip);
      if (marker && !target.includes(marker) && (nt.includes(marker) || nc.includes(marker))) score -= 130;
    }

    const candWordList = nt.split(" ").filter(Boolean);
    const candWords = new Set(candWordList);
    const targetWords = new Set(target.split(" ").filter(Boolean));

    // A different instalment ("Z Kai", "Super", "Season 2") is a different song.
    for (const sequel of SEQUEL_MARKERS) {
      if (candWords.has(sequel) && !targetWords.has(sequel)) score -= 70;
    }
    if (/الجز/.test(nt) && !/الجز/.test(target)) score -= 150;
    // The closing theme is a different song from the opening.
    if (hasMismatchedEdition(c.title, target)) {
      score -= 220;
      titleMatched = false;
    }

    // Reward uploads that clearly present themselves as a song/theme.
    for (const song of SONG_MARKERS) {
      const marker = normalizeText(song);
      if (marker && (nt.includes(marker) || nc.includes(marker))) { score += 25; break; }
    }

    // Precision: extra significant words usually mean a different song.
    if (titleMatched) {
      const allowed = new Set();
      const addAllowed = (w) => { if (!w) return; allowed.add(w); allowed.add(stemWord(w)); };
      for (const w of targetWords) addAllowed(w);
      for (const a of artists) for (const w of a.split(" ")) addAllowed(w);
      for (const w of nc.split(" ")) addAllowed(w);
      const targetIsArabic = /[\u0600-\u06FF]/.test(target);
      const extras = candWordList.filter((w) => {
        if (w.length < 3) return false;
        const isArabicWord = /[\u0600-\u06FF]/.test(w);
        if (isArabicWord !== targetIsArabic) return false;
        return !allowed.has(w) && !allowed.has(stemWord(w)) &&
          !DECORATION_WORDS.has(w) && !DECORATION_WORDS.has(stemWord(w));
      });
      if (extras.length) score -= Math.min(300, extras.length * 80);
    }

    if (durSec > 0 && c.duration > 0) {
      const diff = Math.abs(c.duration - durSec);
      if (diff <= 3) score += 150; else if (diff <= 8) score += 120;
      else if (diff <= 15) score += 60; else if (diff > 50) score -= 150;
      else if (diff > 30) score -= 40;
    }

    // YouTube's own ranking is a useful tiebreaker, not the deciding factor.
    const rank = Number(c.rank);
    if (Number.isFinite(rank) && rank >= 0) score += Math.max(0, 110 - rank * 14);

    if (c.views > 0) score += Math.min(14, Math.round(Math.log10(c.views + 1) * 2.2));

    // An official Spacetoon/Tarek upload named just with the song ("سوسان")
    // still belongs to the show theme ("مغامرات سوسان"). Accept it when the
    // channel is authoritative and the headline word is present.
    if (
      !titleMatched &&
      !hasMismatchedEdition(c.title, target) &&
      isThemeTrack(meta) &&
      isOfficialThemeArtist(c) &&
      sharesThemeHeadline(c, target)
    ) {
      titleMatched = true;
      score += 40;
    }

    c._titleMatched = titleMatched;
    return score;
  }

  async function findBestMatch(meta) {
    if (!meta.name) return null;
    if (ytMatchCache.has(meta.uri)) return ytMatchCache.get(meta.uri);

    // Search the bare title (YouTube ranks the official song first) and also
    // "artist + title" (needed for generic titles like "Paralysé"). Merge every
    // provider so a fast-but-poor result list cannot hide the right video.
    const cleanTitle = cleanTitleForQuery(meta.name).replace(/\s+/g, " ").trim();
    if (!cleanTitle) return null;

    const artistsText = (meta.artists || []).slice(0, 2).join(" ").trim();
    const primaryArtist = (meta.artists && meta.artists[0]) || "";
    const queries = [cleanTitle];
    const bareQueries = new Set(queries);
    // YouTube often uses the singular form for a theme, while Spotify uses the
    // plural. Keep the original query too; the extra variant only adds options.
    const singular = singularizeArabicTitle(cleanTitle);
    if (singular !== cleanTitle) {
      queries.push(singular);
      bareQueries.add(singular);
    }
    if (artistsText && primaryArtist && !normalizeText(cleanTitle).includes(normalizeText(primaryArtist))) {
      queries.push(`${artistsText} ${cleanTitle}`.replace(/\s+/g, " ").trim());
    }
    const musicQueries = [cleanTitle];
    if (artistsText && primaryArtist && !normalizeText(cleanTitle).includes(normalizeText(primaryArtist))) {
      musicQueries.push(`${artistsText} ${cleanTitle}`.replace(/\s+/g, " ").trim());
    }

    const byId = new Map();
    const merge = (list, isBare) => {
      for (const it of list || []) {
        const prev = byId.get(it.videoId);
        if (!prev) {
          const entry = { ...it };
          if (Number.isFinite(it.rank)) {
            entry[isBare ? "bareRank" : "artistRank"] = it.rank;
          }
          byId.set(it.videoId, entry);
          continue;
        }
        if (Number.isFinite(it.rank)) {
          if (!Number.isFinite(prev.rank) || it.rank < prev.rank) prev.rank = it.rank;
          const key = isBare ? "bareRank" : "artistRank";
          if (!Number.isFinite(prev[key]) || it.rank < prev[key]) prev[key] = it.rank;
        }
      }
    };
    // Music results are a second layer over the same candidates: tag existing
    // videos and add new music-only ones without touching search ranks.
    const mergeMusic = (list) => {
      for (const it of list || []) {
        const prev = byId.get(it.videoId);
        if (!prev) {
          byId.set(it.videoId, { ...it, musicRank: it.rank });
          continue;
        }
        prev.music = true;
        if (!Number.isFinite(prev.musicRank) || it.rank < prev.musicRank) prev.musicRank = it.rank;
      }
    };

    // Providers are searched in tiers, fastest first. The Piped mirrors answer
    // in ~0.4 s; the Invidious fallbacks sit on distant hosts that are often
    // rate-limited, so they are only asked when the fast tier returned nothing
    // at all. Their results come and go, so consulting them while Piped already
    // answered would make the same track resolve differently on every run.
    // A host that errored rests for a few minutes.
    const runProviderTier = async (tier) => {
      const active = tier.filter(entry => (providerRest.get(entry.key) || 0) <= Date.now());
      if (!active.length) return 0;
      await Promise.all(queries.map(async (q) => {
        const isBare = bareQueries.has(q);
        const settled = await Promise.allSettled(active.map(entry => entry.run(q)));
        settled.forEach((r, index) => {
          const entry = active[index];
          if (r.status === "fulfilled") {
            providerRest.delete(entry.key);
            merge(r.value, isBare);
          } else {
            // A fast mirror recovers quickly, so it is only benched for a
            // moment; a timed-out host is left alone for longer.
            providerRest.set(entry.key, Date.now() + (entry.restMs || PROVIDER_REST_MS));
          }
        });
      }));
      return active.length;
    };

    const pipedRan = await runProviderTier(
      PIPED_INSTANCES.map(base => ({
        key: `piped:${base}`,
        restMs: PROVIDER_REST_SHORT_MS,
        run: (q) => searchPiped(base, q),
      }))
    );
    // Only reach for the flaky fallback when the fast mirrors really answered
    // nothing, so a track cannot resolve differently from one run to the next.
    if (pipedRan && byId.size === 0) {
      await runProviderTier(
        INVIDIOUS_INSTANCES.map(base => ({
          key: `invidious:${base}`,
          run: (q) => searchInvidious(base, q),
        }))
      );
    }
    // Ask the music catalog on the same Piped mirrors. Failures are benched
    // separately so a bad music response cannot disable normal search.
    if (pipedRan) {
      await Promise.all(
        PIPED_INSTANCES.map(async (base) => {
          const key = `piped-music:${base}`;
          if ((providerRest.get(key) || 0) > Date.now()) return;
          const settled = await Promise.allSettled(
            musicQueries.flatMap((q) =>
              ["music_videos", "music_songs"].map((filter) => searchPipedMusic(base, q, filter))
            )
          );
          let ok = false;
          for (const result of settled) {
            if (result.status === "fulfilled") {
              ok = true;
              mergeMusic(result.value);
            }
          }
          if (ok) providerRest.delete(key);
          else providerRest.set(key, Date.now() + PROVIDER_REST_SHORT_MS);
        })
      );
    }

    await mergeThemeCatalogCandidates(byId, meta);
    await attachChannelSubs(Array.from(byId.values()), meta);

    const ranked = Array.from(byId.values())
      .map(c => { c.score = scoreCandidate(c, meta); return c; })
      .sort((a, b) => b.score - a.score)
      .filter(c => !isThemeTrack(meta) || !isThemeCoverUpload(c));
    const matched = ranked.filter(c => c._titleMatched !== false);
    let best = (matched.length ? matched : ranked)[0] || null;

    // For a base theme, use the first song in the search list, including
    // instalment uploads. No view counting.
    const firstSong = pickFirstListSong(ranked, meta, !isThemeTrack(meta));
    if (firstSong) {
      best = firstSong;
    } else if (isThemeTrack(meta)) {
      // A part-specific theme is not handled by pickFirstListSong; the most
      // watched official channel upload is still the reference version.
      for (const candidate of ranked) {
        if (!candidate.catalog) continue;
        if (!best || !best.catalog || (Number(candidate.views) || 0) > (Number(best.views) || 0)) {
          best = candidate;
        }
      }
    }
    ytMatchCache.set(meta.uri, best);
    return best;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Errors
  // ───────────────────────────────────────────────────────────────────────────
  function isTransient(err) {
    const msg = String((err && err.message) || err || "");
    return /SERVER_OFFLINE|Failed to fetch|NetworkError|AbortError|timed out|HTTP 5\d\d/i.test(msg);
  }
  function friendlyError(err) {
    const msg = String((err && err.message) || err || "Unknown error");
    if (msg === "SERVER_OFFLINE") return "Helper server is not running — click Set Up";
    if (/ffmpeg/i.test(msg)) return "ffmpeg missing - winget install Gyan.FFmpeg";
    if (/timed out/i.test(msg)) return "Timed out - check your connection and retry";
    if (/All download methods failed/i.test(msg)) return "All sources failed - retry in a moment";
    if (/Could not read track/i.test(msg)) return "Could not read this track's metadata";
    return msg.slice(0, 90);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Download orchestration (single tracks + playlist/album batches)
  // ───────────────────────────────────────────────────────────────────────────
  function enqueue(uri, force = false) {
    if (!isTrackUri(uri)) return;
    const id = trackId(uri);

    if (busyUris.has(uri)) { notify("Already downloading this track..."); return; }
    if (!force && settings.skipExisting && downloadedFiles.has(id)) {
      const filePath = downloadedFiles.get(id);
      const cached = metadataCache.get(uri) || domMeta(uri) || {};
      const title = cached.name || "Track already downloaded";
      const sub = (cached.artists && cached.artists.length ? cached.artists.join(", ") + " • " : "") + "Saved in Downloads";
      const actions = [];
      if (filePath) actions.push({ label: "Open Song", icon: ICON_PLAY, primary: true, onClick: () => openLocalFile(filePath) });
      actions.push({ label: "Open Folder", icon: ICON_FOLDER, primary: !filePath, onClick: () => revealInFolder({ file: filePath }) });
      actions.push({ label: "Re-download", closeToast: true, onClick: () => enqueue(uri, true) });
      showToast("d" + id, title, sub, {
        done: true, progress: 100, cover: cached.cover || "", autoHide: 8500, actions,
      });
      return;
    }
    if (queue.some(q => q.uri === uri && !q.batchId)) return;
    queue.push({ uri, force });
    processQueue();
  }

  function updateBatchToast(batch) {
    const completed = batch.done + batch.skipped + batch.failed;
    const pct = batch.total ? Math.round((completed / batch.total) * 100) : 100;
    const finished = batch.cancelled || completed >= batch.total;
    const baseDir = settings.saveDir || serverTools.saveDir || "";
    const targetFolder = batch.subfolder && baseDir
      ? `${baseDir}\\${batch.subfolder}`
      : baseDir;

    const actions = [];
    if (targetFolder) {
      actions.push({
        label: "Open Folder",
        icon: ICON_FOLDER,
        primary: finished,
        onClick: () => revealInFolder({ dir: targetFolder, file: batch.lastFile }),
      });
    }
    if (!finished) {
      actions.push({
        label: "Cancel",
        danger: true,
        onClick: () => {
          batch.cancelled = true;
          updateBatchToast(batch);
        },
      });
    }

    let sub = "";
    if (batch.cancelled) {
      sub = `Cancelled (${batch.done + batch.skipped} saved of ${batch.total})`;
    } else if (finished) {
      const parts = [];
      if (batch.done) parts.push(`${batch.done} downloaded`);
      if (batch.skipped) parts.push(`${batch.skipped} skipped`);
      if (batch.failed) parts.push(`${batch.failed} failed`);
      sub = (batch.subfolder ? `${batch.subfolder}/ • ` : "") + (parts.join(", ") || "Complete");
    } else {
      const curLabel = batch.currentTrack ? ` • ${batch.currentTrack}` : "";
      sub = `${completed} / ${batch.total}${curLabel}`;
    }

    showToast(batch.toastId, batch.name, sub, {
      busy: !finished,
      done: finished && !batch.cancelled,
      error: batch.cancelled,
      cover: batch.cover || "",
      progress: finished ? 100 : Math.max(4, pct),
      autoHide: finished ? 10000 : 0,
      actions,
      onClose: () => { if (!finished) batch.cancelled = true; },
    });
  }

  async function enqueueCollection(uri) {
    const batchId = "col_" + Date.now().toString(36);
    const toastId = "b_" + batchId;
    showToast(toastId, "Loading tracks...", "Reading playlist from Spotify", { busy: true, progress: 5 });

    const data = await fetchCollectionTracks(uri);
    if (!data.tracks.length) {
      showToast(toastId, data.name || "Empty collection", "No downloadable tracks found", { error: true, autoHide: 5000 });
      return;
    }

    const subfolder = settings.playlistSubfolders ? data.name : "";
    const batch = {
      id: batchId,
      toastId,
      name: data.name,
      cover: data.cover,
      subfolder,
      total: data.tracks.length,
      done: 0,
      skipped: 0,
      failed: 0,
      cancelled: false,
      currentTrack: data.tracks[0].name || "",
      lastFile: "",
    };
    activeBatches.set(batchId, batch);
    updateBatchToast(batch);

    data.tracks.forEach((tr, idx) => {
      queue.push({
        uri: tr.uri,
        force: false,
        subfolder,
        index: idx + 1,
        batch,
      });
    });
    processQueue();
  }

  function processQueue() {
    const limit = Math.max(1, Math.min(3, Number(settings.concurrency) || 2));
    while (running < limit && queue.length) {
      const job = queue.shift();
      if (job.batch && job.batch.cancelled) continue;
      running++;
      runDownload(job)
        .catch(e => console.error("[download-song] job failed", e))
        .finally(() => { running--; processQueue(); });
    }
  }

  async function runDownload(jobSpec) {
    const { uri, force, subfolder, index, batch } = jobSpec;
    const id = trackId(uri);
    if (batch && batch.cancelled) return;

    busyUris.add(uri);
    setRowState(uri);
    const toastId = "d" + id;
    const cached = metadataCache.get(uri) || domMeta(uri) || {};

    if (!batch) {
      showToast(toastId, cached.name || "Preparing download...", "", {
        busy: true, progress: 3, cover: cached.cover || "",
      });
    }

    let lastErr = null;
    let done = false;

    for (let attempt = 0; attempt < 2 && !done; attempt++) {
      try {
        if (batch && batch.cancelled) throw new Error("CANCELLED");
        if (!serverUp) await refreshServerState();
        if (!serverUp) throw new Error("SERVER_OFFLINE");
        await ensureSetup();
        if (serverTools && serverTools.ffmpeg === false) throw new Error("ffmpeg missing on server");

        const meta = await getMetadata(uri);
        if (!meta.name) throw new Error("Could not read track metadata");

        if (batch) {
          batch.currentTrack = meta.name;
          updateBatchToast(batch);
        } else {
          showToast(toastId, meta.name, "Finding best YouTube match...", {
            busy: true, progress: 8, cover: meta.cover || cached.cover || "",
          });
        }

        const match = await findBestMatch(meta);
        if (batch && batch.cancelled) throw new Error("CANCELLED");

        const title = (meta.name || "").trim();
        const artist = (meta.artists || []).join(", ");
        const query = [artist, title].filter(Boolean).join(" ");

        const jobId = await startJob({
          videoId: (match && match.videoId) || "",
          query: match ? "" : query,
          id,
          title,
          artist,
          album: meta.album || "",
          cover: meta.cover || "",
          quality: settings.quality,
          filenameFormat: settings.filenameFormat,
          subfolder: subfolder || "",
          index: index ? String(index) : "",
          embedCover: settings.embedCover ? "1" : "0",
          embedTags: settings.embedTags ? "1" : "0",
          skipExisting: settings.skipExisting ? "1" : "0",
          force: force ? "1" : "",
        });

        const res = await pollJob(jobId, (j) => {
          if (batch) {
            batch.currentTrack = `${title} (${Math.max(5, Math.min(99, j.progress || 5))}%)`;
            updateBatchToast(batch);
          } else {
            const p = Math.max(5, Math.min(99, j.progress || 5));
            showToast(toastId, j.skipped ? title : title,
              j.message || "Working...", {
                busy: j.status !== "done",
                progress: p,
                cover: meta.cover || "",
              });
          }
        }, batch);

        const savedFile = (res && res.file) || "";
        if (savedFile) downloadedFiles.set(id, savedFile);
        refreshRowsForUri(uri);

        if (batch) {
          if (res && res.skipped) batch.skipped++;
          else batch.done++;
          if (savedFile) batch.lastFile = savedFile;
          updateBatchToast(batch);
        } else {
          const actions = [];
          if (savedFile) {
            actions.push({ label: "Open Song", icon: ICON_PLAY, primary: true, onClick: () => openLocalFile(savedFile) });
          }
          actions.push({ label: "Open Folder", icon: ICON_FOLDER, primary: !savedFile, onClick: () => revealInFolder({ file: savedFile, dir: res && res.folder }) });
          actions.push({ label: "Re-download", closeToast: true, onClick: () => enqueue(uri, true) });

          showToast(toastId, title, (res && res.skipped) ? "Already downloaded" : "Saved to Local Files", {
            done: true, progress: 100, cover: meta.cover || "", autoHide: 9000, actions,
          });
          notify("Downloaded: " + title);
        }
        done = true;
      } catch (e) {
        if (String(e && e.message) === "CANCELLED") { done = true; break; }
        lastErr = e;
        if (attempt === 0 && isTransient(e)) {
          if (!batch) {
            showToast(toastId, "Retrying...", "Connection hiccup", { busy: true, progress: 4, cover: cached.cover || "" });
          }
          await sleep(1500);
          continue;
        }
        break;
      }
    }

    if (!done) {
      const msg = friendlyError(lastErr);
      if (batch) {
        batch.failed++;
        updateBatchToast(batch);
      } else {
        showToast(toastId, "Download failed", msg, {
          error: true, cover: cached.cover || "", autoHide: 10000,
          actions: [
            { label: "Retry", primary: true, closeToast: true, onClick: () => enqueue(uri, true) },
            serverUp ? null : {
              label: "Set Up",
              closeToast: true,
              onClick: () => openSetupModal({ after: () => enqueue(uri, true) }),
            },
          ],
        });
        notify("Download failed: " + msg, true);
      }
      console.error("[download-song] error", lastErr);
    }

    busyUris.delete(uri);
    setRowState(uri);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Settings Modal (Profile Menu -> Download Settings)
  // ───────────────────────────────────────────────────────────────────────────
  async function openSettingsModal() {
    await refreshServerState();
    await syncSettingsWithServer();

    const wrap = document.createElement("div");
    wrap.className = "ds3-modal";

    const cur = { ...settings };
    const saveDirDisplay = cur.saveDir || serverTools.saveDir || "Music\\Spotify Downloads";
    const dlCount = downloadedFiles.size;

    const qualityOptions = Object.entries(QUALITY_LABELS)
      .map(([k, lbl]) => `<option value="${k}"${cur.quality === k ? " selected" : ""}>${escapeHtml(lbl)}</option>`)
      .join("");
    const formatOptions = Object.entries(FORMAT_LABELS)
      .map(([k, lbl]) => `<option value="${k}"${cur.filenameFormat === k ? " selected" : ""}>${escapeHtml(lbl)}</option>`)
      .join("");

    const switchHtml = (id, label, hint, checked) => `
      <div class="ds3-toggle-row" data-toggle="${id}">
        <div>
          <div class="ds3-label">${escapeHtml(label)}</div>
          <div class="ds3-hint">${escapeHtml(hint)}</div>
        </div>
        <button type="button" class="ds3-switch" id="ds3-sw-${id}" role="switch" aria-checked="${checked ? "true" : "false"}"></button>
      </div>`;

    wrap.innerHTML = `
      <div class="ds3-status-card">
        <div class="ds3-status-left">
          <div class="ds3-dot ${serverUp ? "up" : ""}" id="ds3-st-dot"></div>
          <div>
            <div class="ds3-status-title" id="ds3-st-title">${serverUp ? `Helper Online (v${escapeHtml(serverTools.version || VERSION)} • port ${serverPort})` : "Helper not set up yet"}</div>
            <div class="ds3-status-sub">${serverUp ? `${dlCount} downloaded track${dlCount === 1 ? "" : "s"} indexed` : "One-time install — about 30 seconds"}</div>
          </div>
        </div>
        ${serverUp
          ? `<div class="ds3-chips">
               <span class="ds3-chip ${serverTools.ffmpeg ? "ok" : "warn"}">ffmpeg ${serverTools.ffmpeg ? "✓" : "✗"}</span>
               <span class="ds3-chip ${serverTools.ytdlp ? "ok" : "warn"}">yt-dlp ${serverTools.ytdlp ? "✓" : "fallback"}</span>
             </div>`
          : `<button type="button" class="ds3-btn primary" id="ds3-st-setup">Set Up</button>`}
      </div>

      <div class="ds3-section">
        <div class="ds3-sec-label">Storage</div>
        <div class="ds3-field">
          <div class="ds3-label">Downloads Folder</div>
          <div class="ds3-path-row">
            <input type="text" class="ds3-input" id="ds3-in-savedir" value="${escapeHtml(saveDirDisplay)}" ${serverUp ? "" : "readonly"} />
            <button type="button" class="ds3-btn" id="ds3-btn-browse" ${serverUp ? "" : "disabled"}>Browse…</button>
          </div>
          <div class="ds3-hint">Playlists &amp; albums save inside subfolders here when enabled below.</div>
        </div>
      </div>

      <div class="ds3-section">
        <div class="ds3-sec-label">Audio &amp; Filenames</div>
        <div class="ds3-field-row">
          <div class="ds3-field">
            <div class="ds3-label">MP3 Quality</div>
            <select class="ds3-select" id="ds3-sel-quality">${qualityOptions}</select>
          </div>
          <div class="ds3-field">
            <div class="ds3-label">File Naming</div>
            <select class="ds3-select" id="ds3-sel-format">${formatOptions}</select>
          </div>
        </div>
        <div class="ds3-field">
          <div class="ds3-label">Parallel Downloads</div>
          <div class="ds3-seg" id="ds3-seg-conc">
            <button type="button" data-val="1" class="${cur.concurrency === 1 ? "active" : ""}">1 (Gentle)</button>
            <button type="button" data-val="2" class="${cur.concurrency === 2 ? "active" : ""}">2 (Balanced)</button>
            <button type="button" data-val="3" class="${cur.concurrency === 3 ? "active" : ""}">3 (Fast)</button>
          </div>
        </div>
      </div>

      <div class="ds3-toggles">
        ${switchHtml("playlistSubfolders", "Playlist & album subfolders", "Save tracks inside Downloads/<Playlist Name>/", cur.playlistSubfolders)}
        ${switchHtml("skipExisting", "Skip already downloaded songs", "Avoid re-downloading tracks already on disk", cur.skipExisting)}
        ${switchHtml("embedCover", "Embed album cover & ID3 tags", "Write title, artist, album, and front cover art into MP3", cur.embedCover)}
        ${switchHtml("registerLocalFiles", "Auto-register Spotify Local Files", "Keep download folders visible in Spotify Local Files", cur.registerLocalFiles)}
      </div>

      <div class="ds3-modal-foot">
        <div class="ds3-foot-left">
          <button type="button" class="ds3-btn" id="ds3-btn-openfolder">Open Folder</button>
          <button type="button" class="ds3-btn" id="ds3-btn-clearhist">Clear Cache</button>
        </div>
        <button type="button" class="ds3-btn primary" id="ds3-btn-save">Save Settings</button>
      </div>
    `;

    // Wire switches
    wrap.querySelectorAll(".ds3-toggle-row").forEach(row => {
      const key = row.dataset.toggle;
      const sw = row.querySelector(".ds3-switch");
      row.addEventListener("click", () => {
        const next = sw.getAttribute("aria-checked") !== "true";
        sw.setAttribute("aria-checked", next ? "true" : "false");
        cur[key] = next;
      });
    });

    // Wire concurrency segmented buttons
    wrap.querySelectorAll("#ds3-seg-conc button").forEach(b => {
      b.addEventListener("click", () => {
        wrap.querySelectorAll("#ds3-seg-conc button").forEach(x => x.classList.remove("active"));
        b.classList.add("active");
        cur.concurrency = Number(b.dataset.val) || 2;
      });
    });

    // Wire the offline Set Up call-to-action
    const setupBtn = wrap.querySelector("#ds3-st-setup");
    if (setupBtn) {
      setupBtn.addEventListener("click", () => {
        if (Spicetify.PopupModal && typeof Spicetify.PopupModal.hide === "function") {
          Spicetify.PopupModal.hide();
        }
        openSetupModal({ after: () => openSettingsModal() });
      });
    }

    // Wire Browse folder picker
    const pathInput = wrap.querySelector("#ds3-in-savedir");
    const browseBtn = wrap.querySelector("#ds3-btn-browse");
    browseBtn.addEventListener("click", async () => {
      browseBtn.disabled = true;
      browseBtn.textContent = "Opening…";
      try {
        const res = await apiGet("/choose-folder", 120000);
        if (res && !res.cancelled && res.path) {
          pathInput.value = res.path;
          cur.saveDir = res.path;
          settings.saveDir = res.path;
          serverTools.saveDir = res.path;
          await loadHistory();
          notify("Downloads folder updated");
        }
      } catch {
        notify("Could not open folder picker", true);
      } finally {
        browseBtn.disabled = !serverUp;
        browseBtn.textContent = "Browse…";
      }
    });

    wrap.querySelector("#ds3-btn-openfolder").addEventListener("click", () => {
      revealInFolder({ dir: pathInput.value.trim() || "" });
    });

    wrap.querySelector("#ds3-btn-clearhist").addEventListener("click", async () => {
      try {
        if (!serverUp) { showSetupToast(); return; }
        await apiPost("/clear-history", {}, 4000);
        downloadedFiles.clear();
        refreshAllRowButtons();
        notify("Download history cache cleared (MP3 files kept)");
      } catch { notify("Failed to clear history cache", true); }
    });

    wrap.querySelector("#ds3-btn-save").addEventListener("click", async () => {
      cur.quality = wrap.querySelector("#ds3-sel-quality").value;
      cur.filenameFormat = wrap.querySelector("#ds3-sel-format").value;
      cur.embedTags = cur.embedCover;
      if (serverUp && pathInput.value.trim()) {
        cur.saveDir = pathInput.value.trim();
      }
      const res = await pushSettingsToServer(cur);
      if (res.ok) notify("Download settings saved");
      else if (res.offline) notify("Saved locally (server offline — folder syncs once running)");
      else notify("Saved locally; server sync error: " + res.error, true);
      if (Spicetify.PopupModal && typeof Spicetify.PopupModal.hide === "function") {
        Spicetify.PopupModal.hide();
      }
    });

    if (Spicetify.PopupModal && typeof Spicetify.PopupModal.display === "function") {
      Spicetify.PopupModal.display({
        title: "Download Song — Settings",
        content: wrap,
        isLarge: true,
      });
    } else {
      notify("Spicetify PopupModal unavailable", true);
    }
  }

  function registerProfileMenu() {
    if (window.__ds3ProfileMenu) return;
    try {
      if (Spicetify.Menu && Spicetify.Menu.Item) {
        new Spicetify.Menu.Item(
          "Download Settings",
          false,
          openSettingsModal,
          ICON_SETTINGS
        ).register();
        window.__ds3ProfileMenu = true;
      }
    } catch (e) {
      console.error("[download-song] profile menu registration failed", e);
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Row buttons & Collection page button
  // ───────────────────────────────────────────────────────────────────────────
  function rowUri(row) {
    const targets = [row.firstElementChild, row].filter(Boolean);
    for (const el of targets) {
      const key = Object.keys(el).find(k => k.startsWith("__reactFiber$"));
      if (!key) continue;
      let node = el[key];
      for (let d = 0; d < 12 && node; d++) {
        const p = node.memoizedProps;
        if (p && typeof p.uri === "string" && isTrackUri(p.uri)) return p.uri;
        node = node.return;
      }
    }
    return row.dataset.dsUri || null;
  }

  function createRowButton(uri) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ds3-row-btn";
    btn.dataset.dsUri = uri;
    btn.title = "Download as MP3";
    btn.setAttribute("aria-label", "Download");
    btn.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      enqueue(uri);
    });
    applyButtonVisual(btn, uri);
    return btn;
  }

  function applyButtonVisual(btn, uri) {
    const id = trackId(uri);
    btn.classList.remove("is-busy", "is-done");
    if (busyUris.has(uri)) {
      btn.classList.add("is-busy");
      btn.innerHTML = ICON_SPIN;
      btn.title = "Downloading...";
    } else if (downloadedFiles.has(id)) {
      btn.classList.add("is-done");
      btn.innerHTML = ICON_CHECK;
      btn.title = "Downloaded (click for Open / Re-download)";
    } else {
      btn.innerHTML = ICON_DL;
      btn.title = "Download as MP3";
    }
  }

  function setRowState(uri) {
    document.querySelectorAll(`.ds3-row-btn[data-ds-uri="${CSS.escape(uri)}"]`)
      .forEach(btn => applyButtonVisual(btn, uri));
  }
  function refreshRowsForUri(uri) { setRowState(uri); }
  function refreshAllRowButtons() {
    document.querySelectorAll(".ds3-row-btn").forEach(btn => applyButtonVisual(btn, btn.dataset.dsUri));
  }

  function decorateRow(row) {
    if (!row || !row.closest("main")) return;
    if (row.querySelector(".ds3-row-btn")) return;
    const cls = row.className || "";
    if (typeof cls === "string" && (cls.includes("trackListHeaderRow") || cls.includes("HeaderRow"))) return;

    const uri = rowUri(row);
    if (!uri) return;
    row.dataset.dsUri = uri;

    const endSection = row.querySelector(".main-trackList-rowSectionEnd");
    const mainContent = row.querySelector(".main-trackList-rowMainContent");
    if (!endSection && !mainContent) return;

    const btn = createRowButton(uri);
    if (endSection) {
      const dur = endSection.querySelector(".main-trackList-duration");
      if (dur) endSection.insertBefore(btn, dur); else endSection.appendChild(btn);
    } else {
      mainContent.appendChild(btn);
    }
  }

  function currentPageCollectionUri() {
    const path = (Spicetify.Platform && Spicetify.Platform.History &&
      Spicetify.Platform.History.location && Spicetify.Platform.History.location.pathname) || "";
    const pl = /^\/playlist\/([A-Za-z0-9]{22})/.exec(path);
    if (pl) return `spotify:playlist:${pl[1]}`;
    const alb = /^\/album\/([A-Za-z0-9]{22})/.exec(path);
    if (alb) return `spotify:album:${alb[1]}`;
    return null;
  }

  function ensureCollectionActionButton() {
    const uri = currentPageCollectionUri();
    const actionBar = document.querySelector(".main-actionBar-ActionBarRow");
    if (!uri || !actionBar) return;

    // Spotify's own Download button occupies the spot users expect. Hide it and
    // put the MP3 button in exactly that place instead of adding a second
    // download control after the "more" menu.
    const nativeDownload = actionBar.querySelector(
      'button[aria-label="Download"]:not(.ds3-collection-btn)'
    );
    if (nativeDownload && nativeDownload.style.display !== "none") {
      nativeDownload.style.display = "none";
    }

    const existing = actionBar.querySelector(".ds3-collection-btn");
    if (existing && existing.dataset.dsUri === uri) return;
    if (existing) existing.remove();

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ds3-collection-btn";
    btn.dataset.dsUri = uri;
    btn.innerHTML = ICON_DL;
    btn.title = isPlaylistUri(uri)
      ? "Download Playlist as MP3"
      : "Download Album as MP3";
    btn.setAttribute("aria-label", "Download");
    btn.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      enqueueCollection(uri);
    });

    if (nativeDownload && nativeDownload.parentElement) {
      nativeDownload.parentElement.insertBefore(btn, nativeDownload);
    } else {
      const more = actionBar.querySelector('[data-testid="more-button"], button[aria-label*="More options" i], button[aria-haspopup="menu"]');
      if (more && more.parentElement) {
        more.parentElement.insertBefore(btn, more.nextSibling);
      } else {
        actionBar.appendChild(btn);
      }
    }
  }

  const scanRows = debounce(() => {
    document.querySelectorAll('main [role="row"]').forEach(decorateRow);
    ensureCollectionActionButton();
    if (!document.getElementById("ds3-player-btn")) addPlayerButton();
  }, 120);

  function isIgnoredMutationTarget(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || typeof el.closest !== "function") return false;
    return Boolean(el.closest('[data-testid="playback-position"], .pu-mirror-pos, .ds3-row-btn, .ds3-collection-btn, #ds3-player-btn, #ds3-toasts'));
  }

  function startRowObserver() {
    new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (!isIgnoredMutationTarget(m.target)) {
          scanRows();
          return;
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
    [300, 900, 1800].forEach(t => setTimeout(scanRows, t));
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Player bar button
  // ───────────────────────────────────────────────────────────────────────────
  function getActiveTrackUri() {
    if (document.body && document.body.classList.contains("pu-active-bar")) {
      const puEl =
        document.querySelector(".pu-mirror-left[data-pu-uri]") ||
        document.querySelector(".pu-queue-nowplaying[data-pu-uri]") ||
        document.querySelector('[data-pu-active-row="true"][data-pu-uri]');
      const puUri = puEl && (puEl.dataset.puUri || puEl.getAttribute("data-pu-uri"));
      if (isTrackUri(puUri)) return puUri;
    }
    return (
      Spicetify.Player &&
      Spicetify.Player.data &&
      Spicetify.Player.data.item &&
      Spicetify.Player.data.item.uri
    ) || "";
  }

  function updatePlayerDot() {
    const btn = document.getElementById("ds3-player-btn");
    if (!btn) return;
    btn.classList.toggle("server-up", serverUp);
    btn.title = serverUp
      ? `Download current song as MP3 (server v${serverTools.version || "?"} on port ${serverPort})`
      : "Download Song - helper not set up (click to set up)";
  }

  function addPlayerButton() {
    if (document.getElementById("ds3-player-btn")) { updatePlayerDot(); return; }
    const controls =
      document.querySelector(".main-nowPlayingBar-right .main-nowPlayingBar-extraControls") ||
      document.querySelector("[data-testid='now-playing-bar'] [class*='extraControls']") ||
      document.querySelector(".main-nowPlayingBar-right") ||
      document.querySelector(".player-controls__right");
    if (!controls) { setTimeout(addPlayerButton, 1500); return; }

    const btn = document.createElement("button");
    btn.id = "ds3-player-btn";
    btn.innerHTML = ICON_DL;
    btn.setAttribute("aria-label", "Download");
    btn.title = "Download current song as MP3";
    btn.addEventListener("click", async () => {
      if (!serverUp) await refreshServerState();
      if (!serverUp) {
        openSetupModal({
          after: () => {
            const restored = getActiveTrackUri();
            if (restored) enqueue(restored);
          },
        });
        return;
      }
      const uri = getActiveTrackUri();
      if (!uri) { notify("Nothing is playing", true); return; }
      enqueue(uri);
    });
    const firstControl = controls.querySelector("button, [data-testid], span");
    if (firstControl && firstControl.parentElement === controls) {
      controls.insertBefore(btn, firstControl);
    } else {
      controls.prepend(btn);
    }
    updatePlayerDot();
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Clean Context Menu (1 action for tracks, 1 action for playlists/albums)
  // ───────────────────────────────────────────────────────────────────────────
  function onlyTracks(uris) {
    return Array.isArray(uris) && uris.length > 0 && uris.every(isTrackUri);
  }
  function isPlaylistSelection(uris) {
    return Array.isArray(uris) && uris.length === 1 && isPlaylistUri(uris[0]);
  }
  function isAlbumSelection(uris) {
    return Array.isArray(uris) && uris.length === 1 && isAlbumUri(uris[0]);
  }

  function registerContextMenu() {
    if (window.__ds3ContextMenu) return;
    try {
      new Spicetify.ContextMenu.Item(
        "Download Song",
        (uris) => uris.slice(0, MAX_SELECTION).forEach(u => enqueue(u)),
        onlyTracks,
        CTX_DL
      ).register();

      new Spicetify.ContextMenu.Item(
        "Download Playlist",
        (uris) => { if (uris[0]) enqueueCollection(uris[0]); },
        isPlaylistSelection,
        CTX_DL
      ).register();

      new Spicetify.ContextMenu.Item(
        "Download Album",
        (uris) => { if (uris[0]) enqueueCollection(uris[0]); },
        isAlbumSelection,
        CTX_DL
      ).register();

      window.__ds3ContextMenu = true;
    } catch (e) {
      console.error("[download-song] context menu registration failed", e);
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Init
  // ───────────────────────────────────────────────────────────────────────────
  function init() {
    injectStyles();
    registerContextMenu();
    registerProfileMenu();
    addPlayerButton();
    startRowObserver();

    if (Spicetify.Player && typeof Spicetify.Player.addEventListener === "function") {
      Spicetify.Player.addEventListener("songchange", () => {
        if (!document.getElementById("ds3-player-btn")) addPlayerButton();
        else updatePlayerDot();
      });
    }

    (async () => {
      const up = await refreshServerState();
      if (up) {
        await ensureSetup();
        await syncSettingsWithServer();
        await loadHistory();
      } else if (!warnedServerDown) {
        warnedServerDown = true;
        showSetupToast();
      }
    })();

    // Recover automatically when the server starts late or restarts.
    setInterval(async () => {
      const wasUp = serverUp;
      const up = await refreshServerState();
      if (up && !wasUp) {
        warnedServerDown = false;
        hideToast("setup");
        await ensureSetup();
        await syncSettingsWithServer();
        await loadHistory();
      }
    }, 20000);

    setInterval(() => { if (serverUp) loadHistory(); }, 90000);

    window[GUARD] = true;
    console.log(`[download-song] v${VERSION} loaded`);
  }

  if (window.Spicetify && Spicetify.Ready && typeof Spicetify.Ready.then === "function") {
    Spicetify.Ready.then(init);
  } else {
    init();
  }
})();
