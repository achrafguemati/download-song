#!/usr/bin/env python3
"""
Download Song - local helper server for Spicetify
=================================================
Turns a YouTube match (videoId) into a tagged MP3 in Spotify "Local Files".

Design notes
------------
* YouTube throttles/403s direct downloads from many residential IPs. Invidious
  instances fetch from YouTube on *their* server and proxy the stream to us,
  including HTTP Range support, so our IP is never throttled.
* The best audio stream is downloaded resumably (Range), then converted with
  ffmpeg to MP3 with ID3 tags and embedded cover art.
* Several fallback layers are attempted in order; failures are cached with
  exponential backoff so a dead instance is skipped for a while.

Layers
------
  1. Invidious proxy stream (raced across instances, resumable, retried)
  2. Piped proxy stream (if an instance exposes audio)
  3. yt-dlp with cookies.txt (optional, best quality)
  4. yt-dlp plain (android_vr client)

Endpoints (localhost only, CORS enabled)
----------------------------------------
  GET /ping                 health, tools, port, instances
  GET /setup                create + register the Local Files folder
  GET /download?...         start async job -> {jobId}
  GET /job/<id>             job status + progress
  GET /history              downloaded manifest (only existing files)
  GET /reveal               open the download folder

Run:  python song-server.py
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# When launched with pythonw.exe (hidden autostart) there is no console.
if sys.stdout is None or sys.stderr is None:
    class _NullStream:
        def write(self, *args):
            return 0
        def flush(self):
            pass
        def isatty(self):
            return False
    if sys.stdout is None:
        sys.stdout = _NullStream()
    if sys.stderr is None:
        sys.stderr = _NullStream()

# -----------------------------------------------------------------------------
# Configuration
# -----------------------------------------------------------------------------
APP_ID = "download-song"
VERSION = "2.4.0"
PORT_RANGE = [7879, 7880, 7881, 7882, 7883]

HOME = os.path.expanduser("~")
DEFAULT_DOWNLOAD_DIR = os.environ.get(
    "SONG_DL_DIR",
    os.path.join(HOME, "Music", "Spotify Downloads"),
)
SPOTIFY_PREFS = os.environ.get(
    "SONG_DL_PREFS",
    os.path.join(os.getenv("APPDATA", ""), "Spotify", "prefs"),
)
HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(HERE, "config.json")
COOKIES_PATH = os.path.join(HERE, "cookies.txt")
LOG_PATH = os.path.join(HERE, "server.log")

FILENAME_FORMATS = {"artist-title", "title-artist", "title", "index-artist-title"}
CONFIG_DEFAULTS = {
    "saveDir": DEFAULT_DOWNLOAD_DIR,
    "quality": "v0",
    "filenameFormat": "artist-title",
    "playlistSubfolders": True,
    "embedCover": True,
    "embedTags": True,
    "registerLocalFiles": True,
    "skipExisting": True,
    "concurrency": 2,
}
CONFIG_LOCK = threading.Lock()

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0 Safari/537.36")

# Curated Invidious API instances. More are discovered at runtime.
INVIDIOUS_SEED = [
    "https://yt.chocolatemoo53.com",
    "https://invidious.f5.si",
    "https://invidious.nerdvpn.de",
    "https://inv.nadeko.net",
    "https://yewtu.be",
    "https://invidious.jing.rocks",
    "https://iv.melmac.space",
    "https://inv.tux.pizza",
    "https://invidious.privacyredirect.com",
]
INVIDIOUS = list(INVIDIOUS_SEED)

# Piped is used for search and, opportunistically, for proxied audio.
PIPED_SEARCH = [
    "https://api.piped.private.coffee",
    "https://pipedapi.ducks.party",
]
PIPED_STREAM = [
    "https://api.piped.private.coffee",
    "https://pipedapi.ducks.party",
]

AUDIO_URL_CACHE = {}            # videoId -> (url, ext, instance, ts)
LATEST_URL_CACHE = {}           # videoId -> (url, ext, instance, ts)
AUDIO_CACHE_TTL = 15 * 60
CACHE_LOCK = threading.Lock()

HEALTH = {}                     # instance -> {"fails": int, "dead_until": float}
HEALTH_LOCK = threading.Lock()

JOBS = {}
JOBS_LOCK = threading.Lock()
JOB_SEM = threading.Semaphore(4)

STARTED_AT = time.time()
STATE_LOCK = threading.Lock()

QUALITY_CHOICES = {"v0", "320", "256", "192", "128"}


# -----------------------------------------------------------------------------
# Logging
# -----------------------------------------------------------------------------
def log(msg):
    line = "[%s] %s" % (time.strftime("%H:%M:%S"), msg)
    try:
        print(line, flush=True)
    except Exception:
        pass
    try:
        if os.path.exists(LOG_PATH) and os.path.getsize(LOG_PATH) > 1_000_000:
            try:
                os.replace(LOG_PATH, LOG_PATH + ".1")
            except Exception:
                pass
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write("[%s] %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg))
    except Exception:
        pass


# -----------------------------------------------------------------------------
# Small utilities
# -----------------------------------------------------------------------------
def safe_filename(name):
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", name or "").strip()
    name = re.sub(r"\s+", " ", name).strip().rstrip(".")
    return name[:170] or "Unknown Track"


def _hidden_proc_kwargs():
    """Prevent Windows console popups when pythonw.exe spawns CLI tools."""
    if not sys.platform.startswith("win"):
        return {}
    kw = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}
    try:
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = getattr(subprocess, "SW_HIDE", 0)
        kw["startupinfo"] = si
    except Exception:
        pass
    return kw


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    candidates = [
        os.path.join(HOME, "AppData", "Local", "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
        os.path.join(HOME, "AppData", "Local", "DownloadSong", "ffmpeg", "bin", "ffmpeg.exe"),
        os.path.join(HERE, "ffmpeg", "bin", "ffmpeg.exe"),
        r"C:\ffmpeg\bin\ffmpeg.exe",
        r"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
        "/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/homebrew/bin/ffmpeg",
    ]
    for c in candidates:
        if os.path.exists(c):
            return c
    return None


FFMPEG = find_ffmpeg()


def have_ytdlp():
    try:
        r = subprocess.run([sys.executable, "-m", "yt_dlp", "--version"],
                           capture_output=True, text=True, timeout=20,
                           **_hidden_proc_kwargs())
        return r.returncode == 0
    except Exception:
        return False


YTDLP = have_ytdlp()


def http_get_json(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": UA,
                                               "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def http_get_bytes(url, timeout=20, limit=None):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read(limit) if limit else r.read()
    return data


# -----------------------------------------------------------------------------
# Local Files registration
# -----------------------------------------------------------------------------
PREFS_LOCK = threading.Lock()


def _norm_path(text):
    return text.replace("\\\\", "/").replace("\\", "/").lower()


def register_local_folder(folder):
    """Register `folder` as a Spotify Local Files folder.

    Returns (ok, added). Spotify rewrites `prefs` on exit, so this is re-applied
    on every start / `/setup`. The lock prevents duplicate indices.
    """
    if not SPOTIFY_PREFS or not os.path.exists(SPOTIFY_PREFS):
        log("[prefs] Spotify prefs not found - auto-registration skipped")
        return False, False

    with PREFS_LOCK:
        try:
            with open(SPOTIFY_PREFS, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()
        except Exception as e:
            log("[prefs] read failed: %s" % e)
            return False, False

        norm = _norm_path(folder)
        lines = content.splitlines(keepends=True)
        matches = [i for i, ln in enumerate(lines)
                   if "local-files.folder." in ln and "path=" in ln and norm in _norm_path(ln)]

        if matches:
            if len(matches) > 1:
                try:
                    keep = matches[0]
                    cleaned = [ln for i, ln in enumerate(lines) if i == keep or i not in matches]
                    with open(SPOTIFY_PREFS, "w", encoding="utf-8") as f:
                        f.writelines(cleaned)
                    log("[prefs] already registered (deduplicated)")
                except Exception as e:
                    log("[prefs] dedupe failed: %s" % e)
            else:
                log("[prefs] already registered")
            return True, False

        indices = [int(m) for m in re.findall(r"storage\.local-files\.folder\.(\d+)\.", content)]
        idx = (max(indices) + 1) if indices else 0
        fwd = folder.replace("\\", "/")

        additions = [
            'storage.local-files.folder.%d.enabled=1\n' % idx,
            'storage.local-files.folder.%d.path="%s"\n' % (idx, fwd),
        ]
        if "storage.local-files.autoSyncEnabled" not in content:
            additions.append("storage.local-files.autoSyncEnabled=1\n")

        try:
            with open(SPOTIFY_PREFS, "a", encoding="utf-8") as f:
                f.writelines(additions)
            log("[prefs] registered '%s' (index %d)" % (folder, idx))
            return True, True
        except Exception as e:
            log("[prefs] write failed: %s" % e)
            return False, False


# -----------------------------------------------------------------------------
# Config & Manifest
# -----------------------------------------------------------------------------
MANIFEST_LOCK = threading.Lock()


def _sanitize_config(raw):
    cfg = dict(CONFIG_DEFAULTS)
    if not isinstance(raw, dict):
        return cfg
    save_dir = str(raw.get("saveDir") or "").strip()
    if save_dir:
        cfg["saveDir"] = os.path.expanduser(save_dir)
    q = str(raw.get("quality") or "").strip()
    if q in QUALITY_CHOICES:
        cfg["quality"] = q
    fmt = str(raw.get("filenameFormat") or "").strip()
    if fmt in FILENAME_FORMATS:
        cfg["filenameFormat"] = fmt
    for bkey in ("playlistSubfolders", "embedCover", "embedTags", "registerLocalFiles", "skipExisting"):
        if bkey in raw:
            cfg[bkey] = bool(raw[bkey])
    try:
        conc = int(raw.get("concurrency", cfg["concurrency"]))
        cfg["concurrency"] = max(1, min(3, conc))
    except Exception:
        pass
    return cfg


def load_config():
    with CONFIG_LOCK:
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                return _sanitize_config(json.load(f))
        except Exception:
            return dict(CONFIG_DEFAULTS)


def save_config(updates):
    with CONFIG_LOCK:
        cur = dict(CONFIG_DEFAULTS)
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                loaded = json.load(f)
                if isinstance(loaded, dict):
                    cur.update(loaded)
        except Exception:
            pass
        if isinstance(updates, dict):
            cur.update(updates)
        cfg = _sanitize_config(cur)
        tmp = CONFIG_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
        os.replace(tmp, CONFIG_PATH)
        return cfg


def get_download_dir():
    env_dir = os.environ.get("SONG_DL_DIR")
    if env_dir and env_dir.strip():
        return os.path.expanduser(env_dir.strip())
    return load_config().get("saveDir") or DEFAULT_DOWNLOAD_DIR


def get_manifest_path():
    return os.path.join(get_download_dir(), ".download-manifest.json")


def load_manifest():
    mpath = get_manifest_path()
    try:
        with open(mpath, "r", encoding="utf-8") as f:
            data = json.load(f)
            if not isinstance(data, dict):
                return {"items": {}}
            data.setdefault("items", {})
            return data
    except Exception:
        return {"items": {}}


def save_manifest(m):
    mpath = get_manifest_path()
    d = os.path.dirname(mpath)
    try:
        os.makedirs(d, exist_ok=True)
        tmp = mpath + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(m, f, ensure_ascii=False, indent=2)
        os.replace(tmp, mpath)
    except Exception as e:
        log("[manifest] save failed: %s" % e)


def pick_folder_dialog(initial_dir):
    if sys.platform.startswith("win"):
        init = (initial_dir or DEFAULT_DOWNLOAD_DIR).replace("'", "''")
        ps = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
            "$d.Description = 'Choose Spotify Downloads folder'; "
            "$d.ShowNewFolderButton = $true; "
            f"if (Test-Path '{init}') {{ $d.SelectedPath = '{init}' }}; "
            "$top = New-Object System.Windows.Forms.Form; $top.TopMost = $true; "
            "$res = $d.ShowDialog($top); "
            "$top.Dispose(); "
            "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }"
        )
        r = subprocess.run(
            ["powershell", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", ps],
            capture_output=True, text=True, timeout=120,
            **_hidden_proc_kwargs(),
        )
        chosen = (r.stdout or "").strip()
        return chosen if chosen else None
    return None


# -----------------------------------------------------------------------------
# Instance health
# -----------------------------------------------------------------------------
def _health(url):
    with HEALTH_LOCK:
        return dict(HEALTH.get(url) or {})


def mark_ok(url):
    with HEALTH_LOCK:
        HEALTH[url] = {"fails": 0, "dead_until": 0.0}


def mark_fail(url):
    with HEALTH_LOCK:
        h = HEALTH.get(url) or {"fails": 0, "dead_until": 0.0}
        h["fails"] = int(h.get("fails", 0)) + 1
        h["dead_until"] = time.time() + min(900, 30 * (2 ** (h["fails"] - 1)))
        HEALTH[url] = h


def instance_rank(url):
    h = _health(url)
    if h.get("dead_until", 0) > time.time():
        return -1000
    return -int(h.get("fails", 0))


def refresh_instances():
    """Merge curated instances with the public health list (best effort)."""
    global INVIDIOUS
    try:
        data = http_get_json("https://api.invidious.io/instances.json?sort_by=health",
                             timeout=15)
        found = []
        for item in data or []:
            if isinstance(item, list) and len(item) >= 2 and isinstance(item[1], dict):
                info = item[1]
            elif isinstance(item, dict):
                info = item
            else:
                continue
            if info.get("type") != "https" or info.get("api") is not True:
                continue
            uri = (info.get("uri") or "").rstrip("/")
            if uri:
                found.append(uri)
        merged = []
        for u in INVIDIOUS_SEED + found:
            if u not in merged:
                merged.append(u)
        with STATE_LOCK:
            INVIDIOUS = merged
        log("[instances] %d API instances available" % len(merged))
    except Exception as e:
        log("[instances] discovery skipped: %s" % e)


def start_instance_refresh():
    def loop():
        refresh_instances()
        while True:
            time.sleep(6 * 60 * 60)
            refresh_instances()
    threading.Thread(target=loop, daemon=True).start()


# -----------------------------------------------------------------------------
# Invidious resolution
# -----------------------------------------------------------------------------
def pick_best_audio(info):
    fmts = [f for f in (info.get("adaptiveFormats") or [])
            if str(f.get("type", "")).startswith("audio") and f.get("url")]

    def bitrate(f):
        try:
            return int(f.get("bitrate") or 0)
        except Exception:
            return 0

    if not fmts:
        return None
    m4a = [f for f in fmts if "mp4" in str(f.get("type", "")) and bitrate(f) >= 96000]
    return (m4a or sorted(fmts, key=bitrate, reverse=True))[0]


def _try_invidious(inst, video_id, timeout=7):
    info = http_get_json("%s/api/v1/videos/%s?local=true" % (inst, video_id),
                         timeout=timeout)
    f = pick_best_audio(info)
    if not f:
        raise RuntimeError("no audio formats")
    ext = f.get("container") or ("webm" if "webm" in str(f.get("type", "")) else "m4a")
    return f["url"], ext, inst


def resolve_audio_url(video_id, skip_cache=False):
    if not skip_cache:
        with CACHE_LOCK:
            cached = AUDIO_URL_CACHE.get(video_id)
        if cached and (time.time() - cached[3]) < AUDIO_CACHE_TTL:
            return cached[0], cached[1], cached[2]

    with STATE_LOCK:
        candidates = list(INVIDIOUS)
    candidates.sort(key=instance_rank, reverse=True)
    candidates = [c for c in candidates if instance_rank(c) > -1000][:8]
    if not candidates:
        candidates = list(INVIDIOUS_SEED)[:4]

    winner = None
    futures = {}
    pool = ThreadPoolExecutor(max_workers=min(6, len(candidates)))
    try:
        futures = {pool.submit(_try_invidious, inst, video_id): inst for inst in candidates}
        for fut in as_completed(futures, timeout=22):
            inst = futures[fut]
            try:
                winner = fut.result()
                mark_ok(inst)
                break
            except Exception:
                mark_fail(inst)
    except Exception:
        pass
    finally:
        for fut in futures:
            fut.cancel()
        pool.shutdown(wait=False)

    if not winner:
        return None

    with CACHE_LOCK:
        AUDIO_URL_CACHE[video_id] = (winner[0], winner[1], winner[2], time.time())
    return winner


def invalidate_audio(video_id):
    with CACHE_LOCK:
        AUDIO_URL_CACHE.pop(video_id, None)
        LATEST_URL_CACHE.pop(video_id, None)


# -----------------------------------------------------------------------------
# Invidious "latest_version" resolution
# -----------------------------------------------------------------------------
LATEST_ITAGS = ("140", "251")   # m4a 128k / opus ~128k


def _try_latest_version(inst, video_id, itag):
    url = "%s/latest_version?id=%s&itag=%s&local=true" % (inst, video_id, itag)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": "bytes=0-2047"})
    with urllib.request.urlopen(req, timeout=12) as r:
        data = r.read(4096)
        if len(data) < 512:
            raise RuntimeError("empty probe")
        final = r.geturl() or ""
        host = urllib.parse.urlparse(final).netloc.lower()
        if host.endswith("googlevideo.com"):
            raise RuntimeError("not proxied")
        ctype = (r.headers.get("Content-Type") or "").lower()
        if "text/html" in ctype:
            raise RuntimeError("html response")
    ext = "m4a" if itag == "140" else "webm"
    return url, ext, inst


def resolve_latest_url(video_id, skip_cache=False):
    """Resolve through /latest_version (fresh companion proxy) - very resilient."""
    if not skip_cache:
        with CACHE_LOCK:
            cached = LATEST_URL_CACHE.get(video_id)
        if cached and (time.time() - cached[3]) < AUDIO_CACHE_TTL:
            return cached[0], cached[1], cached[2]

    with STATE_LOCK:
        candidates = list(INVIDIOUS)
    candidates.sort(key=instance_rank, reverse=True)
    candidates = [c for c in candidates if instance_rank(c) > -1000][:6]
    if not candidates:
        candidates = list(INVIDIOUS_SEED)[:3]

    tasks = [(inst, itag) for inst in candidates for itag in LATEST_ITAGS]
    winner = None
    futures = {}
    pool = ThreadPoolExecutor(max_workers=min(8, len(tasks) or 1))
    try:
        futures = {pool.submit(_try_latest_version, inst, video_id, itag): inst
                   for inst, itag in tasks}
        for fut in as_completed(futures, timeout=20):
            inst = futures[fut]
            try:
                winner = fut.result()
                mark_ok(inst)
                break
            except Exception:
                mark_fail(inst)
    except Exception:
        pass
    finally:
        for fut in futures:
            fut.cancel()
        pool.shutdown(wait=False)

    if not winner:
        return None

    with CACHE_LOCK:
        LATEST_URL_CACHE[video_id] = (winner[0], winner[1], winner[2], time.time())
    return winner


# -----------------------------------------------------------------------------
# Piped resolution (opportunistic)
# -----------------------------------------------------------------------------
def _try_piped_stream(base, video_id):
    data = http_get_json("%s/streams/%s" % (base, video_id), timeout=8)
    auds = [a for a in (data.get("audioStreams") or []) if a.get("url")]
    if not auds:
        raise RuntimeError("no audio streams")
    best = max(auds, key=lambda a: int(a.get("bitrate") or 0))
    return best["url"], "m4a", base


def resolve_piped_url(video_id):
    for base in PIPED_STREAM:
        if instance_rank(base) <= -1000:
            continue
        try:
            res = _try_piped_stream(base, video_id)
            mark_ok(base)
            return res
        except Exception:
            mark_fail(base)
    return None


# -----------------------------------------------------------------------------
# Streaming download (resumable)
# -----------------------------------------------------------------------------
def stream_to_file(url, dest, progress_cb=None, max_attempts=3):
    """Download with Range resume. Returns bytes written."""
    got = 0
    total = 0
    for attempt in range(max_attempts):
        headers = {"User-Agent": UA, "Accept": "*/*"}
        if got > 0:
            headers["Range"] = "bytes=%d-" % got
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                status = getattr(r, "status", 200)
                ctype = (r.headers.get("Content-Type") or "").lower()
                if "text/html" in ctype or "application/json" in ctype:
                    raise RuntimeError("blocked response (%s)" % ctype)
                if got > 0 and status == 200:
                    got = 0  # server ignored Range -> restart cleanly
                clen = int(r.headers.get("Content-Length") or 0)
                crange = r.headers.get("Content-Range") or ""
                if "/" in crange:
                    try:
                        total = int(crange.rsplit("/", 1)[1])
                    except Exception:
                        total = clen + got
                else:
                    total = clen + got

                mode = "ab" if got > 0 else "wb"
                with open(dest, mode) as f:
                    while True:
                        chunk = r.read(262144)
                        if not chunk:
                            break
                        f.write(chunk)
                        got += len(chunk)
                        if progress_cb and total > 0:
                            progress_cb(min(99, int(got * 100 / total)))

            if total > 0 and got >= total:
                return got
            if total == 0 and got > 0:
                return got
            # Short read: retry with resume.
        except urllib.error.HTTPError as e:
            if e.code == 416 and got > 0:
                return got
            if attempt == max_attempts - 1:
                raise
            time.sleep(1)
        except Exception:
            if attempt == max_attempts - 1:
                raise
            time.sleep(1)

    if got <= 0:
        raise RuntimeError("empty download")
    return got


# -----------------------------------------------------------------------------
# yt-dlp fallbacks
# -----------------------------------------------------------------------------
def ytdlp_fetch_audio(video_id, dest_dir, use_cookies=True):
    if not YTDLP:
        raise RuntimeError("yt-dlp not installed")

    out_tmpl = os.path.join(dest_dir, "%(id)s.%(ext)s")
    cmd = [sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-warnings",
           "--no-progress", "-f", "bestaudio/best", "-o", out_tmpl]
    if use_cookies and os.path.exists(COOKIES_PATH):
        cmd += ["--cookies", COOKIES_PATH]
        log("[yt-dlp] using cookies.txt")
    cmd += ["https://www.youtube.com/watch?v=%s" % video_id]

    r = subprocess.run(cmd, capture_output=True, text=True, timeout=300,
                       **_hidden_proc_kwargs())
    produced = [os.path.join(dest_dir, f) for f in os.listdir(dest_dir)
                if not f.endswith(".part") and os.path.isfile(os.path.join(dest_dir, f))]
    if r.returncode != 0 or not produced:
        raise RuntimeError((r.stderr or r.stdout or "yt-dlp failed")[-300:])
    produced.sort(key=lambda p: os.path.getsize(p), reverse=True)
    return produced[0]


def ytdlp_fetch_audio_vr(video_id, dest_dir):
    if not YTDLP:
        raise RuntimeError("yt-dlp not installed")
    out_tmpl = os.path.join(dest_dir, "%(id)s.%(ext)s")
    cmd = [sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-warnings",
           "--no-progress", "--extractor-args", "youtube:player_client=android_vr",
           "-f", "bestaudio/best", "-o", out_tmpl,
           "https://www.youtube.com/watch?v=%s" % video_id]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=300,
                       **_hidden_proc_kwargs())
    produced = [os.path.join(dest_dir, f) for f in os.listdir(dest_dir)
                if not f.endswith(".part") and os.path.isfile(os.path.join(dest_dir, f))]
    if r.returncode != 0 or not produced:
        raise RuntimeError((r.stderr or r.stdout or "yt-dlp failed")[-300:])
    produced.sort(key=lambda p: os.path.getsize(p), reverse=True)
    return produced[0]


# -----------------------------------------------------------------------------
# Conversion
# -----------------------------------------------------------------------------
def convert_to_mp3(src, dest_mp3, meta, cover_bytes=None, quality="v0", embed_tags=True):
    if not FFMPEG:
        raise RuntimeError("ffmpeg not found. Install ffmpeg and add it to PATH.")

    cmd = [FFMPEG, "-y", "-loglevel", "error", "-i", src]
    cover_tmp = None
    if cover_bytes:
        try:
            fd, cover_tmp = tempfile.mkstemp(suffix=".img")
            os.close(fd)
            with open(cover_tmp, "wb") as cf:
                cf.write(cover_bytes)
            cmd += ["-i", cover_tmp, "-map", "0:a", "-map", "1:v",
                    "-c:v", "mjpeg", "-pix_fmt", "yuvj420p",
                    "-disposition:v:0", "attached_pic",
                    "-id3v2_version", "3",
                    "-metadata:s:v", "title=Album cover",
                    "-metadata:s:v", "comment=Cover (front)"]
        except Exception:
            cover_tmp = None

    if not cover_tmp:
        cmd += ["-vn"]
    cmd += ["-c:a", "libmp3lame"]
    if quality in ("320", "256", "192", "128"):
        cmd += ["-b:a", quality + "k"]
    else:
        cmd += ["-q:a", "0"]

    if embed_tags:
        if meta.get("title"):
            cmd += ["-metadata", "title=%s" % meta["title"]]
        if meta.get("artist"):
            cmd += ["-metadata", "artist=%s" % meta["artist"]]
        if meta.get("album"):
            cmd += ["-metadata", "album=%s" % meta["album"]]
        if meta.get("spotify_id"):
            cmd += ["-metadata", "comment=https://open.spotify.com/track/%s" % meta["spotify_id"]]
    cmd += [dest_mp3]

    r = subprocess.run(cmd, capture_output=True, text=True, timeout=240,
                       **_hidden_proc_kwargs())
    if cover_tmp:
        try:
            os.remove(cover_tmp)
        except Exception:
            pass
    if r.returncode != 0 or not os.path.exists(dest_mp3) or os.path.getsize(dest_mp3) < 1024:
        raise RuntimeError((r.stderr or "ffmpeg failed")[:400])
    return dest_mp3


# -----------------------------------------------------------------------------
# Search (server-side fallback when the extension cannot search)
# -----------------------------------------------------------------------------
def _inv_search(inst, query):
    data = http_get_json("%s/api/v1/search?q=%s&type=video" %
                         (inst, urllib.parse.quote(query)), timeout=9)
    for item in data or []:
        vid = item.get("videoId")
        if vid and re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
            return vid
    raise RuntimeError("no result")


def _piped_search(base, query):
    data = http_get_json("%s/search?q=%s&filter=videos" %
                         (base, urllib.parse.quote(query)), timeout=9)
    for item in data.get("items") or []:
        m = re.search(r"(?:v=|/)([A-Za-z0-9_-]{11})", str(item.get("url") or ""))
        if m:
            return m.group(1)
    raise RuntimeError("no result")


def _ytdlp_search(query):
    if not YTDLP:
        raise RuntimeError("yt-dlp missing")
    r = subprocess.run(
        [sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-warnings",
         "--get-id", "ytsearch1:%s" % query],
        capture_output=True, text=True, timeout=60,
        **_hidden_proc_kwargs())
    for line in (r.stdout or "").splitlines():
        line = line.strip()
        if re.fullmatch(r"[A-Za-z0-9_-]{11}", line):
            return line
    raise RuntimeError("no result")


def search_video_id(query):
    if not query:
        return None

    with STATE_LOCK:
        instances = list(INVIDIOUS)
    instances.sort(key=instance_rank, reverse=True)
    instances = [i for i in instances if instance_rank(i) > -1000][:4]

    tasks = []
    for inst in instances:
        tasks.append((_inv_search, inst, query))
    for base in PIPED_SEARCH:
        if instance_rank(base) > -1000:
            tasks.append((_piped_search, base, query))

    pool = ThreadPoolExecutor(max_workers=min(6, len(tasks) or 1))
    try:
        futures = {}
        for fn, base, q in tasks:
            futures[pool.submit(fn, base, q)] = base
        for fut in as_completed(futures, timeout=15):
            try:
                vid = fut.result()
                if vid:
                    mark_ok(futures[fut])
                    return vid
            except Exception:
                mark_fail(futures[fut])
    except Exception:
        pass
    finally:
        for fut in futures:
            fut.cancel()
        pool.shutdown(wait=False)

    try:
        return _ytdlp_search(query)
    except Exception:
        return None


# -----------------------------------------------------------------------------
# Download orchestration
# -----------------------------------------------------------------------------
def download_audio(video_id, raw_path_base, progress_cb):
    """Try every layer. Returns (ok, raw_path, ext, errors)."""
    errors = []

    def try_stream(label, resolved):
        url, ext, inst = resolved
        raw = "%s.%s" % (raw_path_base, ext)
        host = urllib.parse.urlparse(inst).netloc
        try:
            log("[download] %s via %s (%s)" % (video_id, label, host))
            stream_to_file(url, raw, progress_cb)
            if not os.path.exists(raw) or os.path.getsize(raw) < 50_000:
                raise RuntimeError("file too small")
            return True, raw, ext
        except Exception as e:
            errors.append("%s/%s: %s" % (label, host, str(e)[:160]))
            try:
                if os.path.exists(raw):
                    os.remove(raw)
            except Exception:
                pass
            return False, None, None

    # Layers 1 + 2 interleaved: API proxy, then latest_version, twice.
    # latest_version often succeeds when the API's proxied URL is rate-limited.
    for round_no in range(2):
        resolved = resolve_audio_url(video_id, skip_cache=(round_no > 0))
        if resolved:
            ok, raw, ext = try_stream("invidious-api", resolved)
            if ok:
                return True, raw, ext, errors
        else:
            errors.append("invidious-api: no working instance")

        resolved = resolve_latest_url(video_id, skip_cache=(round_no > 0))
        if resolved:
            ok, raw, ext = try_stream("invidious-latest", resolved)
            if ok:
                return True, raw, ext, errors
        else:
            errors.append("invidious-latest: no working instance")

    # Layer 3: Piped proxy
    for attempt in range(2):
        resolved = resolve_piped_url(video_id)
        if not resolved:
            errors.append("piped: no audio streams")
            break
        ok, raw, ext = try_stream("piped", resolved)
        if ok:
            return True, raw, ext, errors

    # Layers 4-6: yt-dlp
    for label, fn in (("yt-dlp+cookies", lambda d: ytdlp_fetch_audio(video_id, d, True)),
                      ("yt-dlp", lambda d: ytdlp_fetch_audio(video_id, d, False)),
                      ("yt-dlp-vr", lambda d: ytdlp_fetch_audio_vr(video_id, d))):
        tmpdir = tempfile.mkdtemp(prefix="sdl_")
        try:
            log("[download] %s via %s" % (video_id, label))
            src = fn(tmpdir)
            return True, src, os.path.splitext(src)[1].lstrip("."), errors
        except Exception as e:
            errors.append("%s: %s" % (label, str(e)[:160]))
        finally:
            pass

    return False, None, None, errors


# -----------------------------------------------------------------------------
# Jobs
# -----------------------------------------------------------------------------
def set_job(job_id, **kw):
    with JOBS_LOCK:
        job = JOBS.setdefault(job_id, {})
        job.update(kw)
        job["_ts"] = time.time()


def get_job(job_id):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        return dict(job) if job else None


def prune_jobs():
    with JOBS_LOCK:
        if len(JOBS) <= 300:
            return
        ordered = sorted(JOBS.items(), key=lambda kv: kv[1].get("_ts", 0))
        for key, _ in ordered[:len(JOBS) - 200]:
            JOBS.pop(key, None)


def unique_dest(base_path):
    if not os.path.exists(base_path):
        return base_path
    stem, ext = os.path.splitext(base_path)
    for i in range(2, 100):
        cand = "%s (%d)%s" % (stem, i, ext)
        if not os.path.exists(cand):
            return cand
    return base_path


def run_job(job_id, params):
    acquired = JOB_SEM.acquire(timeout=120)
    if not acquired:
        set_job(job_id, status="error", progress=0,
                error="Server busy - try again", message="Failed")
        return

    try:
        _run_job_inner(job_id, params)
    except Exception as e:
        log("[job %s] FAILED: %s" % (job_id, e))
        log(traceback.format_exc())
        set_job(job_id, status="error", progress=0, error=str(e), message="Failed")
    finally:
        JOB_SEM.release()


def build_filename(title, artist, fmt="artist-title", index=None):
    t = title or "Unknown Track"
    a = artist or ""
    if fmt == "title-artist":
        stem = "%s - %s" % (t, a) if a else t
    elif fmt == "title":
        stem = t
    elif fmt == "index-artist-title" and index:
        prefix = "%02d" % index if isinstance(index, int) else str(index).zfill(2)
        body = "%s - %s" % (a, t) if a else t
        stem = "%s - %s" % (prefix, body)
    else:
        stem = "%s - %s" % (a, t) if a else t
    return safe_filename(stem)


def resolve_cover_url(raw_url):
    u = str(raw_url or "").strip()
    m = re.match(r"^spotify:image:([A-Za-z0-9]+)$", u)
    if m:
        return "https://i.scdn.co/image/" + m.group(1)
    if u.startswith("http://") or u.startswith("https://"):
        return u
    return ""


def fetch_cover_bytes(cover_url, spotify_id="", video_id=""):
    candidates = []
    norm = resolve_cover_url(cover_url)
    if norm:
        candidates.append(norm)
    if spotify_id:
        try:
            oe = http_get_json(
                "https://open.spotify.com/oembed?url=https://open.spotify.com/track/%s"
                % urllib.parse.quote(spotify_id),
                timeout=8,
            )
            thumb = resolve_cover_url((oe or {}).get("thumbnail_url"))
            if thumb and thumb not in candidates:
                candidates.append(thumb)
        except Exception:
            pass
    if video_id:
        candidates.append("https://i.ytimg.com/vi/%s/hqdefault.jpg" % video_id)
    for url in candidates:
        try:
            data = http_get_bytes(url, timeout=12, limit=3_500_000)
            if data and len(data) > 500:
                return data
        except Exception:
            continue
    return None


def _run_job_inner(job_id, params):
    cfg = load_config()
    video_id = params.get("videoId") or ""
    spotify_id = params.get("id") or ""
    query = params.get("query") or ""
    title = params.get("title") or "Unknown Track"
    artist = params.get("artist") or ""
    album = params.get("album") or ""
    cover_url = params.get("cover") or ""
    subfolder = params.get("subfolder") or ""
    index_raw = params.get("index") or ""
    force = params.get("force") in ("1", "true", "True")
    quality = params.get("quality") or cfg.get("quality") or "v0"
    if quality not in QUALITY_CHOICES:
        quality = "v0"
    fmt = params.get("filenameFormat") or cfg.get("filenameFormat") or "artist-title"
    if fmt not in FILENAME_FORMATS:
        fmt = "artist-title"

    embed_cover = cfg.get("embedCover", True)
    if "embedCover" in params:
        embed_cover = params.get("embedCover") not in ("0", "false", "False")
    embed_tags = cfg.get("embedTags", True)
    if "embedTags" in params:
        embed_tags = params.get("embedTags") not in ("0", "false", "False")
    skip_existing = cfg.get("skipExisting", True)
    if "skipExisting" in params:
        skip_existing = params.get("skipExisting") not in ("0", "false", "False")

    index_num = None
    if index_raw:
        try:
            index_num = int(index_raw)
        except Exception:
            index_num = None

    base_dir = get_download_dir()
    sub_safe = safe_filename(subfolder) if subfolder else ""
    target_dir = os.path.join(base_dir, sub_safe) if sub_safe else base_dir
    os.makedirs(target_dir, exist_ok=True)
    if cfg.get("registerLocalFiles", True):
        register_local_folder(target_dir)

    meta = {"title": title, "artist": artist, "album": album, "spotify_id": spotify_id}
    base_name = build_filename(title, artist, fmt=fmt, index=index_num)
    base_path = os.path.join(target_dir, base_name + ".mp3")

    # Skip when already present in the exact target folder (or manifest when no subfolder).
    manifest = load_manifest()
    entry = (manifest.get("items") or {}).get(spotify_id) if spotify_id else None
    existing_in_target = os.path.exists(base_path) and os.path.getsize(base_path) > 1024
    if not force and skip_existing:
        if sub_safe and existing_in_target:
            set_job(job_id, status="done", progress=100,
                    message="Already downloaded", file=base_path, folder=target_dir, skipped=True)
            return
        if not sub_safe and entry and entry.get("file") and os.path.exists(entry["file"]):
            set_job(job_id, status="done", progress=100,
                    message="Already downloaded", file=entry["file"], folder=os.path.dirname(entry["file"]), skipped=True)
            return

    if not video_id:
        if query:
            set_job(job_id, status="downloading", progress=1, message="Searching YouTube...")
            video_id = search_video_id(query) or ""
        if not video_id:
            raise RuntimeError("No videoId supplied and search failed")

    # Reuse the existing target file on forced re-download, otherwise avoid collisions.
    if sub_safe and existing_in_target and force:
        dest_mp3 = base_path
    elif not sub_safe and entry and entry.get("file") and os.path.exists(entry["file"]) and force:
        dest_mp3 = entry["file"]
    else:
        dest_mp3 = unique_dest(base_path)

    cover_bytes = None
    if embed_cover:
        cover_bytes = fetch_cover_bytes(cover_url, spotify_id=spotify_id, video_id=video_id)

    set_job(job_id, status="downloading", progress=2, message="Resolving audio stream...")
    raw_base = os.path.join(tempfile.gettempdir(), "sdl_%s" % uuid.uuid4().hex)

    def progress(p):
        set_job(job_id, progress=max(2, int(p * 0.8)), message="Downloading audio...")

    ok, raw_path, ext, errors = download_audio(video_id, raw_base, progress)

    try:
        if not ok or not raw_path:
            detail = errors[-1] if errors else "all methods failed"
            raise RuntimeError("All download methods failed (%s)" % detail)

        set_job(job_id, status="converting", progress=85, message="Converting to MP3...")
        convert_to_mp3(raw_path, dest_mp3, meta, cover_bytes, quality, embed_tags=embed_tags)

        with MANIFEST_LOCK:
            manifest = load_manifest()
            manifest.setdefault("items", {})[spotify_id or video_id] = {
                "spotify_id": spotify_id,
                "video_id": video_id,
                "title": title,
                "artist": artist,
                "album": album,
                "subfolder": sub_safe,
                "file": dest_mp3,
                "at": int(time.time()),
            }
            save_manifest(manifest)

        set_job(job_id, status="done", progress=100,
                message="Downloaded", file=dest_mp3, folder=target_dir)
        log("[job %s] done -> %s" % (job_id, dest_mp3))
    finally:
        # Remove temp artifacts (yt-dlp temp dirs included).
        try:
            if raw_path and os.path.exists(raw_path):
                os.remove(raw_path)
                parent = os.path.dirname(raw_path)
                if os.path.basename(parent).startswith("sdl_") and os.path.isdir(parent):
                    shutil.rmtree(parent, ignore_errors=True)
        except Exception:
            pass


# -----------------------------------------------------------------------------
# HTTP handler
# -----------------------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "DownloadSong/" + VERSION

    def log_message(self, fmt, *args):
        pass

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
            return
        try:
            super().handle_error(request, client_address)
        except Exception:
            pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Cache-Control", "no-store")

    def send_json(self, code, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(code)
            self._cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_OPTIONS(self):
        try:
            self.send_response(204)
            self._cors()
            self.send_header("Content-Length", "0")
            self.end_headers()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        try:
            self._route()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            log("[http] %s -> %s" % (self.path, e))
            try:
                self.send_json(500, {"error": str(e)})
            except Exception:
                pass

    def do_POST(self):
        try:
            self._route_post()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            log("[http POST] %s -> %s" % (self.path, e))
            try:
                self.send_json(500, {"error": str(e)})
            except Exception:
                pass

    def _route_post(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(min(length, 65536)) if length > 0 else b"{}"
        try:
            payload = json.loads(body.decode("utf-8") or "{}")
        except Exception:
            payload = {}

        if path == "/config":
            cfg = save_config(payload)
            os.makedirs(cfg["saveDir"], exist_ok=True)
            if cfg.get("registerLocalFiles", True):
                register_local_folder(cfg["saveDir"])
            self.send_json(200, {"ok": True, "config": cfg, "defaultSaveDir": DEFAULT_DOWNLOAD_DIR})
            return

        if path == "/clear-history":
            with MANIFEST_LOCK:
                save_manifest({"items": {}})
            self.send_json(200, {"ok": True})
            return

        self.send_json(404, {"error": "not found"})

    def _route(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        params = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        dl_dir = get_download_dir()

        if path == "/ping":
            with STATE_LOCK:
                instances = list(INVIDIOUS)
            alive = [i for i in instances if instance_rank(i) > -1000]
            cfg = load_config()
            self.send_json(200, {
                "ok": True,
                "app": APP_ID,
                "version": VERSION,
                "port": self.server.server_address[1],
                "saveDir": dl_dir,
                "defaultSaveDir": DEFAULT_DOWNLOAD_DIR,
                "ffmpeg": bool(FFMPEG),
                "ytdlp": YTDLP,
                "cookies": os.path.exists(COOKIES_PATH),
                "uptime": int(time.time() - STARTED_AT),
                "instances": len(alive),
                "qualityDefault": cfg.get("quality", "v0"),
                "config": cfg,
            })
            return

        if path == "/config":
            cfg = load_config()
            self.send_json(200, {"ok": True, "config": cfg, "defaultSaveDir": DEFAULT_DOWNLOAD_DIR})
            return

        if path == "/choose-folder":
            try:
                picked = pick_folder_dialog(dl_dir)
                if picked:
                    cfg = save_config({"saveDir": picked})
                    os.makedirs(cfg["saveDir"], exist_ok=True)
                    if cfg.get("registerLocalFiles", True):
                        register_local_folder(cfg["saveDir"])
                    self.send_json(200, {"ok": True, "cancelled": False, "path": cfg["saveDir"], "config": cfg})
                else:
                    self.send_json(200, {"ok": True, "cancelled": True, "path": dl_dir})
            except Exception as e:
                self.send_json(500, {"ok": False, "error": str(e)})
            return

        if path == "/setup":
            os.makedirs(dl_dir, exist_ok=True)
            cfg = load_config()
            ok, added = (register_local_folder(dl_dir) if cfg.get("registerLocalFiles", True) else (True, False))
            self.send_json(200, {"ok": ok, "registered": ok, "added": added,
                                 "saveDir": dl_dir})
            return

        if path == "/download":
            os.makedirs(dl_dir, exist_ok=True)
            prune_jobs()
            job_id = uuid.uuid4().hex[:12]
            set_job(job_id, status="queued", progress=0, message="Queued",
                    file="", folder="", error="", skipped=False)
            threading.Thread(target=run_job, args=(job_id, params), daemon=True).start()
            self.send_json(200, {"jobId": job_id})
            return

        if path.startswith("/job/"):
            job_id = path[len("/job/"):]
            job = get_job(job_id)
            if not job:
                self.send_json(404, {"error": "unknown job"})
            else:
                job.pop("_ts", None)
                self.send_json(200, job)
            return

        if path == "/history":
            manifest = load_manifest()
            items = []
            for key, v in (manifest.get("items") or {}).items():
                file_path = v.get("file") or ""
                items.append({
                    "spotify_id": v.get("spotify_id", key),
                    "video_id": v.get("video_id"),
                    "title": v.get("title"),
                    "artist": v.get("artist"),
                    "subfolder": v.get("subfolder") or "",
                    "file": file_path,
                    "exists": bool(file_path and os.path.exists(file_path)),
                })
            self.send_json(200, {"items": items})
            return

        if path == "/open-file":
            file_path = params.get("file") or ""
            if not file_path or not os.path.isfile(file_path):
                self.send_json(404, {"error": "file not found"})
                return
            real_file = os.path.realpath(file_path)
            if not real_file.lower().endswith(".mp3"):
                self.send_json(403, {"error": "invalid file type"})
                return
            try:
                if sys.platform.startswith("win"):
                    os.startfile(real_file)  # noqa
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", real_file])
                else:
                    subprocess.Popen(["xdg-open", real_file])
                self.send_json(200, {"ok": True, "file": real_file})
            except Exception as e:
                self.send_json(500, {"error": str(e)})
            return

        if path == "/reveal":
            try:
                req_file = os.path.normpath(params.get("file") or "") if params.get("file") else ""
                req_dir = os.path.normpath(params.get("dir") or "") if params.get("dir") else ""
                if req_file and os.path.isfile(req_file):
                    real_file = os.path.normpath(os.path.realpath(req_file))
                    if sys.platform.startswith("win"):
                        # Unquoted /select, + quoted path; Python's list arg quoting breaks Explorer's /select flag.
                        subprocess.Popen('explorer.exe /select,"%s"' % real_file)
                    elif sys.platform == "darwin":
                        subprocess.Popen(["open", "-R", real_file])
                    else:
                        subprocess.Popen(["xdg-open", os.path.dirname(real_file)])
                    self.send_json(200, {"ok": True, "file": real_file, "saveDir": os.path.dirname(real_file)})
                    return

                target_dir = req_dir if (req_dir and os.path.isdir(req_dir)) else dl_dir
                target_dir = os.path.normpath(os.path.realpath(target_dir))
                os.makedirs(target_dir, exist_ok=True)
                if sys.platform.startswith("win"):
                    subprocess.Popen('explorer.exe "%s"' % target_dir)
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", target_dir])
                else:
                    subprocess.Popen(["xdg-open", target_dir])
                self.send_json(200, {"ok": True, "saveDir": target_dir})
            except Exception as e:
                self.send_json(500, {"error": str(e)})
            return

        self.send_json(404, {"error": "not found"})


# -----------------------------------------------------------------------------
# Startup
# -----------------------------------------------------------------------------
def already_running():
    """Return the port of a running instance of this app, if any."""
    for port in PORT_RANGE:
        try:
            req = urllib.request.Request("http://127.0.0.1:%d/ping" % port,
                                         headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=0.7) as r:
                data = json.loads(r.read())
                if data.get("app") == APP_ID:
                    return port
        except Exception:
            continue
    return None


def port_has_listener(port):
    """True if something is already accepting connections on 127.0.0.1:port.

    Needed because Windows + SO_REUSEADDR (Python's HTTPServer default) would
    otherwise let us bind a port another app is actively using.
    """
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(0.4)
    try:
        return s.connect_ex(("127.0.0.1", port)) == 0
    except Exception:
        return False
    finally:
        try:
            s.close()
        except Exception:
            pass


def bind_server():
    for port in PORT_RANGE:
        if port_has_listener(port):
            continue
        try:
            srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
            srv.daemon_threads = True
            return srv, port
        except OSError:
            continue
    return None, None


def main():
    os.makedirs(get_download_dir(), exist_ok=True)

    existing = already_running()
    if existing:
        log("Already running on port %d - nothing to do." % existing)
        return 0

    srv, port = bind_server()
    if not srv:
        log("Could not bind any port in %s - is another app using them?" % PORT_RANGE)
        return 1

    cfg = load_config()
    if cfg.get("registerLocalFiles", True):
        register_local_folder(get_download_dir())
    start_instance_refresh()

    print("=" * 62)
    print("  Download Song server  v%s" % VERSION)
    print("  URL         : http://localhost:%d" % port)
    print("  Save folder : %s" % get_download_dir())
    print("  ffmpeg      : %s" % ("OK" if FFMPEG else "MISSING (required for MP3)"))
    print("  yt-dlp      : %s" % ("OK" if YTDLP else "missing (fallback only)"))
    print("  cookies.txt : %s" % ("found" if os.path.exists(COOKIES_PATH) else "not used"))
    print("  Log file    : %s" % LOG_PATH)
    print("  Keep this running. Ctrl+C to stop.")
    print("=" * 62)
    if not FFMPEG:
        print("  !! ffmpeg is required to create MP3 files.")
        print("     Windows: winget install Gyan.FFmpeg")

    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        try:
            srv.shutdown()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
