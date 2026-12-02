@echo off
setlocal EnableExtensions
title Download Song - Uninstall
color 0C
cd /d "%~dp0"

echo ============================================================
echo   Download Song - uninstall
echo ============================================================
echo.

REM 1. Stop the server (only if it is really Download Song).
powershell -NoProfile -ExecutionPolicy Bypass -Command "7879..7883 | ForEach-Object { try { $r = Invoke-RestMethod ('http://127.0.0.1:' + $_ + '/ping') -TimeoutSec 1; if ($r.app -eq 'download-song') { Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } } } catch {} }"
echo Server     : stopped

REM 2. Stop the hidden watchdog.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='wscript.exe'\" | Where-Object { $_.CommandLine -like '*DownloadSong*watchdog.vbs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo Watchdog   : stopped

REM 3. Remove the login autostart.
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\DownloadSong.lnk" >nul 2>&1
echo Autostart  : removed

REM 4. Remove any manual Spicetify extension registration.
where spicetify >nul 2>&1
if not errorlevel 1 (
    spicetify config extensions download-song.js- >nul 2>&1
    spicetify apply >nul 2>&1
)
del "%APPDATA%\spicetify\Extensions\download-song.js" >nul 2>&1
del "%LOCALAPPDATA%\spicetify\Extensions\download-song.js" >nul 2>&1
echo Extension  : removed

REM 5. Delete server files (downloads are kept).
rmdir /s /q "%LOCALAPPDATA%\DownloadSong" >nul 2>&1
echo Files      : removed

echo.
echo ============================================================
echo   Done. Your downloaded MP3s were kept in:
echo   %USERPROFILE%\Music\Spotify Downloads
echo ============================================================
echo.
pause
