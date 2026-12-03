@echo off
setlocal EnableExtensions
title Download Song - Uninstall
color 0C
cd /d "%~dp0"

echo ============================================================
echo   Download Song - uninstall
echo ============================================================
echo.

REM Remember the download folder (custom paths included) before deleting config.
set "DLDIR="
for /f "usebackq delims=" %%P in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "try { (Get-Content -Raw ($env:LOCALAPPDATA + '\DownloadSong\config.json') | ConvertFrom-Json).saveDir } catch { }"`) do set "DLDIR=%%P"

REM 1. Stop the server (only if it is really Download Song).
powershell -NoProfile -ExecutionPolicy Bypass -Command "7879..7883 | ForEach-Object { try { $r = Invoke-RestMethod ('http://127.0.0.1:' + $_ + '/ping') -TimeoutSec 1; if ($r.app -eq 'download-song') { Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } } } catch {} }"
echo Server     : stopped

REM 2. Stop the hidden watchdog and any helper process still holding files.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='wscript.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*DownloadSong*watchdog.vbs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Get-CimInstance Win32_Process -Filter \"Name='pythonw.exe' OR Name='python.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*DownloadSong*song-server.py*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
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
echo Extension  : removed from Spicetify (Marketplace copy stays until you uninstall it there)

REM 5. Delete helper files (downloaded MP3s are kept). A tiny delayed script
REM    removes the folder after this window exits, so the running .bat is not locked.
set "CLEAN=%TEMP%\ds-cleanup.bat"
> "%CLEAN%" echo @echo off
>>"%CLEAN%" echo timeout /t 2 /nobreak ^>nul
>>"%CLEAN%" echo rmdir /s /q "%LOCALAPPDATA%\DownloadSong"
>>"%CLEAN%" echo del "%%~f0"
start "" /min "%CLEAN%"
echo Files      : removed

if not defined DLDIR set "DLDIR=%USERPROFILE%\Music\Spotify Downloads"
echo.
echo ============================================================
echo   Done. Your downloaded MP3s were kept in:
echo   %DLDIR%
echo ============================================================
echo.
pause
