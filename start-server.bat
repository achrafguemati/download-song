@echo off
setlocal
title Song Downloader Server
color 0A
cd /d "%~dp0"

echo ============================================================
echo   Song Downloader Server for Spicetify
echo ============================================================
echo.

REM --- locate Python ---
where python >nul 2>&1
if errorlevel 1 (
    echo ERROR: Python not found on PATH.
    echo Install Python 3.8+ from https://python.org  ^(tick "Add to PATH"^).
    pause
    exit /b 1
)

REM --- ensure yt-dlp (optional fallback) ---
python -m yt_dlp --version >nul 2>&1
if errorlevel 1 (
    echo yt-dlp not found - installing optional fallback...
    python -m pip install --upgrade --quiet yt-dlp
)

REM --- warn if ffmpeg missing (required for MP3) ---
where ffmpeg >nul 2>&1
if errorlevel 1 (
    echo.
    echo WARNING: ffmpeg was not found on PATH.
    echo MP3 conversion needs ffmpeg. Install it with:
    echo     winget install Gyan.FFmpeg
    echo then close and reopen this window.
    echo.
    pause
)

echo Starting server on http://localhost:7879 ...
echo Songs are saved to: %USERPROFILE%\Music\Spotify Downloads
echo Keep this window open while using Spotify. Press Ctrl+C to stop.
echo ============================================================
echo.

python song-server.py

echo.
echo Server stopped.
pause
