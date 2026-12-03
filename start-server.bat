@echo off
setlocal EnableExtensions
title Download Song - server (debug)
color 0A
cd /d "%~dp0"

echo ============================================================
echo   Download Song - server (visible debug mode)
echo ============================================================
echo   For normal use you do NOT need this window.
echo   install.bat sets up the helper and starts it automatically.
echo.

set "SERVER=%~dp0song-server.py"
if not exist "%SERVER%" set "SERVER=%LOCALAPPDATA%\DownloadSong\song-server.py"
if not exist "%SERVER%" (
    echo ERROR: song-server.py was not found.
    echo Run install.bat once to set up the helper.
    echo.
    pause
    exit /b 1
)

set "PY="
if exist "%LOCALAPPDATA%\DownloadSong\python\python.exe" set "PY=%LOCALAPPDATA%\DownloadSong\python\python.exe"
if not defined PY (
    where python >nul 2>&1 && set "PY=python"
)
if not defined PY (
    where py >nul 2>&1 && set "PY=py -3"
)
if not defined PY (
    echo ERROR: Python was not found.
    echo Run install.bat once - it can install a portable Python for you.
    echo.
    pause
    exit /b 1
)

where ffmpeg >nul 2>&1
if errorlevel 1 if not exist "%LOCALAPPDATA%\DownloadSong\ffmpeg\bin\ffmpeg.exe" (
    echo WARNING: ffmpeg was not found. MP3 conversion will fail.
    echo Run install.bat again, or: winget install Gyan.FFmpeg
    echo.
)

echo Starting the helper in this window. Close it to stop the server.
echo.
%PY% "%SERVER%"

echo.
echo Server stopped.
pause
