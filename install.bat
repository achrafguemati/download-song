@echo off
setlocal EnableExtensions
title Download Song - Setup
color 0A
cd /d "%~dp0"

echo ============================================================
echo   Download Song - one-time setup
echo ============================================================
echo.

REM ------------------------------------------------------------
REM 1. Python
REM ------------------------------------------------------------
set "PY="
python -c "import sys" >nul 2>&1 && set "PY=python"
if not defined PY (
    py -3 -c "import sys" >nul 2>&1 && set "PY=py -3"
)
if not defined PY (
    echo ERROR: Python 3 was not found.
    echo Install it from https://python.org  ^(tick "Add python.exe to PATH"^)
    echo then run this file again.
    echo.
    pause
    exit /b 1
)

for /f "delims=" %%i in ('%PY% -c "import sys;print(sys.executable)"') do set "PYEXE=%%i"
for %%i in ("%PYEXE%") do set "PYDIR=%%~dpi"
set "PYW=%PYDIR%pythonw.exe"
if not exist "%PYW%" set "PYW=%PYEXE%"
echo Python     : %PYEXE%

REM ------------------------------------------------------------
REM 2. ffmpeg (required for MP3)
REM ------------------------------------------------------------
where ffmpeg >nul 2>&1
if errorlevel 1 (
    echo ffmpeg     : missing - trying winget...
    winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements >nul 2>&1
    where ffmpeg >nul 2>&1
)
where ffmpeg >nul 2>&1
if errorlevel 1 (
    echo ffmpeg     : STILL MISSING
    echo.
    echo   MP3 conversion needs ffmpeg. Install it, then run this file again:
    echo       winget install Gyan.FFmpeg
    echo   or download from https://ffmpeg.org
    echo.
    pause
) else (
    echo ffmpeg     : OK
)

REM ------------------------------------------------------------
REM 3. yt-dlp (optional fallback)
REM ------------------------------------------------------------
%PY% -m yt_dlp --version >nul 2>&1
if errorlevel 1 (
    echo yt-dlp     : installing fallback...
    %PY% -m pip install --upgrade --quiet yt-dlp
) else (
    echo yt-dlp     : OK
)

REM ------------------------------------------------------------
REM 4. Install server files
REM ------------------------------------------------------------
set "DEST=%LOCALAPPDATA%\DownloadSong"
if not exist "%DEST%" mkdir "%DEST%"
copy /y "song-server.py" "%DEST%\song-server.py" >nul
if not exist "uninstall.bat" goto :skip_uninstall_copy
copy /y "uninstall.bat" "%DEST%\uninstall.bat" >nul
:skip_uninstall_copy
echo Server     : %DEST%\song-server.py

REM ------------------------------------------------------------
REM 5. Hidden watchdog (auto-restart, no console window)
REM ------------------------------------------------------------
copy /y "watchdog.vbs" "%DEST%\watchdog.vbs" >nul
if not exist "%DEST%\watchdog.vbs" (
    echo Watchdog   : FAILED to copy watchdog.vbs
    pause
    exit /b 1
)
REM Leading redirection avoids the classic "echo 3>file" parse trap.
>"%DEST%\pythonw.path" echo %PYW%
echo Watchdog   : %DEST%\watchdog.vbs

REM ------------------------------------------------------------
REM 6. Start at login
REM ------------------------------------------------------------
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $lnk = $ws.CreateShortcut([IO.Path]::Combine([Environment]::GetFolderPath('Startup'),'DownloadSong.lnk')); $lnk.TargetPath = 'wscript.exe'; $lnk.Arguments = [char]34 + $env:LOCALAPPDATA + '\DownloadSong\watchdog.vbs' + [char]34; $lnk.WindowStyle = 7; $lnk.Description = 'Download Song server'; $lnk.Save()"
if errorlevel 1 (
    echo Autostart  : FAILED to create the startup shortcut
) else (
    echo Autostart  : enabled at login
)

REM ------------------------------------------------------------
REM 7. Stop an older instance, then start the new one
REM ------------------------------------------------------------
powershell -NoProfile -ExecutionPolicy Bypass -Command "7879..7883 | ForEach-Object { try { $r = Invoke-RestMethod ('http://127.0.0.1:' + $_ + '/ping') -TimeoutSec 1; if ($r.app -eq 'download-song') { Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } } } catch {} }; Get-CimInstance Win32_Process -Filter \"Name='wscript.exe'\" | Where-Object { $_.CommandLine -like '*DownloadSong*watchdog.vbs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process wscript.exe -ArgumentList ([char]34 + $env:LOCALAPPDATA + '\DownloadSong\watchdog.vbs' + [char]34)"
echo Server     : started (hidden)

REM Wait (up to ~15s) until it answers - Python cold start varies.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; for($i=0;$i -lt 20 -and -not $ok;$i++){ foreach($p in 7879..7883){ try{ $r=Invoke-RestMethod ('http://127.0.0.1:'+$p+'/ping') -TimeoutSec 1; if($r.app -eq 'download-song'){ $ok=$true; Write-Host ('Health     : OK on port '+$p); break } }catch{} }; if(-not $ok){ Start-Sleep -Milliseconds 700 } }; if(-not $ok){ Write-Host 'Health     : not responding yet (the extension reconnects automatically)' }"

REM ------------------------------------------------------------
REM 8. Spicetify extension (Marketplace by default, --manual for CLI install)
REM ------------------------------------------------------------
if exist "%LOCALAPPDATA%\spicetify\Extensions\download-song.js" (
    del "%LOCALAPPDATA%\spicetify\Extensions\download-song.js" >nul 2>&1
)

if /i NOT "%~1"=="--manual" (
    echo Extension  : helper ready ^(enable Download Song in Spicetify Marketplace^)
    echo              ^(Run "install.bat --manual" instead for manual Spicetify install^)
    goto :done
)

where spicetify >nul 2>&1
if errorlevel 1 (
    echo Spicetify  : not found on PATH - install the extension manually
    goto :done
)

set "EXTDIR=%APPDATA%\spicetify\Extensions"
if not exist "%EXTDIR%" mkdir "%EXTDIR%"
copy /y "download-song.js" "%EXTDIR%\download-song.js" >nul
echo Extension  : installed manually to %EXTDIR%

spicetify config extensions download-song.js >nul 2>&1
spicetify apply >nul 2>&1
if errorlevel 1 (
    echo Spicetify  : apply failed - run "spicetify apply" manually
) else (
    echo Spicetify  : applied
)

:done
echo.
echo ============================================================
echo   Setup complete
echo ============================================================
echo   The server now starts automatically at login (hidden).
echo   Open Spotify and use the download button on any track.
echo.
echo   Downloads : %USERPROFILE%\Music\Spotify Downloads
echo   Log       : %DEST%\server.log
echo   Uninstall : %DEST%\uninstall.bat
echo ============================================================
echo.
pause
