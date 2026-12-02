@echo off
setlocal EnableExtensions
title Download Song - server (debug)
color 0A
cd /d "%~dp0"

echo ============================================================
echo   Download Song - server (visible debug mode)
echo ============================================================
echo   For normal use you do NOT need this file:
echo   install.bat starts the server automatically at login.
echo.

where python >nul 2>&1
if errorlevel 1 (
    echo ERROR: Python not found on PATH.
    echo Install Python 3 from https://python.org  ^(tick "Add to PATH"^).
    pause
    exit /b 1
)

python -m yt_dlp --version >nul 2>&1
if errorlevel 1 (
    echo yt-dlp not found - installing optional fallback...
    python -m pip install --upgrade --quiet yt-dlp
)

where ffmpeg >nul 2>&1
if errorlevel 1 (
    echo.
    echo WARNING: ffmpeg was not found on PATH.
    echo MP3 conversion needs ffmpeg:
    echo     winget install Gyan.FFmpeg
    echo then reopen this window.
    echo.
    pause
)

echo.
python song-server.py

echo.
echo Server stopped.
pause
