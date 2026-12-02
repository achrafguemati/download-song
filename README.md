# Download Song

A Spicetify extension that downloads any Spotify track as a real MP3 straight into Spotify **Local Files** — buttons on search-result rows, a right-click context menu, and a player-bar button. No API keys, no quota, no dead public download APIs.

## Features

- **Search-result download buttons** — a download icon appears on every track row (search, playlists, albums, artist pages, Liked Songs) on hover.
- **Context menu** — right-click any track (or select several) → **Download Song**, plus **re-download**, a **quality** submenu, and **Open Downloads Folder**.
- **Player-bar button** — one-click download for the currently playing track, with a green/red server-status dot.
- **Best-match engine** — official/VEVO/Topic channel preference, duration similarity, view weighting, and penalties for covers, karaoke, live versions, and remixes.
- **True MP3** — VBR ~245 kbps by default, or fixed 320/256/192/128 kbps, with ID3 tags and embedded cover art.
- **Local Files** — saves to `Music\Spotify Downloads` and registers the folder automatically.
- **Live progress** — in-app toasts show resolve → download → convert → done, with one-click **Retry** on failure.
- **Duplicate detection** — downloaded tracks show a checkmark; the toast offers **Re-download**.
- **Zero-touch server** — starts hidden at login, restarts itself if it stops, and is discovered automatically on ports 7879–7883.

## Installation via Spicetify Marketplace (Recommended)

1. Open **Marketplace** in Spotify → **Extensions** and search for **Download Song** (or add `https://github.com/achrafguemati/download-song`).
2. Click **Install** — Marketplace lets you enable, disable, or uninstall the extension cleanly anytime.
3. Run **`install.bat`** once (from this repo or a [GitHub release](https://github.com/achrafguemati/download-song/releases)) to set up the local helper (`ffmpeg`, `yt-dlp`, `song-server.py`) that converts and saves MP3s.
   - `install.bat` configures only the background helper so Marketplace remains in full control of whether the extension is active in Spotify.

## Installation (Manual without Marketplace)

1. Double-click **`install.bat`** with `--manual` (`install.bat --manual`), or copy `download-song.js` into `%APPDATA%\spicetify\Extensions\` (Linux/macOS: `~/.config/spicetify/Extensions/`) and run:

   ```bat
   copy download-song.js "%appdata%\spicetify\Extensions\"
   spicetify config extensions download-song.js
   spicetify apply
   ```

2. `install.bat` automatically checks Python, installs **yt-dlp** and **ffmpeg** if missing, copies the helper server to `%LOCALAPPDATA%\DownloadSong`, enables the hidden login autostart watchdog, and starts the server.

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
| **"Server offline"** | Run `install.bat` once. Check `%LOCALAPPDATA%\DownloadSong\server.log`. |
| **"ffmpeg missing"** | `winget install Gyan.FFmpeg`, then restart the PC or run `install.bat` again. |
| **Song saved but not in Spotify** | Restart Spotify once — Local Files reads the folder list at startup. |
| **"All sources failed"** | Wait a minute and press **Retry**; dead Invidious instances are skipped automatically. |
| **Buttons missing on rows** | Scroll the list or press `Ctrl+R`; buttons appear on hover. |
| **Ports busy** | The server tries 7879–7883 automatically; the extension scans the same range. |

Logs: `%LOCALAPPDATA%\DownloadSong\server.log` (rotated at 1 MB).

## Uninstall

Run `%LOCALAPPDATA%\DownloadSong\uninstall.bat` (or `uninstall.bat` from this repo). It stops the server and watchdog, removes the login entry, removes the extension, and keeps your downloaded MP3s.

Personal use only. Respect Spotify's Terms of Service and your local copyright law.
