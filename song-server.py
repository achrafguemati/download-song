#!/usr/bin/env python3
"""
Song Downloader Server for Spicetify
====================================
Local helper that turns a YouTube match (videoId) into a high-quality MP3 and
drops it into a Spotify "Local Files" folder — automatically.

Why this design (2026):
  * YouTube mid-stream throttles / PO-token blocks direct yt-dlp downloads from
    many residential IPs (403 after ~1MB).
  * Invidious instances fetch from YouTube on THEIR server IP and proxy the
    full audio stream to us with CORS — so our IP is never throttled.
  * We therefore stream audio through Invidious, then convert locally with
    ffmpeg to a real MP3 (VBR ~245 kbps) with ID3 tags + embedded cover.

Layers (first that works wins):
  1. Invidious proxy stream  -> m4a/webm -> ffmpeg -> mp3   (primary, zero-setup)
  2. yt-dlp with cookies.txt (optional, best quality, no proxy)
  3. yt-dlp plain            (last resort)

Endpoints (all CORS-enabled, localhost only):
  GET /ping                       health + tooling
  GET /setup                      create + register Local Files folder
  GET /download?videoId=..&title=..&artist=..&album=..&cover=..&id=..&force=..
                                  -> { jobId }   (async)
  GET /job/<jobId>                -> { status, progress, message, file, error }
  GET /history                    -> { items: [...] }  (already-downloaded manifest)
  GET /reveal                     -> open the download folder in Explorer/Finder

Run:  python song-server.py
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# ─────────────────────────────────────────────────────────────────────────────
# Configuration
# ─────────────────────────────────────────────────────────────────────────────
PORT = int(os.environ.get("SONG_DL_PORT", "7879"))
HOME = os.path.expanduser("~")
DOWNLOAD_DIR = os.environ.get(
    "SONG_DL_DIR",
    os.path.join(HOME, "Music", "Spotify Downloads"),
)
SPOTIFY_PREFS = os.environ.get(
    "SONG_DL_PREFS",
    os.path.join(os.getenv("APPDATA", ""), "Spotify", "prefs"),
)
MANIFEST_PATH = os.path.join(DOWNLOAD_DIR, ".download-manifest.json")
COOKIES_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cookies.txt")

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0 Safari/537.36")

# Curated Invidious API instances (health-checked at runtime, first working wins).
INVIDIOUS_INSTANCES = [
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

# In-memory job registry
JOBS = {}
JOBS_LOCK = threading.Lock()
AUDIO_URL_CACHE = {}          # videoId -> (url, ext, instance, ts)
AUDIO_CACHE_TTL = 20 * 60     # seconds


# ─────────────────────────────────────────────────────────────────────────────
# Small utilities
# ─────────────────────────────────────────────────────────────────────────────
def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def safe_filename(name):
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", name or "").strip()
    name = re.sub(r"\s+", " ", name).strip()
    return name[:170] or "Unknown Track"


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    candidates = [
        os.path.join(HOME, "AppData", "Local", "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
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
                           capture_output=True, text=True, timeout=15)
        return r.returncode == 0
    except Exception:
        return False


YTDLP = have_ytdlp()


def http_get_json(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def http_get_bytes(url, timeout=20, limit=None):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read(limit) if limit else r.read()
    return data


# ─────────────────────────────────────────────────────────────────────────────
# Local Files registration
# ─────────────────────────────────────────────────────────────────────────────
PREFS_LOCK = threading.Lock()


def _norm_path(text):
    return text.replace("\\\\", "/").replace("\\", "/").lower()


def register_local_folder(folder):
    """Register `folder` as a Spotify Local Files folder.

    Returns (ok, added) where `added` is True only when this call wrote new
    lines (so the UI can tell the user a restart is needed).

    Spotify rewrites `prefs` on exit, so registration is re-applied on every
    server start / `/setup` call. A lock prevents duplicate indices when the
    extension and the startup banner race each other.
    """
    if not SPOTIFY_PREFS or not os.path.exists(SPOTIFY_PREFS):
        log("  [prefs] Spotify prefs not found — Local Files auto-registration skipped.")
        return False, False

    with PREFS_LOCK:
        try:
            with open(SPOTIFY_PREFS, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()
        except Exception as e:
            log(f"  [prefs] read failed: {e}")
            return False, False

        norm = _norm_path(folder)
        lines = content.splitlines(keepends=True)

        # Lines that describe this exact folder (any index).
        matches = [
            i for i, ln in enumerate(lines)
            if "local-files.folder." in ln and "path=" in ln and norm in _norm_path(ln)
        ]

        if matches:
            # Already registered — collapse accidental duplicates, keep the first.
            if len(matches) > 1:
                try:
                    keep = matches[0]
                    cleaned = [ln for i, ln in enumerate(lines) if i == keep or i not in matches]
                    with open(SPOTIFY_PREFS, "w", encoding="utf-8") as f:
                        f.writelines(cleaned)
                    log("  [prefs] Folder already registered (deduplicated).")
                except Exception as e:
                    log(f"  [prefs] dedupe failed: {e}")
            else:
                log("  [prefs] Folder already registered.")
            return True, False

        indices = [int(m) for m in re.findall(r"storage\.local-files\.folder\.(\d+)\.", content)]
        idx = (max(indices) + 1) if indices else 0
        fwd = folder.replace("\\", "/")

        additions = [
            f'storage.local-files.folder.{idx}.enabled=1\n',
            f'storage.local-files.folder.{idx}.path="{fwd}"\n',
        ]
        if "storage.local-files.autoSyncEnabled" not in content:
            additions.append("storage.local-files.autoSyncEnabled=1\n")

        try:
            with open(SPOTIFY_PREFS, "a", encoding="utf-8") as f:
                f.writelines(additions)
            log(f"  [prefs] Registered '{folder}' (index {idx}). Restart Spotify once to see it.")
            return True, True
        except Exception as e:
            log(f"  [prefs] write failed: {e}")
            return False, False


# ─────────────────────────────────────────────────────────────────────────────
# Manifest (already-downloaded tracking)
# ─────────────────────────────────────────────────────────────────────────────
def load_manifest():
    try:
        with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {"items": {}}


def save_manifest(m):
    try:
        os.makedirs(DOWNLOAD_DIR, exist_ok=True)
        tmp = MANIFEST_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(m, f, ensure_ascii=False, indent=2)
        os.replace(tmp, MANIFEST_PATH)
    except Exception as e:
        log(f"  [manifest] save failed: {e}")


# ─────────────────────────────────────────────────────────────────────────────
# Invidious audio resolution
# ─────────────────────────────────────────────────────────────────────────────
def pick_best_audio(info):
    fmts = [f for f in info.get("adaptiveFormats", [])
            if str(f.get("type", "")).startswith("audio")]

    def bitrate(f):
        try:
            return int(f.get("bitrate") or 0)
        except Exception:
            return 0

    if not fmts:
        return None
    # Prefer m4a/AAC >=100kbps, else highest bitrate of whatever exists.
    m4a = [f for f in fmts if "mp4" in f.get("type", "") and bitrate(f) >= 100000]
    return (m4a or sorted(fmts, key=bitrate, reverse=True))[0]


def resolve_audio_url(video_id, skip_cache=False):
    """Return (url, ext, instance) for the best audio stream, or None."""
    cached = AUDIO_URL_CACHE.get(video_id)
    if cached and not skip_cache and (time.time() - cached[3]) < AUDIO_CACHE_TTL:
        return cached[0], cached[1], cached[2]

    for inst in INVIDIOUS_INSTANCES:
        try:
            info = http_get_json(f"{inst}/api/v1/videos/{video_id}?local=true", timeout=12)
            f = pick_best_audio(info)
            if not f or not f.get("url"):
                continue
            ext = f.get("container") or ("webm" if "webm" in f.get("type", "") else "m4a")
            AUDIO_URL_CACHE[video_id] = (f["url"], ext, inst, time.time())
            return f["url"], ext, inst
        except Exception:
            continue
    return None


def stream_to_file(url, dest, progress_cb=None):
    """Single-request, follow-redirect streaming download with progress."""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": "bytes=0-"})
    with urllib.request.urlopen(req, timeout=45) as r, open(dest, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        got = 0
        while True:
            chunk = r.read(262144)
            if not chunk:
                break
            f.write(chunk)
            got += len(chunk)
            if progress_cb and total > 0:
                progress_cb(min(99, int(got * 100 / total)))
    return os.path.getsize(dest)


# ─────────────────────────────────────────────────────────────────────────────
# Conversion
# ─────────────────────────────────────────────────────────────────────────────
def convert_to_mp3(src, dest_mp3, meta, cover_bytes=None):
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
                    "-c:v", "mjpeg", "-id3v2_version", "3",
                    "-metadata:s:v", "title=Album cover",
                    "-metadata:s:v", "comment=Cover (front)"]
        except Exception:
            cover_tmp = None

    if not cover_tmp:
        cmd += ["-vn"]           # no cover: drop any video stream
    cmd += ["-c:a", "libmp3lame", "-q:a", "0"]
    if meta.get("title"):
        cmd += ["-metadata", f"title={meta['title']}"]
    if meta.get("artist"):
        cmd += ["-metadata", f"artist={meta['artist']}"]
    if meta.get("album"):
        cmd += ["-metadata", f"album={meta['album']}"]
    if meta.get("spotify_id"):
        cmd += ["-metadata", f"comment=https://open.spotify.com/track/{meta['spotify_id']}"]
    cmd += [dest_mp3]

    r = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    if cover_tmp:
        try:
            os.remove(cover_tmp)
        except Exception:
            pass
    if r.returncode != 0 or not os.path.exists(dest_mp3) or os.path.getsize(dest_mp3) < 1024:
        raise RuntimeError((r.stderr or "ffmpeg failed")[:400])
    return dest_mp3


# ─────────────────────────────────────────────────────────────────────────────
# yt-dlp fallbacks
# ─────────────────────────────────────────────────────────────────────────────
def ytdlp_download(video_id, dest_mp3, meta):
    if not YTDLP:
        raise RuntimeError("yt-dlp not installed (pip install yt-dlp)")

    tmpdir = tempfile.mkdtemp(prefix="sdl_")
    out_tmpl = os.path.join(tmpdir, "%(id)s.%(ext)s")
    cmd = [sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-warnings",
           "-f", "bestaudio[ext=m4a]/bestaudio", "-x", "--audio-format", "mp3",
           "--audio-quality", "0", "-o", out_tmpl]
    if os.path.exists(COOKIES_PATH):
        cmd += ["--cookies", COOKIES_PATH]
        log("  [yt-dlp] using cookies.txt")
    cmd += [f"https://www.youtube.com/watch?v={video_id}"]

    r = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    produced = [os.path.join(tmpdir, f) for f in os.listdir(tmpdir)
                if f.lower().endswith(".mp3")]
    if r.returncode != 0 or not produced:
        shutil.rmtree(tmpdir, ignore_errors=True)
        raise RuntimeError((r.stderr or r.stdout or "yt-dlp failed")[-400:])
    shutil.move(produced[0], dest_mp3)
    shutil.rmtree(tmpdir, ignore_errors=True)
    return dest_mp3


def ytdlp_search_id(query):
    """Resolve a YouTube video id from free text via yt-dlp search."""
    if not YTDLP or not query:
        return None
    try:
        r = subprocess.run(
            [sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-warnings",
             "--get-id", f"ytsearch1:{query}"],
            capture_output=True, text=True, timeout=60)
        ids = [ln.strip() for ln in (r.stdout or "").splitlines() if ln.strip()]
        return ids[0] if ids and re.fullmatch(r"[A-Za-z0-9_-]{11}", ids[0]) else None
    except Exception:
        return None


# ─────────────────────────────────────────────────────────────────────────────
# Job runner
# ─────────────────────────────────────────────────────────────────────────────
def set_job(job_id, **kw):
    with JOBS_LOCK:
        JOBS.setdefault(job_id, {})
        JOBS[job_id].update(kw)


def run_job(job_id, params):
    video_id = params.get("videoId") or ""
    spotify_id = params.get("id") or ""
    query = params.get("query") or ""
    title = params.get("title") or "Unknown Track"
    artist = params.get("artist") or ""
    album = params.get("album") or ""
    cover_url = params.get("cover") or ""
    force = params.get("force") in ("1", "true", "True")

    meta = {"title": title, "artist": artist, "album": album, "spotify_id": spotify_id}
    filename = safe_filename(f"{artist} - {title}" if artist else title)
    dest_mp3 = os.path.join(DOWNLOAD_DIR, filename + ".mp3")

    try:
        os.makedirs(DOWNLOAD_DIR, exist_ok=True)

        if not video_id:
            if query:
                set_job(job_id, status="downloading", progress=1, message="Searching YouTube…")
                video_id = ytdlp_search_id(query) or ""
            if not video_id:
                raise RuntimeError("No videoId supplied and search failed")

        # Already downloaded?
        if os.path.exists(dest_mp3) and not force:
            set_job(job_id, status="done", progress=100,
                    message="Already downloaded", file=dest_mp3, skipped=True)
            return

        set_job(job_id, status="downloading", progress=2, message="Resolving audio stream…")

        cover_bytes = None
        if cover_url:
            try:
                cover_bytes = http_get_bytes(cover_url, timeout=12, limit=3_000_000)
            except Exception:
                cover_bytes = None

        ok = False
        last_err = ""

        # Try the Invidious proxy up to twice (fresh URL on retry).
        for attempt in range(2):
            resolved = resolve_audio_url(video_id, skip_cache=(attempt > 0))
            if not resolved:
                continue
            url, ext, inst = resolved
            set_job(job_id, message=f"Downloading via {urllib.parse.urlparse(inst).netloc}…")
            raw = os.path.join(tempfile.gettempdir(), f"sdl_{uuid.uuid4().hex}.{ext}")
            try:
                def prog(p):
                    set_job(job_id, progress=max(2, int(p * 0.8)), message="Downloading audio…")
                stream_to_file(url, raw, prog)
                set_job(job_id, status="converting", progress=85, message="Converting to MP3…")
                convert_to_mp3(raw, dest_mp3, meta, cover_bytes)
                ok = True
                break
            except Exception as e:
                last_err = f"invidious: {e}"
                log(f"  [job {job_id}] attempt {attempt + 1} failed: {last_err}")
                AUDIO_URL_CACHE.pop(video_id, None)
            finally:
                try:
                    os.remove(raw)
                except Exception:
                    pass

        if not ok:
            # Fallback: yt-dlp
            set_job(job_id, status="converting", progress=70,
                    message="Trying yt-dlp fallback…")
            try:
                ytdlp_download(video_id, dest_mp3, meta)
                ok = True
            except Exception as e:
                last_err = f"yt-dlp: {e}"
                log(f"  [job {job_id}] {last_err}")

        if not ok:
            raise RuntimeError(last_err or "All download methods failed")

        # Manifest
        m = load_manifest()
        m.setdefault("items", {})[spotify_id or video_id] = {
            "spotify_id": spotify_id,
            "video_id": video_id,
            "title": title,
            "artist": artist,
            "file": dest_mp3,
            "at": int(time.time()),
        }
        save_manifest(m)

        set_job(job_id, status="done", progress=100,
                message="Downloaded", file=dest_mp3)

    except Exception as e:
        log(f"  [job {job_id}] FAILED: {e}")
        traceback.print_exc()
        set_job(job_id, status="error", progress=0, error=str(e), message="Failed")


# ─────────────────────────────────────────────────────────────────────────────
# HTTP handler
# ─────────────────────────────────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")

    def send_json(self, code, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        params = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}

        if path == "/ping":
            self.send_json(200, {
                "ok": True, "version": "2.0.1", "saveDir": DOWNLOAD_DIR,
                "ffmpeg": bool(FFMPEG), "ytdlp": YTDLP,
                "cookies": os.path.exists(COOKIES_PATH),
            })
            return

        if path == "/setup":
            os.makedirs(DOWNLOAD_DIR, exist_ok=True)
            ok, added = register_local_folder(DOWNLOAD_DIR)
            self.send_json(200, {"ok": ok, "registered": ok, "added": added,
                                 "saveDir": DOWNLOAD_DIR})
            return

        if path == "/download":
            os.makedirs(DOWNLOAD_DIR, exist_ok=True)
            job_id = uuid.uuid4().hex[:12]
            set_job(job_id, status="queued", progress=0, message="Queued", file="", error="")
            threading.Thread(target=run_job, args=(job_id, params), daemon=True).start()
            self.send_json(200, {"jobId": job_id})
            return

        if path.startswith("/job/"):
            job_id = path[len("/job/"):]
            with JOBS_LOCK:
                job = dict(JOBS.get(job_id) or {})
            if not job:
                self.send_json(404, {"error": "unknown job"})
            else:
                self.send_json(200, job)
            return

        if path == "/history":
            m = load_manifest()
            items = []
            for k, v in m.get("items", {}).items():
                items.append({
                    "spotify_id": v.get("spotify_id", k),
                    "video_id": v.get("video_id"),
                    "title": v.get("title"),
                    "artist": v.get("artist"),
                    "file": v.get("file"),
                })
            self.send_json(200, {"items": items})
            return

        if path == "/reveal":
            try:
                if sys.platform.startswith("win"):
                    os.startfile(DOWNLOAD_DIR)  # noqa
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", DOWNLOAD_DIR])
                else:
                    subprocess.Popen(["xdg-open", DOWNLOAD_DIR])
                self.send_json(200, {"ok": True, "saveDir": DOWNLOAD_DIR})
            except Exception as e:
                self.send_json(500, {"error": str(e)})
            return

        self.send_json(404, {"error": "not found"})


def main():
    os.makedirs(DOWNLOAD_DIR, exist_ok=True)
    register_local_folder(DOWNLOAD_DIR)

    print("=" * 60)
    print("  Song Downloader Server")
    print(f"  URL        : http://localhost:{PORT}")
    print(f"  Save folder: {DOWNLOAD_DIR}")
    print(f"  ffmpeg     : {'OK' if FFMPEG else 'MISSING  (install ffmpeg!)'}")
    print(f"  yt-dlp     : {'OK' if YTDLP else 'missing (fallback only)'}")
    print(f"  cookies.txt: {'found' if os.path.exists(COOKIES_PATH) else 'not used'}")
    print("  Keep this window open. Press Ctrl+C to stop.")
    print("=" * 60)
    if not FFMPEG:
        print("  !! ffmpeg is required to create MP3 files.")
        print("     Windows: winget install Gyan.FFmpeg   (or ffmpeg.org)")

    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        srv.shutdown()


if __name__ == "__main__":
    main()
