@echo off
setlocal EnableExtensions
title Download Song - Setup
cd /d "%~dp0"

REM Friendly double-click wrapper around install.ps1.
REM   install.bat            -> helper setup (Marketplace stays in control of the extension)
REM   install.bat --manual   -> also install/apply the Spicetify extension from this folder

set "PSARGS="
:parse
if "%~1"=="" goto run
if /I "%~1"=="--manual" (
    set "PSARGS=%PSARGS% -Manual"
) else (
    set "PSARGS=%PSARGS% %~1"
)
shift
goto parse

:run
if exist "%~dp0install.ps1" (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %PSARGS%
    goto done
)

echo Downloading the latest setup script...
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm 'https://raw.githubusercontent.com/achrafguemati/download-song/main/install.ps1' -OutFile ($env:TEMP + '\ds-install.ps1'); & powershell -NoProfile -ExecutionPolicy Bypass -File ($env:TEMP + '\ds-install.ps1') %PSARGS%"

:done
echo.
pause
