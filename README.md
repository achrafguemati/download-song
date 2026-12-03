# Download Song

A Spicetify extension that downloads any Spotify track as a real MP3 straight into Spotify **Local Files** — buttons on search-result rows, a right-click context menu, and a player-bar button. No API keys, no quota, no dead public download APIs.

## Features

- **Search-result download buttons** — a download icon appears on every track row (search, playlists, albums, artist pages, Liked Songs) on hover.
- **Clean context menu** — right-click any track (or selection) → **Download Song**, or right-click any playlist/album → **Download Playlist** / **Download Album** (saved into `Downloads/<Playlist Name>/`).
- **Profile Download Settings** — open your top-right Spotify profile menu → **Download Settings** to customize folder path (native Browse picker), quality, filename format, playlist subfolders, metadata tags, and concurrency.
- **Interactive progress popups** — track popups show album artwork, live progress, and **Open Song** / **Open Folder** / **Re-download** buttons; playlist downloads show a unified batch card with **Open Folder** and **Cancel**.
- **Duplicate detection** — downloaded tracks show a checkmark; the toast offers **Re-download**.
- **Zero-touch server** — starts hidden at login, restarts itself if it stops, and is discovered automatically on ports 7879–7883.

## Quick setup (one line)

Already installed the extension from Marketplace? Set up the local helper (only once) with:

```powershell
irm https://raw.githubusercontent.com/achrafguemati/download-song/main/install.ps1 | iex
```

It detects what is missing and asks before installing anything: **Python 3**, **ffmpeg**, **yt-dlp**, then downloads the helper, enables the hidden login autostart, starts it, and waits until it answers. Takes about 30 seconds on a fresh PC.

If the helper is not running, the extension shows a **Set Up** button. It offers a one-click **Download setup** file you can double-click, plus the PowerShell command for anyone who prefers a terminal. Leave the setup window open — it detects the helper automatically and starts your pending download the moment it is ready.

## Installation via Spicetify Marketplace (Recommended)

1. Open **Marketplace** in Spotify → **Extensions** and search for **Download Song** (or add `https://github.com/achrafguemati/download-song`).
2. Click **Install** — Marketplace lets you enable, disable, or uninstall the extension cleanly anytime.
3. Run the one-line setup above (or double-click **`install.bat`** from this repo / a [GitHub release](https://github.com/achrafguemati/download-song/releases)) to set up the local helper (`ffmpeg`, `yt-dlp`, `song-server.py`) that converts and saves MP3s.
   - The helper setup leaves the extension itself under Marketplace control, so enable/disable/uninstall keeps working.

## Installation (Manual without Marketplace)

1. Double-click **`install.bat`** with `--manual` (`install.bat --manual`), or copy `download-song.js` into `%APPDATA%\spicetify\Extensions\` (Linux/macOS: `~/.config/spicetify/Extensions/`) and run:

   ```bat
   copy download-song.js "%appdata%\spicetify\Extensions\"
   spicetify config extensions download-song.js
   spicetify apply
   ```

2. `install.bat` (or the one-line `install.ps1`) checks Python, **yt-dlp** and **ffmpeg**, installing only what is missing (winget, with portable Python and portable ffmpeg fallbacks for locked-down PCs), copies the helper server to `%LOCALAPPDATA%\DownloadSong`, enables the hidden login autostart watchdog, and starts the server.

That's it — no window to keep open, no commands to run again.

## How it works

```
Spotify UI (row / context menu / player bar)
                      │ click ⬇
                      ▼
          download-song.js
          • best YouTube match
          • auto-detects the server port
                      │ localhost:7879-7883
                      ▼
          song-server.py  (hidden, auto-restart)
          1. Invidious proxy stream (resumable)
          2. Piped proxy stream
          3. yt-dlp + cookies.txt
          4. yt-dlp android_vr
          5. ffmpeg → MP3 + ID3 tags + cover
          6. register Local Files folder
```

### Why the proxy

YouTube throttles direct downloads from many residential IPs (HTTP 403 after ~1 MB). Invidious instances fetch from YouTube on *their* server and proxy the stream to us, with HTTP Range support, so downloads resume instead of restarting. Instance health is tracked and dead instances are skipped with exponential backoff.

## Server API

| Endpoint | Description |
|---|---|
| `GET /ping` | Health, version, tools, active port, instance count |
| `GET /setup` | Create + register the Local Files folder |
| `GET /download?videoId=..&title=..&artist=..&album=..&cover=..&id=..&quality=..&force=..` | Start an async download (`{jobId}`) |
| `GET /job/<id>` | `{status, progress, message, file, error, skipped}` |
| `GET /history` | Downloaded manifest (only existing files) |
| `GET /reveal` | Open the download folder |

All endpoints are CORS-enabled and bind to `127.0.0.1` only.

## Configuration

**Extension** (`download-song.js`, top):
```js
const SERVER_PORTS = [7879, 7880, 7881, 7882, 7883];
const MAX_PARALLEL = 3;
const PIPED_INSTANCES = ["https://api.piped.private.coffee", "https://pipedapi.ducks.party"];
const INVIDIOUS_INSTANCES = ["https://yt.chocolatemoo53.com"];
```

**Server** (`song-server.py`, top / environment variables):
```python
PORT_RANGE   = [7879, 7880, 7881, 7882, 7883]
DOWNLOAD_DIR = os.environ.get("SONG_DL_DIR", "~/Music/Spotify Downloads")
SPOTIFY_PREFS = os.environ.get("SONG_DL_PREFS", "%APPDATA%/Spotify/prefs")
```

Download quality is stored per user and selectable from the right-click menu.

## Troubleshooting

| Problem | Fix |
|---|---|
| **"Helper not set up yet"** | Click **Set Up** in the extension (or run the one-line setup), then leave the setup window open — it connects automatically. Check `%LOCALAPPDATA%\DownloadSong\server.log`. |
| **"ffmpeg missing"** | Click **Set Up**; the installer adds a portable ffmpeg with no admin rights, or run `winget install Gyan.FFmpeg`. |
| **Song saved but not in Spotify** | Restart Spotify once — Local Files reads the folder list at startup. |
| **"All sources failed"** | Wait a minute and press **Retry**; dead Invidious instances are skipped automatically. |
| **Buttons missing on rows** | Scroll the list or press `Ctrl+R`; buttons appear on hover. |
| **Ports busy** | The server tries 7879–7883 automatically; the extension scans the same range. |

Logs: `%LOCALAPPDATA%\DownloadSong\server.log` (rotated at 1 MB).

## Uninstall

Run `%LOCALAPPDATA%\DownloadSong\uninstall.bat` (or `uninstall.bat` from this repo). It stops the server and watchdog, removes the login entry, removes the extension, and keeps your downloaded MP3s.

Personal use only. Respect Spotify's Terms of Service and your local copyright law.
