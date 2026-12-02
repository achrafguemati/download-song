// NAME: Download Song
// AUTHOR: achrafguemati
// VERSION: 2.2.0
// DESCRIPTION: Download any Spotify track as a real MP3 into Local Files. Buttons on
// search-result rows, a right-click context menu, and a player-bar button. Finds the
// best YouTube match, then hands the videoId to a local helper that streams through
// Invidious and converts with ffmpeg. Zero API keys, automatic server discovery.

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
  // Config
  // ───────────────────────────────────────────────────────────────────────────
  const VERSION = "2.2.0";
  const SERVER_PORTS = [7879, 7880, 7881, 7882, 7883];
  const SERVER_HOSTS = ["127.0.0.1", "localhost"];
  const MAX_PARALLEL = 3;
  const POLL_MS = 700;
  const JOB_TIMEOUT_MS = 8 * 60 * 1000;
  const MAX_SELECTION = 50;

  const QUALITY_KEY = "download-song:quality";
  const QUALITY_LABELS = {
    v0: "Best (V0 ~245 kbps)",
    "320": "320 kbps",
    "256": "256 kbps",
    "192": "192 kbps",
    "128": "128 kbps",
  };

  const TRACK_URI_RE = /^spotify:track:([A-Za-z0-9]{22})$/;
  const TRACK_DEFS = ["getTrack", "queryTrack", "fetchTrack", "track"];

  // Search backends (search only — streaming happens on the server).
  const PIPED_INSTANCES = [
    "https://api.piped.private.coffee",
    "https://pipedapi.ducks.party",
  ];
  const INVIDIOUS_INSTANCES = [
    "https://yt.chocolatemoo53.com",
  ];

  const POSITIVE_MARKERS = [
    "official audio", "audio officiel", "official music video", "official video",
    "clip officiel", "video officiel", "officiel", "official lyric", "lyrics",
    "paroles", "videoclip", "video clip", "music video", "vevo", "topic",
  ];
  const PENALTY_MARKERS = [
    "cover", "karaoke", "instrumental", "nightcore", "slowed", "reverb",
    "sped up", "8d audio", "reaction", "review", "tutorial", "piano", "guitar",
    "violin", "drum", "remix", "bootleg", "mashup", "medley", "best of",
    "album complet", "full album", "live", "en live", "concert", "festival",
    "extrait", "teaser", "trailer", "snippet", "ringtone", "shorts", "#shorts",
  ];

  // ───────────────────────────────────────────────────────────────────────────
  // State
  // ───────────────────────────────────────────────────────────────────────────
  const metadataCache = new Map();
  const ytMatchCache = new Map();
  const downloadedSet = new Set();   // spotify track ids present in Local Files
  const busyUris = new Set();        // uris currently downloading
  const queue = [];                  // pending uris

  let running = 0;
  let serverBase = null;
  let serverPort = null;
  let serverUp = false;
  let serverTools = {};
  let setupDone = false;
  let setupNotified = false;
  let warnedServerDown = false;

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
  function isTrackUri(uri) {
    return typeof uri === "string" && TRACK_URI_RE.test(uri);
  }
  function normalizeText(str) {
    return String(str || "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[\[\(][^\]\)]*(?:feat|ft|with|official|audio|video|remaster|version|clean|explicit)[^\]\)]*[\]\)]/gi, " ")
      .replace(/[^a-z0-9\u0600-\u06ff\u0400-\u04ff]+/gi, " ")
      .replace(/\s+/g, " ").trim();
  }
  function cleanTitleForQuery(title) {
    return String(title || "")
      .replace(/\s*[\[\(](?:feat\.?|ft\.?|with)\s+[^\]\)]+[\]\)]/gi, "")
      .replace(/\s+-\s+(?:remaster(?:ed)?|single version|album version|explicit|clean).*$/i, "")
      .replace(/\s+/g, " ").trim();
  }
  function extractYouTubeId(urlOrId) {
    if (!urlOrId) return null;
    if (/^[A-Za-z0-9_-]{11}$/.test(urlOrId)) return urlOrId;
    const m = String(urlOrId).match(/(?:v=|\/embed\/|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  }
  function debounce(fn, ms) {
    let t = null;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }

  function getQuality() {
    try {
      const q = Spicetify.LocalStorage && Spicetify.LocalStorage.get(QUALITY_KEY);
      return QUALITY_LABELS[q] ? q : "v0";
    } catch { return "v0"; }
  }
  function setQuality(q) {
    try {
      if (Spicetify.LocalStorage) Spicetify.LocalStorage.set(QUALITY_KEY, q);
    } catch {}
    notify("Download quality: " + (QUALITY_LABELS[q] || q));
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Styles
  // ───────────────────────────────────────────────────────────────────────────
  function injectStyles() {
    if (document.getElementById("ds3-styles")) return;
    const s = document.createElement("style");
    s.id = "ds3-styles";
    s.textContent = `
      .ds3-row-btn {
        display: inline-flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; border: none; border-radius: 50%;
        background: transparent; color: var(--spice-subtext, #b3b3b3);
        cursor: pointer; opacity: 0; flex-shrink: 0; margin-left: 4px; padding: 0;
        transition: opacity .12s ease, color .12s ease, background .12s ease, transform .08s ease;
      }
      [role="row"]:hover .ds3-row-btn, .ds3-row-btn.is-busy, .ds3-row-btn.is-done {
        opacity: 1;
      }
      .ds3-row-btn:hover { color: var(--spice-button, #1ed760); background: rgba(30,215,96,.12); transform: scale(1.12); }
      .ds3-row-btn:active { transform: scale(.95); }
      .ds3-row-btn.is-busy { color: var(--spice-button, #1ed760); pointer-events: none; }
      .ds3-row-btn.is-busy svg { animation: ds3-spin 1s linear infinite; }
      .ds3-row-btn.is-done { color: #1ed760; cursor: default; }
      @keyframes ds3-spin { from { transform: rotate(0); } to { transform: rotate(360deg); } }

      #ds3-player-btn {
        position: relative; background: none; border: none; cursor: pointer;
        color: var(--spice-subtext, #aaa); padding: 8px; display: flex;
        align-items: center; justify-content: center; border-radius: 50%;
        transition: color .15s, transform .1s;
      }
      #ds3-player-btn:hover { color: var(--spice-button, #1db954); transform: scale(1.08); }
      #ds3-player-btn:active { transform: scale(.95); }
      #ds3-player-btn.is-busy svg { animation: ds3-spin 1s linear infinite; }
      #ds3-player-btn::after {
        content: ""; position: absolute; top: 5px; right: 5px;
        width: 6px; height: 6px; border-radius: 50%;
        background: #b3261e; box-shadow: 0 0 0 2px var(--spice-player, #121212);
        transition: background .2s;
      }
      #ds3-player-btn.server-up::after { background: #1ed760; }

      #ds3-toasts {
        position: fixed; right: 20px; bottom: 100px; z-index: 99999;
        display: flex; flex-direction: column; gap: 10px; pointer-events: none;
        max-width: 360px;
      }
      .ds3-toast {
        pointer-events: auto; background: #1f1f1f; color: #fff;
        border-radius: 10px; padding: 12px 14px; width: 340px;
        box-shadow: 0 8px 28px rgba(0,0,0,.55); border: 1px solid rgba(255,255,255,.08);
        animation: ds3-in .22s ease; font-family: var(--font-family, sans-serif);
      }
      @keyframes ds3-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
      .ds3-toast-head { display: flex; align-items: center; gap: 10px; }
      .ds3-toast-ic { width: 22px; height: 22px; flex-shrink: 0; color: #1ed760; display: flex; align-items: center; justify-content: center; }
      .ds3-toast-ic.is-busy svg { animation: ds3-spin 1s linear infinite; }
      .ds3-toast-ic.is-error { color: #f15e6c; }
      .ds3-toast-txt { min-width: 0; flex: 1; }
      .ds3-toast-title { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .ds3-toast-sub { font-size: 11.5px; color: #b3b3b3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
      .ds3-toast-bar { height: 3px; border-radius: 2px; background: rgba(255,255,255,.12); margin-top: 10px; overflow: hidden; }
      .ds3-toast-fill { height: 100%; width: 0%; background: #1ed760; border-radius: 2px; transition: width .3s ease; }
      .ds3-toast.is-error .ds3-toast-fill { background: #f15e6c; }
      .ds3-toast.is-done .ds3-toast-fill { background: #1ed760; }
      .ds3-toast-action {
        margin-top: 9px; display: inline-block; font-size: 12px; font-weight: 700;
        color: #1ed760; cursor: pointer; background: none; border: none; padding: 0;
        letter-spacing: .2px;
      }
      .ds3-toast-action:hover { text-decoration: underline; }
    `;
    document.head.appendChild(s);
  }

  const ICON_DL = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>`;
  const ICON_SPIN = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 4V2A10 10 0 0 0 2 12h2a8 8 0 0 1 8-8z"/></svg>`;
  const ICON_CHECK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="#1ed760"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>`;
  const ICON_ERR = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 1 21h22L12 2zm1 15h-2v-2h2v2zm0-4h-2V9h2v4z"/></svg>`;

  const CTX_DL = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>`;
  const CTX_REDL = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M17.65 6.35A8 8 0 1 0 19.73 14h-2.08A6 6 0 1 1 12 6a5.9 5.9 0 0 1 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>`;
  const CTX_FOLDER = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>`;
  const CTX_QUALITY = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z"/></svg>`;

  // ───────────────────────────────────────────────────────────────────────────
  // Toasts
  // ───────────────────────────────────────────────────────────────────────────
  function toastRoot() {
    let r = document.getElementById("ds3-toasts");
    if (!r) { r = document.createElement("div"); r.id = "ds3-toasts"; document.body.appendChild(r); }
    return r;
  }
  function showToast(id, title, sub, opts = {}) {
    let el = document.getElementById("ds3-toast-" + id);
    if (!el) {
      el = document.createElement("div");
      el.className = "ds3-toast";
      el.id = "ds3-toast-" + id;
      el.innerHTML =
        `<div class="ds3-toast-head">
           <div class="ds3-toast-ic"></div>
           <div class="ds3-toast-txt">
             <div class="ds3-toast-title"></div>
             <div class="ds3-toast-sub"></div>
           </div>
         </div>
         <div class="ds3-toast-bar"><div class="ds3-toast-fill"></div></div>
         <button class="ds3-toast-action" type="button" style="display:none"></button>`;
      toastRoot().appendChild(el);
    }
    el.querySelector(".ds3-toast-title").textContent = title;
    el.querySelector(".ds3-toast-sub").textContent = sub || "";
    const ic = el.querySelector(".ds3-toast-ic");
    ic.classList.toggle("is-busy", !!opts.busy);
    ic.classList.toggle("is-error", !!opts.error);
    ic.innerHTML = opts.error ? ICON_ERR : (opts.busy ? ICON_SPIN : ICON_CHECK);
    el.classList.toggle("is-error", !!opts.error);
    el.classList.toggle("is-done", !!opts.done);
    const fill = el.querySelector(".ds3-toast-fill");
    fill.style.width = Math.max(0, Math.min(100, opts.progress ?? 0)) + "%";

    const act = el.querySelector(".ds3-toast-action");
    if (opts.actionLabel && opts.onAction) {
      act.style.display = "inline-block";
      act.textContent = opts.actionLabel;
      act.onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        hideToast(id);
        try { opts.onAction(); } catch (err) { console.error("[download-song]", err); }
      };
    } else {
      act.style.display = "none";
      act.onclick = null;
    }

    if (opts.autoHide) setTimeout(() => hideToast(id), opts.autoHide);
    return el;
  }
  function hideToast(id) {
    const el = document.getElementById("ds3-toast-" + id);
    if (el) { el.style.opacity = "0"; el.style.transform = "translateY(8px)"; setTimeout(() => el.remove(), 220); }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Server client (auto-discovery across ports + hosts)
  // ───────────────────────────────────────────────────────────────────────────
  async function fetchJson(url, timeoutMs) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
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

  async function pollJob(jobId, onUpdate) {
    const deadline = Date.now() + JOB_TIMEOUT_MS;
    while (Date.now() < deadline) {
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
        downloadedSet.clear();
        for (const it of d.items) {
          if (it.spotify_id && it.exists !== false) downloadedSet.add(it.spotify_id);
        }
        refreshAllRowButtons();
      }
    } catch {}
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Track metadata (GraphQL)
  // ───────────────────────────────────────────────────────────────────────────
  function extractArtists(t) {
    const out = [], seen = new Set();
    const push = (a) => {
      const name = a && ((a.profile && a.profile.name) || a.name);
      if (name && !seen.has(name)) { seen.add(name); out.push({ name, uri: a.uri || "" }); }
    };
    for (const arr of [t && t.artists && t.artists.items,
                       t && t.firstArtist && t.firstArtist.items,
                       t && t.otherArtists && t.otherArtists.items]) {
      if (Array.isArray(arr)) for (const a of arr) push(a);
    }
    return out;
  }
  function extractCover(t) {
    const src = (t && t.albumOfTrack && t.albumOfTrack.coverArt && t.albumOfTrack.coverArt.sources) ||
                (t && t.visualIdentity && t.visualIdentity.squareCoverImage &&
                 t.visualIdentity.squareCoverImage.image &&
                 t.visualIdentity.squareCoverImage.image.data &&
                 t.visualIdentity.squareCoverImage.image.data.sources) || [];
    return (src[0] && src[0].url) || "";
  }

  // Read title/artists/cover from the rendered row (last resort).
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
      cover: (img && (img.currentSrc || img.src)) || "",
    };
  }

  async function getMetadata(uri) {
    const cached = metadataCache.get(uri) || {};
    const defs = Spicetify.GraphQL && Spicetify.GraphQL.Definitions;
    const loader = Spicetify.Platform && Spicetify.Platform.GraphQLLoader;

    const cur = Spicetify.Player && Spicetify.Player.data && Spicetify.Player.data.item;
    if (cur && cur.uri === uri && cur.name) {
      const artists = (cur.artists || []).map(a => a && a.name).filter(Boolean);
      const durMs = (cur.duration && cur.duration.milliseconds) || cur.duration_ms || 0;
      const merged = {
        uri, name: cur.name, artists,
        album: (cur.album && cur.album.name) || cached.album || "",
        cover: (cur.album && cur.album.images && cur.album.images[0] && cur.album.images[0].url) || cached.cover || "",
        durationMs: durMs || cached.durationMs || 0,
      };
      metadataCache.set(uri, merged);
      return merged;
    }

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
            cover: extractCover(t) || cached.cover || "",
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
          const merged = { uri, name: t.name, artists: cached.artists || [], album: cached.album || "", cover: cached.cover || "", durationMs: cached.durationMs || 0 };
          metadataCache.set(uri, merged);
          return merged;
        }
      } catch {}
    }

    const dom = domMeta(uri);
    if (dom && dom.name) {
      const merged = { uri, name: dom.name, artists: dom.artists, album: cached.album || "", cover: dom.cover || cached.cover || "", durationMs: cached.durationMs || 0 };
      metadataCache.set(uri, merged);
      return merged;
    }

    return { uri, name: cached.name || "", artists: cached.artists || [], album: cached.album || "", cover: cached.cover || "", durationMs: cached.durationMs || 0 };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // YouTube best match (same scoring engine as Play Unavailable)
  // ───────────────────────────────────────────────────────────────────────────
  async function searchPiped(base, q) {
    const d = await fetchJson(`${base}/search?q=${encodeURIComponent(q)}&filter=videos`, 3600);
    return (Array.isArray(d.items) ? d.items : []).map(it => {
      const id = extractYouTubeId(it.url); if (!id) return null;
      return { videoId: id, title: it.title || "", channel: it.uploaderName || "", verified: !!it.uploaderVerified, duration: Number(it.duration) || 0, views: Number(it.views) || 0 };
    }).filter(Boolean);
  }
  async function searchInvidious(base, q) {
    const d = await fetchJson(`${base}/api/v1/search?q=${encodeURIComponent(q)}&type=video`, 3600);
    return (Array.isArray(d) ? d : []).map(it => {
      const id = extractYouTubeId(it.videoId); if (!id) return null;
      return { videoId: id, title: it.title || "", channel: it.author || "", verified: !!it.authorVerified, duration: Number(it.lengthSeconds) || 0, views: Number(it.viewCount) || 0 };
    }).filter(Boolean);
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
    if (target) {
      if (nt === target) score += 80;
      else if (nt.includes(target) || (spT.length >= 4 && spC.includes(spT))) score += 65;
      else {
        const words = target.split(" ").filter(w => w.length >= 2);
        const hits = words.filter(w => nt.includes(w) || spC.includes(w)).length;
        if (words.length) score += Math.round((hits / words.length) * 45);
        if (hits === 0) { score -= 260; titleMatched = false; }
      }
    }
    if (primary) {
      if (nc === primary || nc === primary + "vevo" || nc === primary + " topic") score += 105;
      else if (nc.includes(primary)) score += c.verified ? 85 : 55;
      else if (nt.includes(primary)) score += 32; else score -= 35;
    }
    for (const extra of artists.slice(1, 3)) if (combined.includes(extra)) score += 12;
    if (c.verified) score += 28;
    if (/- topic$/i.test(c.channel)) score += 60; else if (/\bvevo\b/i.test(c.channel)) score += 40;
    for (const m of POSITIVE_MARKERS) {
      if (nt.includes(m) || nc.includes(m)) {
        if (m.includes("official audio") || m.includes("audio officiel")) score += 48;
        else if (m.includes("official") || m.includes("officiel")) score += 24; else score += 10;
        break;
      }
    }
    for (const bad of PENALTY_MARKERS) if (!target.includes(bad) && nt.includes(bad)) score -= 85;
    if (durSec > 0 && c.duration > 0) {
      const diff = Math.abs(c.duration - durSec);
      if (diff <= 3) score += 50; else if (diff <= 8) score += 35;
      else if (diff <= 18) score += 18; else if (diff <= 40) score += 4; else if (diff > 90) score -= 55;
    }
    if (c.views > 0) score += Math.min(14, Math.round(Math.log10(c.views + 1) * 2.2));
    c._titleMatched = titleMatched;
    return score;
  }

  async function findBestMatch(meta) {
    if (!meta.name) return null;
    if (ytMatchCache.has(meta.uri)) return ytMatchCache.get(meta.uri);

    const cleanTitle = cleanTitleForQuery(meta.name);
    const artistsText = (meta.artists || []).slice(0, 2).join(" ");
    const rawQuery = `${artistsText} ${cleanTitle}`.replace(/\s+/g, " ").trim();
    if (!rawQuery) return null;
    const asciiQuery = rawQuery.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

    const runSearch = async (q) => Promise.any([
      ...PIPED_INSTANCES.map(u => () => searchPiped(u, q)),
      ...INVIDIOUS_INSTANCES.map(u => () => searchInvidious(u, q)),
    ].map(async (fn) => { const list = await fn(); if (!list || !list.length) throw new Error("empty"); return list; }));

    const byId = new Map();
    try {
      const winner = await (asciiQuery !== rawQuery
        ? Promise.any([runSearch(rawQuery), runSearch(asciiQuery)])
        : runSearch(rawQuery));
      for (const it of winner || []) if (!byId.has(it.videoId)) byId.set(it.videoId, it);
    } catch {}

    const ranked = Array.from(byId.values())
      .map(c => { c.score = scoreCandidate(c, meta); return c; })
      .sort((a, b) => b.score - a.score);
    const matched = ranked.filter(c => c._titleMatched !== false);
    const best = (matched.length ? matched : ranked)[0] || null;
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
    if (msg === "SERVER_OFFLINE") return 'Server offline - run "install.bat" once';
    if (/ffmpeg/i.test(msg)) return "ffmpeg missing - winget install Gyan.FFmpeg";
    if (/timed out/i.test(msg)) return "Timed out - check your connection and retry";
    if (/All download methods failed/i.test(msg)) return "All sources failed - retry in a moment";
    if (/Could not read track/i.test(msg)) return "Could not read this track's metadata";
    return msg.slice(0, 90);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Download orchestration
  // ───────────────────────────────────────────────────────────────────────────
  function enqueue(uri, force = false) {
    if (!isTrackUri(uri)) return;
    const id = trackId(uri);

    if (busyUris.has(uri)) { notify("Already downloading this track..."); return; }
    if (!force && downloadedSet.has(id)) {
      showToast("d" + id, "Already in Local Files", "Use Re-download to replace it", {
        done: true, progress: 100, autoHide: 7000,
        actionLabel: "Re-download",
        onAction: () => enqueue(uri, true),
      });
      return;
    }
    if (queue.some(q => q.uri === uri)) return;
    queue.push({ uri, force });
    processQueue();
  }

  function processQueue() {
    while (running < MAX_PARALLEL && queue.length) {
      const job = queue.shift();
      running++;
      runDownload(job.uri, job.force)
        .catch(e => console.error("[download-song] job failed", e))
        .finally(() => { running--; processQueue(); });
    }
  }

  async function runDownload(uri, force) {
    const id = trackId(uri);
    busyUris.add(uri);
    setRowState(uri);
    const toastId = "d" + id;
    showToast(toastId, "Preparing download...", "", { busy: true, progress: 3 });

    let lastErr = null;
    let done = false;

    for (let attempt = 0; attempt < 2 && !done; attempt++) {
      try {
        if (!serverUp) await refreshServerState();
        if (!serverUp) throw new Error("SERVER_OFFLINE");
        await ensureSetup();
        if (serverTools && serverTools.ffmpeg === false) throw new Error("ffmpeg missing on server");

        const meta = await getMetadata(uri);
        if (!meta.name) throw new Error("Could not read track metadata");

        showToast(toastId, meta.name, "Finding best YouTube match...", { busy: true, progress: 8 });
        const match = await findBestMatch(meta);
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
          quality: getQuality(),
          force: force ? "1" : "",
        });

        const job = await pollJob(jobId, (j) => {
          const p = Math.max(5, Math.min(99, j.progress || 5));
          showToast(toastId, j.skipped ? "Already in Local Files" : title,
            j.message || "Working...", { busy: j.status !== "done", progress: p });
        });

        downloadedSet.add(id);
        refreshRowsForUri(uri);
        showToast(toastId, title, job.skipped ? "Already downloaded" : "Saved to Spotify Local Files",
          { done: true, progress: 100, autoHide: 4500 });
        notify("Downloaded: " + title);
        done = true;
      } catch (e) {
        lastErr = e;
        if (attempt === 0 && isTransient(e)) {
          showToast(toastId, "Retrying...", "Connection hiccup", { busy: true, progress: 4 });
          await sleep(1600);
          continue;
        }
        break;
      }
    }

    if (!done) {
      const msg = friendlyError(lastErr);
      showToast(toastId, "Download failed", msg, {
        error: true, autoHide: 10000,
        actionLabel: "Retry",
        onAction: () => enqueue(uri, true),
      });
      notify("Download failed: " + msg, true);
      console.error("[download-song] error", lastErr);
    }

    busyUris.delete(uri);
    setRowState(uri);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Row buttons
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
    } else if (downloadedSet.has(id)) {
      btn.classList.add("is-done");
      btn.innerHTML = ICON_CHECK;
      btn.title = "Already in Local Files";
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

  const scanRows = debounce(() => {
    document.querySelectorAll('main [role="row"]').forEach(decorateRow);
    if (!document.getElementById("ds3-player-btn")) addPlayerButton();
  }, 120);

  function isIgnoredMutationTarget(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || typeof el.closest !== "function") return false;
    return Boolean(el.closest('[data-testid="playback-position"], .pu-mirror-pos, .ds3-row-btn, #ds3-player-btn'));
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
      : "Download current song - server offline (run install.bat once)";
  }

  function addPlayerButton() {
    if (document.getElementById("ds3-player-btn")) { updatePlayerDot(); return; }
    const controls =
      document.querySelector(".main-nowPlayingBar-right") ||
      document.querySelector("[data-testid='now-playing-bar'] [class*='extraControls']") ||
      document.querySelector(".player-controls__right");
    if (!controls) { setTimeout(addPlayerButton, 1500); return; }

    const btn = document.createElement("button");
    btn.id = "ds3-player-btn";
    btn.innerHTML = ICON_DL;
    btn.title = "Download current song as MP3";
    btn.addEventListener("click", () => {
      const uri = getActiveTrackUri();
      if (!uri) { notify("Nothing is playing", true); return; }
      enqueue(uri);
    });
    controls.prepend(btn);
    updatePlayerDot();
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Context menu
  // ───────────────────────────────────────────────────────────────────────────
  function onlyTracks(uris) {
    return uris.length > 0 && uris.every(isTrackUri);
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
        "Download Song (re-download)",
        (uris) => uris.slice(0, MAX_SELECTION).forEach(u => enqueue(u, true)),
        onlyTracks,
        CTX_REDL
      ).register();

      // Quality submenu (guarded - older Spicetify builds may not expose SubMenu).
      if (Spicetify.ContextMenu.SubMenu) {
        const items = Object.keys(QUALITY_LABELS).map(q =>
          new Spicetify.ContextMenu.Item(
            QUALITY_LABELS[q],
            () => setQuality(q),
            () => true,
            CTX_QUALITY
          )
        );
        new Spicetify.ContextMenu.SubMenu("Download quality", items, () => true).register();
      }

      new Spicetify.ContextMenu.Item(
        "Open Downloads Folder",
        async () => {
          try {
            if (!serverUp) await refreshServerState();
            if (!serverUp) { notify("Server offline - run install.bat once", true); return; }
            await apiGet("/reveal", 4000);
          } catch { notify("Could not open the downloads folder", true); }
        },
        () => true,
        CTX_FOLDER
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
        ensureSetup();
        loadHistory();
      } else if (!warnedServerDown) {
        warnedServerDown = true;
        notify('Download Song: run "install.bat" once to enable downloads');
      }
    })();

    // Recover automatically when the server starts late or restarts.
    setInterval(async () => {
      const wasUp = serverUp;
      const up = await refreshServerState();
      if (up && !wasUp) {
        warnedServerDown = false;
        ensureSetup();
        loadHistory();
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
