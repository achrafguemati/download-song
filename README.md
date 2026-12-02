# 🎵 Download Song — Spicetify Extension

**Download any Spotify song as a real MP3** — from **search results**, playlists, albums, or the player bar. Right-click context menu included.

Finds the best YouTube match with the **same engine as Play Unavailable / Open in YouTube**, then hands the exact video ID to a tiny local server that streams through **Invidious** and converts with **ffmpeg** straight into Spotify **Local Files**.

No API keys. No quota. No broken public download APIs.

---

## ✨ Features

| Feature | Description |
|---|---|
| 🔍 **Search-result buttons** | A download icon appears on every track row (search, playlists, albums, artist pages, Liked Songs) on hover. |
| 🖱️ **Context menu** | Right-click any track → **Download Song** (single or multi-select, up to 20). Plus **re-download** and **Open Downloads Folder**. |
| ▶️ **Player-bar button** | One-click download for the currently playing track, with a green/red server-status dot. |
| 🎯 **Best-match engine** | Token title scoring + channel authority (VEVO/Topic) + official markers + duration + view-weighting — identical to your other two extensions. |
| 🎧 **True MP3** | Converts to **VBR ~240 kbps** (LAME `-q:a 0`) with **ID3 title/artist/album tags** and **embedded cover art**. |
| 📁 **Local Files** | Auto-saves to `Music\Spotify Downloads` and registers the folder in Spotify Local Files. |
| 📊 **Live progress** | In-app progress toasts (resolve → download → convert → done). |
| 🔁 **Duplicate detection** | Already-downloaded tracks show a ✓ badge and are skipped (use *re-download* to force). |
| 🧩 **Queue + concurrency** | Up to 3 downloads at once; the rest queue. |

---

## 🧠 Why this design (and why the old one failed)

Most "Spotify downloader" extensions rely on `spotdl` or dead web mirrors (`api.spotifydown.com`). They fail because:

- `spotdl` is a heavy, frequently-broken dependency.
- Public download APIs are unreliable / offline.
- **YouTube now PO-token/SABR-throttles direct downloads** from many IPs — plain `yt-dlp` starts downloading then **403s mid-stream** (~1 MB in), which looks like a random failure.

This project sidesteps all three:

1. **Search** uses Piped + Invidious (works reliably).
2. **Audio is streamed through an Invidious instance's server-side proxy** — *its* IP fetches from YouTube, so your IP is never throttled.
3. **ffmpeg** converts the proxied AAC/Opus stream to a real tagged MP3 locally.
4. **Fallback**: `yt-dlp` (with optional `cookies.txt` for the absolute best quality).

---

## 📁 Repository contents

| File | Purpose |
|---|---|
| `download-song.js` | The Spicetify extension (install this). |
| `song-server.py` | Local helper: stream → convert → Local Files. |
| `start-server.bat` | Windows launcher (checks Python/ffmpeg, installs yt-dlp). |
| `manifest.json` | Marketplace manifest. |
| `README.md` | This file. |
| `cookies.txt` *(optional)* | Export from a logged-in browser to boost the yt-dlp fallback. |

---

## 🚀 Installation

### Option A — Spicetify Marketplace (recommended)

1. Open **Marketplace** in Spotify → **Extensions**.
2. Click the **⋮ → Add custom repository** (or "Install from GitHub") and paste:
   ```
   https://github.com/achrafguemati/download-song
   ```
3. Install **Download Song**, then follow **Step 2** below to start the local server.

### Option B — Manual

Copy `download-song.js` into your Spicetify `Extensions` folder and enable it:

```bat
copy download-song.js "%localappdata%\spicetify\Extensions\"
spicetify config extensions download-song.js
spicetify apply
```
> Linux/macOS: `~/.config/spicetify/Extensions/`

### 2. Start the download server (required)

Double-click **`start-server.bat`** and leave the window open while using Spotify.

The launcher will:
- verify **Python 3.8+**,
- install **yt-dlp** if missing (optional fallback),
- warn if **ffmpeg** is missing (**required** for MP3).

If ffmpeg isn't installed:
```bat
winget install Gyan.FFmpeg
```
then reopen the window.

