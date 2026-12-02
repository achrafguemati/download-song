# Download Song

A Spicetify extension that downloads any Spotify track as a real MP3 straight into Spotify **Local Files** — buttons on search-result rows, a right-click context menu, and a player-bar button. No API keys, no quota, no dead public download APIs.

## Features

- **Search-result download buttons** — a download icon appears on every track row (search, playlists, albums, artist pages, Liked Songs) on hover.
- **Context menu** — right-click any track (or select several) → **Download Song**, plus **Download Song (re-download)** and **Open Downloads Folder**.
- **Player-bar button** — one-click download for the currently playing track, with a green/red server-status dot.
- **Best-match engine** — the same scoring as your other two extensions: official/VEVO/Topic channel preference, duration similarity, view weighting, and penalty for covers, karaoke, live, and remixes.
- **True MP3** — VBR ~240 kbps with ID3 title/artist/album tags and embedded cover art.
- **Local Files** — auto-saves to `Music\Spotify Downloads` and registers the folder in Spotify Local Files.
- **Live progress** — in-app toasts show resolve → download → convert → done.
- **Duplicate detection** — already-downloaded tracks show a checkmark and are skipped.

## Why this works

Most "Spotify downloader" extensions fail because YouTube throttles direct downloads from many IPs (403 after ~1 MB) and public download mirrors are offline.

This extension sidesteps that: it finds the best YouTube match, then hands the exact video ID to a tiny local server (`song-server.py`) that streams the audio through an Invidious instance's server-side proxy (so your IP is never throttled) and converts it to a tagged MP3 locally with ffmpeg. yt-dlp with an optional `cookies.txt` is kept as a second path.

## Installation via Spicetify Marketplace

1. Open **Marketplace** in Spotify → **Extensions**.
2. Click the **⋮ → Install from repository** and paste:
   ```
   https://github.com/achrafguemati/download-song
   ```
3. Install **Download Song**, then follow step 2 below.

## Installation (manual)

Copy `download-song.js` into your Spicetify `Extensions` folder and enable it:

```bat
copy download-song.js "%localappdata%\spicetify\Extensions\"
spicetify config extensions download-song.js
spicetify apply
```
> Linux/macOS: `~/.config/spicetify/Extensions/`

### 2. Start the download server (required)

Double-click **`start-server.bat`** and leave the window open while using Spotify.

The launcher verifies Python 3.8+, installs yt-dlp if missing, and warns if ffmpeg is missing (required for MP3):

```bat
winget install Gyan.FFmpeg
```

Restart Spotify once after the first download so Local Files picks up the new folder.

## How it works

```
Spotify UI (row / context menu / player bar)
                      │ click ⬇
                      ▼
          download-song.js
          • best YouTube match
          • POST videoId + metadata
                      │ localhost:7879
                      ▼
          song-server.py
          1. Invidious proxy stream        ──▶ YouTube (via Invidious IP)
          2. ffmpeg → MP3 + ID3 tags + cover
          3. write Music\Spotify Downloads
          4. register Local Files folder
```

## Server API

| Endpoint | Description |
|---|---|
| `GET /ping` | Health + tooling status |
| `GET /setup` | Create + register Local Files folder |
| `GET /download?videoId=..&title=..&artist=..&album=..&cover=..&id=..&force=..` | Start an async download (`{jobId}`) |
| `GET /job/<id>` | `{status, progress, message, file, error}` |
| `GET /history` | Already-downloaded manifest |
| `GET /reveal` | Open the download folder |

## Configuration

**Extension** (`download-song.js`, top):
```js
const SERVER = "http://localhost:7879";
const MAX_PARALLEL = 3;
const PIPED_INSTANCES = ["https://api.piped.private.coffee", "https://pipedapi.ducks.party"];
const INVIDIOUS_INSTANCES = ["https://yt.chocolatemoo53.com"];
```

**Server** (`song-server.py`, top / env vars):
```python
PORT        = int(os.environ.get("SONG_DL_PORT", "7879"))
DOWNLOAD_DIR = os.environ.get("SONG_DL_DIR", "~/Music/Spotify Downloads")
SPOTIFY_PREFS = os.environ.get("SONG_DL_PREFS", "%APPDATA%/Spotify/prefs")
```

## Troubleshooting

| Problem | Fix |
|---|---|
| **"Download server offline"** | Run `start-server.bat` and keep it open. |
| **"ffmpeg missing"** | `winget install Gyan.FFmpeg`, then reopen the terminal. |
| **Song saved but not in Spotify** | Restart Spotify once — Local Files reads the folder list on startup. |
| **"All download methods failed"** | Add another Invidious instance to `INVIDIOUS_INSTANCES`, or export `cookies.txt` next to `song-server.py` to enable the yt-dlp path. |
| **Buttons missing on rows** | Scroll the list or press `Ctrl+R`; buttons appear on hover. |

Personal use only. Respect Spotify's Terms of Service and your local copyright law.
