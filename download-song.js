// NAME: Download Song
// AUTHOR: achrafguemati
// VERSION: 2.0.0
// DESCRIPTION: Download any Spotify song as a real MP3 — buttons on search result rows, a
// right-click context-menu entry, and a player-bar button. Finds the best YouTube match with
// the same engine as "Play Unavailable"/"Open in YouTube", then hands the exact videoId to a
// tiny local server that streams through Invidious and converts with ffmpeg into Spotify
// Local Files. Zero API keys. Graceful web/yt-dlp fallback on the server.

(function DownloadSong() {
  "use strict";

  const GUARD = "__downloadSongV2";
  if (window[GUARD]) return;

  if (!Spicetify || !Spicetify.ContextMenu || !Spicetify.Player ||
      !(Spicetify.Platform && Spicetify.Platform.GraphQLLoader)) {
    setTimeout(DownloadSong, 200);
    return;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Config
  // ───────────────────────────────────────────────────────────────────────────
  const VERSION = "2.0.2";
  const SERVER = "http://localhost:7879";
  const MAX_PARALLEL = 3;
  const POLL_MS = 700;
  const JOB_TIMEOUT_MS = 5 * 60 * 1000;

  const TRACK_URI_RE = /^spotify:track:([A-Za-z0-9]{22})$/;
  const TRACK_DEFS = ["getTrack", "queryTrack", "fetchTrack", "track"];
  const SEARCH_DEFS = ["searchDesktop", "searchModalResults", "searchTracks"];

  // YouTube search backends (search only — streaming happens on the server).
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
  let serverUp = false;
  let setupDone = false;
  let setupNotified = false;
  let warnedServerDown = false;
  let serverTools = {};

  // ───────────────────────────────────────────────────────────────────────────
  // Utilities
  // ───────────────────────────────────────────────────────────────────────────
  function notify(msg, isError = false) {
    try { Spicetify.showNotification(msg, isError); }
    catch { console[isError ? "error" : "log"]("[download-song]", msg); }
  }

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
  function escapeHtml(str) {
    return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function safeFilename(str) {
    return String(str || "").replace(/[<>:"/\\|?*\x00-\x1F]/g, "").trim().slice(0, 180);
  }
  function debounce(fn, ms) {
    let t = null;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Styles
  // ───────────────────────────────────────────────────────────────────────────
  function injectStyles() {
    if (document.getElementById("ds2-styles")) return;
    const s = document.createElement("style");
    s.id = "ds2-styles";
    s.textContent = `
      /* Row download button */
      .ds2-row-btn {
        display: inline-flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; border: none; border-radius: 50%;
        background: transparent; color: var(--spice-subtext, #b3b3b3);
        cursor: pointer; opacity: 0; flex-shrink: 0; margin-left: 4px; padding: 0;
        transition: opacity .12s ease, color .12s ease, background .12s ease, transform .08s ease;
      }
      [role="row"]:hover .ds2-row-btn, .ds2-row-btn.is-busy, .ds2-row-btn.is-done {
        opacity: 1;
      }
      .ds2-row-btn:hover { color: var(--spice-button, #1ed760); background: rgba(30,215,96,.12); transform: scale(1.12); }
      .ds2-row-btn:active { transform: scale(.95); }
      .ds2-row-btn.is-busy { color: var(--spice-button, #1ed760); pointer-events: none; }
      .ds2-row-btn.is-busy svg { animation: ds2-spin 1s linear infinite; }
      .ds2-row-btn.is-done { color: #1ed760; cursor: default; }
      @keyframes ds2-spin { from { transform: rotate(0); } to { transform: rotate(360deg); } }

      /* Player bar button + status dot */
      #ds2-player-btn {
        position: relative; background: none; border: none; cursor: pointer;
        color: var(--spice-subtext, #aaa); padding: 8px; display: flex;
        align-items: center; justify-content: center; border-radius: 50%;
        transition: color .15s, transform .1s;
      }
      #ds2-player-btn:hover { color: var(--spice-button, #1db954); transform: scale(1.08); }
      #ds2-player-btn:active { transform: scale(.95); }
      #ds2-player-btn.is-busy svg { animation: ds2-spin 1s linear infinite; }
      #ds2-player-btn::after {
        content: ""; position: absolute; top: 5px; right: 5px;
        width: 6px; height: 6px; border-radius: 50%;
        background: #b3261e; box-shadow: 0 0 0 2px var(--spice-player, #121212);
        transition: background .2s;
      }
      #ds2-player-btn.server-up::after { background: #1ed760; }

      /* Live progress toasts */
      #ds2-toasts {
        position: fixed; right: 20px; bottom: 100px; z-index: 99999;
        display: flex; flex-direction: column; gap: 10px; pointer-events: none;
        max-width: 340px;
      }
      .ds2-toast {
        pointer-events: auto; background: #1f1f1f; color: #fff;
        border-radius: 10px; padding: 12px 14px; width: 320px;
        box-shadow: 0 8px 28px rgba(0,0,0,.55); border: 1px solid rgba(255,255,255,.08);
        animation: ds2-in .22s ease; font-family: var(--font-family, sans-serif);
      }
      @keyframes ds2-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
      .ds2-toast-head { display: flex; align-items: center; gap: 10px; }
      .ds2-toast-ic { width: 22px; height: 22px; flex-shrink: 0; color: #1ed760; display: flex; align-items: center; justify-content: center; }
      .ds2-toast-ic.is-busy svg { animation: ds2-spin 1s linear infinite; }
      .ds2-toast-ic.is-error { color: #f15e6c; }
      .ds2-toast-txt { min-width: 0; flex: 1; }
      .ds2-toast-title { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .ds2-toast-sub { font-size: 11.5px; color: #b3b3b3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
      .ds2-toast-bar { height: 3px; border-radius: 2px; background: rgba(255,255,255,.12); margin-top: 10px; overflow: hidden; }
      .ds2-toast-fill { height: 100%; width: 0%; background: #1ed760; border-radius: 2px; transition: width .3s ease; }
      .ds2-toast.is-error .ds2-toast-fill { background: #f15e6c; }
      .ds2-toast.is-done .ds2-toast-fill { background: #1ed760; }
    `;
    document.head.appendChild(s);
  }

  const ICON_DL = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>`;
  const ICON_SPIN = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 4V2A10 10 0 0 0 2 12h2a8 8 0 0 1 8-8z"/></svg>`;
  const ICON_CHECK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="#1ed760"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>`;
  const ICON_ERR = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 1 21h22L12 2zm1 15h-2v-2h2v2zm0-4h-2V9h2v4z"/></svg>`;

  // Context-menu icons (Spicetify expects inline SVG strings here)
  const CTX_DL = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>`;
  const CTX_REDL = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M17.65 6.35A8 8 0 1 0 19.73 14h-2.08A6 6 0 1 1 12 6a5.9 5.9 0 0 1 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>`;
  const CTX_FOLDER = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>`;

  // ───────────────────────────────────────────────────────────────────────────
  // Toasts
  // ───────────────────────────────────────────────────────────────────────────
  function toastRoot() {
    let r = document.getElementById("ds2-toasts");
    if (!r) { r = document.createElement("div"); r.id = "ds2-toasts"; document.body.appendChild(r); }
    return r;
  }
  function showToast(id, title, sub, opts = {}) {
    let el = document.getElementById("ds2-toast-" + id);
    if (!el) {
      el = document.createElement("div");
      el.className = "ds2-toast";
      el.id = "ds2-toast-" + id;
      el.innerHTML =
        `<div class="ds2-toast-head">
           <div class="ds2-toast-ic"></div>
           <div class="ds2-toast-txt">
             <div class="ds2-toast-title"></div>
             <div class="ds2-toast-sub"></div>
           </div>
         </div>
         <div class="ds2-toast-bar"><div class="ds2-toast-fill"></div></div>`;
      toastRoot().appendChild(el);
    }
    el.querySelector(".ds2-toast-title").textContent = title;
    el.querySelector(".ds2-toast-sub").textContent = sub || "";
    const ic = el.querySelector(".ds2-toast-ic");
    ic.classList.toggle("is-busy", !!opts.busy);
    ic.classList.toggle("is-error", !!opts.error);
    ic.innerHTML = opts.error ? ICON_ERR : (opts.busy ? ICON_SPIN : ICON_CHECK);
    el.classList.toggle("is-error", !!opts.error);
    el.classList.toggle("is-done", !!opts.done);
    const fill = el.querySelector(".ds2-toast-fill");
    fill.style.width = Math.max(0, Math.min(100, opts.progress ?? 0)) + "%";
    if (opts.autoHide) setTimeout(() => hideToast(id), opts.autoHide);
    return el;
  }
  function hideToast(id) {
    const el = document.getElementById("ds2-toast-" + id);
    if (el) { el.style.opacity = "0"; el.style.transform = "translateY(8px)"; setTimeout(() => el.remove(), 220); }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Server client
  // ───────────────────────────────────────────────────────────────────────────
  async function apiGet(path, timeoutMs = 6000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(SERVER + path, { signal: ctrl.signal, cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally { clearTimeout(t); }
  }

  async function pingServer() {
    try {
      const d = await apiGet("/ping", 1500);
      serverUp = !!(d && d.ok);
      serverTools = d || {};
    } catch { serverUp = false; }
    updatePlayerDot();
    return serverUp;
  }

  async function ensureSetup() {
    if (setupDone) return;
    try {
      const d = await apiGet("/setup", 4000);
      setupDone = true;
      if (d && d.added && !setupNotified) {
        setupNotified = true;
        notify("Local Files folder registered — restart Spotify once to see downloaded songs");
      }
    } catch {}
  }

  async function startJob(params) {
    const qs = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    const d = await apiGet("/download?" + qs, 10000);
    if (!d || !d.jobId) throw new Error("No jobId from server");
    return d.jobId;
  }

  async function pollJob(jobId, onUpdate) {
    const deadline = Date.now() + JOB_TIMEOUT_MS;
    while (Date.now() < deadline) {
      let job;
      try { job = await apiGet("/job/" + jobId, 6000); }
      catch { await new Promise(r => setTimeout(r, POLL_MS)); continue; }
      if (onUpdate) onUpdate(job);
      if (job.status === "done") return job;
      if (job.status === "error") throw new Error(job.error || "Download failed");
      await new Promise(r => setTimeout(r, POLL_MS));
    }
    throw new Error("Download timed out");
  }

  async function loadHistory() {
    try {
      const d = await apiGet("/history", 4000);
      if (d && Array.isArray(d.items)) {
        downloadedSet.clear();
        for (const it of d.items) if (it.spotify_id) downloadedSet.add(it.spotify_id);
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
      const name = a && (a.profile && a.profile.name || a.name);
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

  // Read title/artists/cover straight from the rendered row (used only as a last resort).
  function domMeta(uri) {
    const btn = document.querySelector(`.ds2-row-btn[data-ds-uri="${CSS.escape(uri)}"]`);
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

    // Fast path: current player item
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
            new Promise((r) => setTimeout(() => r(null), 1400)),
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
    // Last resort: a title-only definition still gives us something to search with.
    if (defs) {
      const nameDef = defs.getTrackName;
      if (nameDef && loader) {
        try {
          const res = await loader(nameDef, { uri });
          const t = res && res.data && (res.data.trackUnion || res.data.track);
          if (t && t.name) {
            const merged = { uri, name: t.name, artists: cached.artists || [], album: cached.album || "", cover: cached.cover || "", durationMs: cached.durationMs || 0 };
            metadataCache.set(uri, merged);
            return merged;
          }
        } catch {}
      }
    }

    // Absolute fallback: read the rendered row / DOM for this track.
    const dom = domMeta(uri);
    if (dom && dom.name) {
      const merged = { uri, name: dom.name, artists: dom.artists, album: cached.album || "", cover: dom.cover || cached.cover || "", durationMs: cached.durationMs || 0 };
      metadataCache.set(uri, merged);
      return merged;
    }

    return { uri, name: cached.name || "", artists: cached.artists || [], album: cached.album || "", cover: cached.cover || "", durationMs: cached.durationMs || 0 };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // YouTube best-match (same scoring engine as Play Unavailable)
  // ───────────────────────────────────────────────────────────────────────────
  async function fetchJson(url, timeoutMs = 4000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally { clearTimeout(t); }
  }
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
  // Download orchestration (queue + concurrency cap)
  // ───────────────────────────────────────────────────────────────────────────
  function enqueue(uri, force = false) {
    if (!isTrackUri(uri)) return;
    if (busyUris.has(uri)) { notify("Already downloading this track…"); return; }
    if (!force && downloadedSet.has(trackId(uri))) { notify("Already downloaded"); return; }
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
    showToast(toastId, "Preparing download…", "", { busy: true, progress: 3 });

    try {
      if (!serverUp) await pingServer();
      if (!serverUp) {
        showToast(toastId, "Download server offline", 'Run "start-server.bat" then retry', { error: true, autoHide: 7000 });
        notify('Download server offline — run "start-server.bat" in the extension folder', true);
        return;
      }
      await ensureSetup();

      if (serverTools && serverTools.ffmpeg === false) {
        showToast(toastId, "ffmpeg missing on server",
          'Install: winget install Gyan.FFmpeg', { error: true, autoHide: 9000 });
        notify("Server is missing ffmpeg — cannot create MP3", true);
        return;
      }

      const meta = await getMetadata(uri);
      if (!meta.name) { showToast(toastId, "Could not read track", "", { error: true, autoHide: 6000 }); return; }

      showToast(toastId, meta.name, "Finding best YouTube match…", { busy: true, progress: 8 });
      const match = await findBestMatch(meta);
      const title = (meta.name || "").trim();
      const artist = (meta.artists || []).join(", ");
      const query = [artist, title].filter(Boolean).join(" ");

      const jobId = await startJob({
        videoId: match && match.videoId || "",
        query: match ? "" : query,
        id,
        title,
        artist,
        album: meta.album || "",
        cover: meta.cover || "",
        force: force ? "1" : "",
      });

      const job = await pollJob(jobId, (j) => {
        const p = Math.max(5, Math.min(99, j.progress || 5));
        showToast(toastId, j.skipped ? "Already in Local Files" : title, j.message || "Working…", { busy: j.status !== "done", progress: p });
      });

      downloadedSet.add(id);
      refreshRowsForUri(uri);
      showToast(toastId, title, job.skipped ? "Already downloaded" : "Saved to Spotify Local Files", { done: true, progress: 100, autoHide: 4000 });
      notify("Downloaded: " + title);
    } catch (e) {
      const msg = String(e && e.message || e);
      showToast(toastId, "Download failed", msg.slice(0, 80), { error: true, autoHide: 8000 });
      notify("Download failed: " + msg.slice(0, 90), true);
      console.error("[download-song] error", e);
    } finally {
      busyUris.delete(uri);
      setRowState(uri);
    }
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
    btn.className = "ds2-row-btn";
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
      btn.title = "Downloading…";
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
    document.querySelectorAll(`.ds2-row-btn[data-ds-uri="${CSS.escape(uri)}"]`)
      .forEach(btn => applyButtonVisual(btn, uri));
  }
  function refreshRowsForUri(uri) { setRowState(uri); }
  function refreshAllRowButtons() {
    document.querySelectorAll(".ds2-row-btn").forEach(btn => applyButtonVisual(btn, btn.dataset.dsUri));
  }

  function decorateRow(row) {
    if (!row || !row.closest("main")) return;
    if (row.querySelector(".ds2-row-btn")) return;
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
  }, 120);

  function startRowObserver() {
    new MutationObserver(() => { scanRows(); })
      .observe(document.body, { childList: true, subtree: true });
    // initial + settle scans (React often paints slightly later)
    [300, 900, 1800].forEach(t => setTimeout(scanRows, t));
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Player bar button
  // ───────────────────────────────────────────────────────────────────────────
  function updatePlayerDot() {
    const btn = document.getElementById("ds2-player-btn");
    if (btn) btn.classList.toggle("server-up", serverUp);
  }

  function addPlayerButton() {
    if (document.getElementById("ds2-player-btn")) { updatePlayerDot(); return; }
    const controls =
      document.querySelector(".main-nowPlayingBar-right") ||
      document.querySelector("[data-testid='now-playing-bar'] [class*='extraControls']") ||
      document.querySelector(".player-controls__right");
    if (!controls) { setTimeout(addPlayerButton, 1500); return; }

    const btn = document.createElement("button");
    btn.id = "ds2-player-btn";
    btn.innerHTML = ICON_DL;
    btn.title = "Download current song as MP3";
    btn.addEventListener("click", () => {
      const uri = Spicetify.Player && Spicetify.Player.data && Spicetify.Player.data.item && Spicetify.Player.data.item.uri;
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
    if (window.__ds2ContextMenu) return;
    try {
      new Spicetify.ContextMenu.Item(
        "Download Song",
        (uris) => uris.slice(0, 20).forEach(u => enqueue(u)),
        onlyTracks,
        CTX_DL
      ).register();

      new Spicetify.ContextMenu.Item(
        "Download Song (re-download)",
        (uris) => uris.slice(0, 20).forEach(u => enqueue(u, true)),
        onlyTracks,
        CTX_REDL
      ).register();

      new Spicetify.ContextMenu.Item(
        "Open Downloads Folder",
        async () => {
          try { await apiGet("/reveal", 3000); }
          catch { notify("Download server offline", true); }
        },
        () => true,
        CTX_FOLDER
      ).register();

      window.__ds2ContextMenu = true;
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

    new MutationObserver(() => {
      if (!document.getElementById("ds2-player-btn")) addPlayerButton();
    }).observe(document.body, { childList: true, subtree: false });

    pingServer().then((up) => {
      if (up) {
        ensureSetup();
        loadHistory();
      } else if (!warnedServerDown) {
        warnedServerDown = true;
        notify('Download Song: start "start-server.bat" to enable downloads');
      }
    });

    // Keep the server-status dot honest: re-ping even while offline so it goes
    // green as soon as the server starts, and pick up history at that moment.
    setInterval(async () => {
      const wasUp = serverUp;
      const up = await pingServer();
      if (up && !wasUp) {
        warnedServerDown = false;
        ensureSetup();
        loadHistory();
      }
    }, 15000);

    // Periodic light refresh so "already downloaded" badges stay correct.
    setInterval(() => { if (serverUp) loadHistory(); }, 60000);

    window[GUARD] = true;
    console.log(`[download-song] v${VERSION} loaded`);
  }

  if (Spicetify.Ready && typeof Spicetify.Ready.then === "function") {
    Spicetify.Ready.then(init);
  } else {
    init();
  }
})();