### 3. Restart Spotify

You'll get:
- ⬇ button in the **player bar** (right side, with status dot),
- **Download Song** in the **right-click** menu,
- ⬇ on **track rows** (hover) in search results, playlists, albums, etc.

---

## 🖥️ How it works

```
 ┌──────────────────┐   click ⬇   ┌──────────────────────────┐
 │ Spotify UI       │ ──────────▶ │ download-song.js         │
 │ (search / bar /  │             │  • best YouTube match     │
 │  context menu)   │             │  • POST videoId + metadata│
 └──────────────────┘             └────────────┬─────────────┘
                                               │ localhost:7879
                                               ▼
                                  ┌──────────────────────────┐
                                  │ song-server.py           │
                                  │ 1. Invidious proxy stream │──▶ YouTube (via Invidious IP)
                                  │ 2. ffmpeg → MP3 + tags    │
                                  │ 3. write Music\Spotify…   │
                                  │ 4. register Local Files   │
                                  └──────────────────────────┘
```

---

## ⚙️ HTTP API (server)

| Endpoint | Description |
|---|---|
| `GET /ping` | `{ok, version, saveDir, ffmpeg, ytdlp, cookies}` |
| `GET /setup` | Create + register the Local Files folder |
| `GET /download?videoId=..&title=..&artist=..&album=..&cover=..&id=..&force=..` | `{jobId}` (async). `query=` fallback if no `videoId`. |
| `GET /job/<id>` | `{status, progress, message, file, error, skipped}` |
| `GET /history` | Already-downloaded manifest |
| `GET /reveal` | Open the download folder in Explorer/Finder |

All CORS-enabled; binds to `127.0.0.1` only.

---

## 🔧 Configuration

**Extension** (`download-song.js`, top):
```js
const SERVER = "http://localhost:7879";
const MAX_PARALLEL = 3;
const PIPED_INSTANCES = ["https://api.piped.private.coffee", "https://pipedapi.ducks.party"];
const INVIDIOUS_INSTANCES = ["https://yt.chocolatemoo53.com"];
```

**Server** (`song-server.py`, top / env vars):
```python
PORT          = int(os.environ.get("SONG_DL_PORT", "7879"))
DOWNLOAD_DIR  = os.environ.get("SONG_DL_DIR",  "~/Music/Spotify Downloads")
SPOTIFY_PREFS = os.environ.get("SONG_DL_PREFS", "%APPDATA%/Spotify/prefs")
INVIDIOUS_INSTANCES = [ ... ]   # failover list
```

---

## 🧪 Troubleshooting

| Problem | Fix |
|---|---|
| **"Download server offline"** | Run `start-server.bat` and keep it open. |
| **MP3 not created / server warns "ffmpeg missing"** | `winget install Gyan.FFmpeg`, reopen terminal. |
| **Song saved but not in Spotify** | Restart Spotify once after the first download; folder is registered automatically. |
| **"All download methods failed"** | Invidious instance may be down. Add another to `INVIDIOUS_INSTANCES`, or export `cookies.txt` to enable the yt-dlp path. |
| **Buttons missing on rows** | Scroll the list / press `Ctrl+R`. Buttons appear on hover. |
| **Port 7879 in use** | Change `PORT` in `song-server.py` and `SERVER` in `download-song.js`. |
| **403 / throttling** | Expected for *direct* yt-dlp only; the Invidious proxy avoids it. Use `cookies.txt` for the yt-dlp path. |

### Optional: cookies.txt (best yt-dlp quality)
Install a "Get cookies.txt" browser extension, log into YouTube, export `cookies.txt` next to `song-server.py`. The server auto-detects it. This lets yt-dlp download without throttling — useful as a strong second path.

---

## 📜 License

MIT © [achrafguemati](https://github.com/achrafguemati)

## 🙏 Credits
- **Invidious** / **Piped** — search + server-side audio proxying.
- **ffmpeg** / **yt-dlp** — conversion + fallback.
- **Spicetify** — the platform.
- Inspired by [song-downloader](https://github.com/Omar-mk06/song-downloader).

> Personal use only. Respect Spotify's Terms of Service and your local copyright law.
