# Download Song - one-time helper setup.
#
# One-line install (PowerShell):
#   irm https://raw.githubusercontent.com/achrafguemati/download-song/main/install.ps1 | iex
#
# Options:
#   -CheckOnly   Report what is installed and exit (no changes).
#   -Yes         Accept every "install this?" prompt automatically.
#   -Manual      Also copy the extension into Spicetify and apply it (no Marketplace).
#   -NoLaunch    Do not start Spotify at the end.
#
# Deliberately no param() block: `irm ... | iex` cannot parse one, so flags are
# read from $args (for `-File install.ps1 -Manual`) and from DS_* variables.

$CheckOnly = $false
$Yes = $false
$Manual = $false
$NoLaunch = $false

foreach ($arg in $args) {
    switch -Regex ([string]$arg) {
        '^-{0,2}(checkonly|check)$' { $CheckOnly = $true; continue }
        '^-{0,2}(yes|y)$'          { $Yes = $true; continue }
        '^-{0,2}(manual|m)$'       { $Manual = $true; continue }
        '^-{0,2}(nolaunch)$'       { $NoLaunch = $true; continue }
    }
}
if ($env:DS_CHECKONLY -eq '1') { $CheckOnly = $true }
if ($env:DS_YES -eq '1') { $Yes = $true }
if ($env:DS_MANUAL -eq '1') { $Manual = $true }
if ($env:DS_NOLAUNCH -eq '1') { $NoLaunch = $true }

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$REPO_RAW = 'https://raw.githubusercontent.com/achrafguemati/download-song/main'
$DEST = Join-Path $env:LOCALAPPDATA 'DownloadSong'
$FFMPEG_DIR = Join-Path $DEST 'ffmpeg'
$PORTS = 7879..7883

$scriptDir = $PSScriptRoot
if (-not $scriptDir) { $scriptDir = (Get-Location).Path }

# ---------------------------------------------------------------- output helpers
function Write-Banner {
    Write-Host ''
    Write-Host '  Download Song - one-time setup' -ForegroundColor Cyan
    Write-Host '  -------------------------------' -ForegroundColor DarkGray
    Write-Host ''
}
function Write-Step([int]$Number, [int]$Total, [string]$Text) {
    Write-Host ("  [{0}/{1}] " -f $Number, $Total) -NoNewline -ForegroundColor DarkGray
    Write-Host $Text
}
function Write-Ok([string]$Text) { Write-Host ('        ' + $Text) -ForegroundColor DarkGray }
function Write-Good([string]$Text) { Write-Host ('  OK    ' + $Text) -ForegroundColor Green }
function Write-Note([string]$Text) { Write-Host ('  ...   ' + $Text) -ForegroundColor Yellow }
function Write-Bad([string]$Text) { Write-Host ('  FAIL  ' + $Text) -ForegroundColor Red }

function Confirm-Step([string]$Question) {
    if ($Yes) { return $true }
    Write-Host ''
    Write-Host ('  ' + $Question + ' [Y/n] ') -NoNewline -ForegroundColor Yellow
    try { $answer = Read-Host } catch { return $true }
    if ([string]::IsNullOrWhiteSpace($answer)) { return $true }
    return ($answer.Trim().ToLowerInvariant() -in @('y', 'yes', 'o', 'oui'))
}

function Test-IsElevated {
    $res = Invoke-Native 'net' @('session')
    return ($res.Code -eq 0)
}

function Add-ToProcessPath([string]$Dir) {
    if (-not $Dir -or -not (Test-Path $Dir)) { return }
    $parts = @($env:PATH -split ';' | Where-Object { $_ })
    if ($parts -notcontains $Dir) { $env:PATH = "$Dir;$env:PATH" }
}

function Add-ToUserPath([string]$Dir) {
    if (-not $Dir) { return }
    $userPath = [Environment]::GetEnvironmentVariable('PATH', 'User')
    $parts = @($userPath -split ';' | Where-Object { $_ })
    if ($parts -notcontains $Dir) {
        $newPath = if ([string]::IsNullOrWhiteSpace($userPath)) { $Dir } else { $userPath.TrimEnd(';') + ';' + $Dir }
        [Environment]::SetEnvironmentVariable('PATH', $newPath, 'User')
    }
}

# Native tools write progress and warnings to stderr. With
# $ErrorActionPreference = 'Stop' that would abort the installer, so every
# external command goes through this helper and returns a plain result.
function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$ArgumentList = @()
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $FilePath @ArgumentList 2>&1
        return [pscustomobject]@{
            Code = $LASTEXITCODE
            Output = @($output | ForEach-Object { [string]$_ })
        }
    } catch {
        return [pscustomobject]@{ Code = 1; Output = @($_.Exception.Message) }
    } finally {
        $ErrorActionPreference = $previous
    }
}

# ---------------------------------------------------------------- detection
function Find-Python {
    # A previous portable install lives beside the helper and needs no PATH.
    $portable = Join-Path $DEST 'python\python.exe'
    if (Test-Path $portable) {
        $ver = ''
        $res = Invoke-Native $portable @('-c', "import sys;print('.'.join(map(str,sys.version_info[:3])))")
        if ($res.Code -eq 0 -and $res.Output.Count -gt 0) {
            $ver = ([string]$res.Output[0]).Trim()
        }
        return [pscustomobject]@{
            Name = $portable
            Prefix = @()
            Exe = $portable
            Version = if ($ver) { $ver + ' portable' } else { 'portable' }
        }
    }

    $candidates = @(
        @{ Name = 'python'; Args = @() },
        @{ Name = 'py'; Args = @('-3') }
    )
    foreach ($c in $candidates) {
        if (-not (Get-Command $c.Name -ErrorAction SilentlyContinue)) { continue }
        $versionArgs = $c.Args + @('-c', "import sys;print('.'.join(map(str,sys.version_info[:3])))")
        $versionRes = Invoke-Native $c.Name $versionArgs
        if ($versionRes.Code -ne 0 -or $versionRes.Output.Count -eq 0) { continue }
        $exeArgs = $c.Args + @('-c', 'import sys;print(sys.executable)')
        $exeRes = Invoke-Native $c.Name $exeArgs
        if ($exeRes.Code -ne 0 -or $exeRes.Output.Count -eq 0) { continue }
        $exe = ([string]$exeRes.Output[0]).Trim()
        if (-not $exe) { continue }
        return [pscustomobject]@{
            Name = $c.Name
            Prefix = $c.Args
            Exe = $exe
            Version = ([string]$versionRes.Output[0]).Trim()
        }
    }

    # winget installs per-user Python outside the current session's PATH.
    $roots = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Python'),
        $env:ProgramFiles,
        ${env:ProgramFiles(x86)}
    )
    foreach ($root in $roots) {
        if (-not $root -or -not (Test-Path $root)) { continue }
        $leaf = Split-Path -Leaf $root
        if ($leaf -eq 'Python') {
            $dirs = @(Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue)
        } else {
            $dirs = @(Get-ChildItem -Path $root -Directory -Filter 'Python*' -ErrorAction SilentlyContinue)
        }
        $found = $dirs |
            ForEach-Object { Join-Path $_.FullName 'python.exe' } |
            Where-Object { Test-Path $_ } |
            Sort-Object -Descending |
            Select-Object -First 1
        if ($found) {
            return [pscustomobject]@{
                Name = $found
                Prefix = @()
                Exe = $found
                Version = 'installed'
            }
        }
    }
    return $null
}

function Find-Ffmpeg {
    $cmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        (Join-Path $FFMPEG_DIR 'bin\ffmpeg.exe'),
        (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\ffmpeg.exe'),
        'C:\ffmpeg\bin\ffmpeg.exe',
        'C:\Program Files\ffmpeg\bin\ffmpeg.exe'
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return $c }
    }
    return $null
}

function Test-YtDlp($Py) {
    if (-not $Py) { return $false }
    $argsList = $Py.Prefix + @('-m', 'yt_dlp', '--version')
    $res = Invoke-Native $Py.Name $argsList
    return ($res.Code -eq 0)
}

# ---------------------------------------------------------------- installers
function Test-UrlExists([string]$Url) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri $Url -Method Head -TimeoutSec 20
        return ($r.StatusCode -ge 200 -and $r.StatusCode -lt 300)
    } catch { return $false }
}

function Resolve-PortablePython {
    $versions = @()
    try {
        $listing = Invoke-WebRequest -UseBasicParsing -Uri 'https://www.python.org/ftp/python/' -TimeoutSec 30
        $versions = [regex]::Matches($listing.Content, '3\.(1[0-9])\.(\d+)/') |
            ForEach-Object {
                [pscustomobject]@{
                    Text = ('3.{0}.{1}' -f $_.Groups[1].Value, $_.Groups[2].Value)
                    Minor = [int]$_.Groups[1].Value
                    Patch = [int]$_.Groups[2].Value
                }
            } |
            Sort-Object Minor, Patch -Descending |
            Select-Object -ExpandProperty Text -Unique
    } catch {}

    $versions += @('3.13.7', '3.12.10', '3.11.9')
    foreach ($v in ($versions | Select-Object -First 12)) {
        $url = "https://www.python.org/ftp/python/$v/python-$v-embed-amd64.zip"
        if (Test-UrlExists $url) { return [pscustomobject]@{ Version = $v; Url = $url } }
    }
    return $null
}

function Install-PortablePython {
    $resolved = Resolve-PortablePython
    if (-not $resolved) {
        Write-Bad 'Could not reach python.org to download a portable Python build.'
        Write-Ok 'Install Python 3 from https://www.python.org/downloads/ (tick "Add python.exe to PATH"),'
        Write-Ok 'then run this setup again.'
        return $null
    }

    Write-Note ("Downloading portable Python {0} (~12 MB, one time)..." -f $resolved.Version)
    Write-Ok ("Source: {0}" -f $resolved.Url)

    $pyDir = Join-Path $DEST 'python'
    $stageRoot = Join-Path $env:TEMP ('ds_py_' + [guid]::NewGuid().ToString('N'))
    $stage = Join-Path $stageRoot 'extract'
    $zip = Join-Path $stageRoot 'python.zip'
    try {
        New-Item -ItemType Directory -Path $stageRoot -Force | Out-Null
        Invoke-WebRequest -UseBasicParsing -Uri $resolved.Url -OutFile $zip -TimeoutSec 900
        Expand-Archive -Path $zip -DestinationPath $stage -Force

        if (-not (Test-Path (Join-Path $stage 'python.exe'))) {
            throw 'python.exe was not found in the downloaded archive.'
        }

        New-Item -ItemType Directory -Path $pyDir -Force | Out-Null
        Copy-Item -Path (Join-Path $stage '*') -Destination $pyDir -Recurse -Force

        # The embeddable build disables site-packages by default; enable it and
        # expose Lib\site-packages so optional extras (yt-dlp) can be installed.
        Get-ChildItem -Path $pyDir -Filter 'python*._pth' -ErrorAction SilentlyContinue | ForEach-Object {
            $text = Get-Content -Path $_.FullName -Raw
            if ($text -notmatch '(?m)^\s*import site') {
                $text = $text -replace '(?m)^#\s*import site', 'import site'
            }
            if ($text -notmatch '(?mi)^\s*Lib\\site-packages\s*$') {
                $text = $text.TrimEnd() + "`r`nLib\site-packages`r`n"
            }
            [System.IO.File]::WriteAllText($_.FullName, $text)
        }

        Add-ToUserPath $pyDir
        Add-ToProcessPath $pyDir
        $exe = Join-Path $pyDir 'python.exe'
        return [pscustomobject]@{
            Name = $exe
            Prefix = @()
            Exe = $exe
            Version = ($resolved.Version + ' portable')
        }
    } catch {
        Write-Bad ('Portable Python install failed: ' + $_.Exception.Message)
        return $null
    } finally {
        Remove-Item -Path $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Install-Python {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        Write-Note 'Installing Python 3.13 (per-user)...'
        $null = Invoke-Native 'winget' @('install', '--id', 'Python.Python.3.13', '-e', '--scope', 'user', '--silent',
            '--accept-package-agreements', '--accept-source-agreements')
        $found = Find-Python
        if ($found) { return $found }
        Write-Note 'winget did not provide Python; using the portable build instead.'
    } else {
        Write-Note 'winget is not available; using the portable build instead.'
    }

    # Works with no admin rights and no Windows Store / winget.
    return (Install-PortablePython)
}

function Install-Ffmpeg {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        Write-Note 'Installing ffmpeg with winget...'
        $null = Invoke-Native 'winget' @('install', '--id', 'Gyan.FFmpeg', '-e', '--silent',
            '--accept-package-agreements', '--accept-source-agreements')
        $ff = Find-Ffmpeg
        if ($ff) {
            Add-ToProcessPath (Split-Path -Parent $ff)
            return $ff
        }
    }

    # Portable fallback: no admin, no winget, survives PATH changes.
    Write-Note 'Downloading portable ffmpeg (~90 MB, one time)...'
    $zip = Join-Path $env:TEMP ('ds_ffmpeg_' + [guid]::NewGuid().ToString('N') + '.zip')
    $stage = Join-Path $env:TEMP ('ds_ffmpeg_' + [guid]::NewGuid().ToString('N'))
    try {
        Invoke-WebRequest -UseBasicParsing -Uri 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $zip -TimeoutSec 900
        Expand-Archive -Path $zip -DestinationPath $stage -Force
        $exe = Get-ChildItem -Path $stage -Filter 'ffmpeg.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $exe) { throw 'ffmpeg.exe was not found in the downloaded archive.' }
        $binSrc = Split-Path -Parent $exe.FullName
        $binDst = Join-Path $FFMPEG_DIR 'bin'
        New-Item -ItemType Directory -Path $binDst -Force | Out-Null
        Copy-Item -Path (Join-Path $binSrc '*') -Destination $binDst -Recurse -Force
        Add-ToUserPath $binDst
        Add-ToProcessPath $binDst
        return (Join-Path $binDst 'ffmpeg.exe')
    } catch {
        Write-Bad ('Could not install ffmpeg automatically: ' + $_.Exception.Message)
        Write-Ok 'Install it manually with: winget install Gyan.FFmpeg'
        return $null
    } finally {
        Remove-Item -Path $zip -Force -ErrorAction SilentlyContinue
        Remove-Item -Path $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Ensure-Pip($Py) {
    if (-not $Py) { return $false }
    $pipArgs = $Py.Prefix + @('-m', 'pip', '--version')
    $res = Invoke-Native $Py.Name $pipArgs
    if ($res.Code -eq 0) { return $true }

    # Full Python installs ship ensurepip.
    $ensureArgs = $Py.Prefix + @('-m', 'ensurepip', '--upgrade')
    $null = Invoke-Native $Py.Name $ensureArgs
    $res = Invoke-Native $Py.Name $pipArgs
    if ($res.Code -eq 0) { return $true }

    # Portable/embeddable builds do not; bootstrap pip from bootstrap.pypa.io.
    $gp = Join-Path $env:TEMP ('ds_getpip_' + [guid]::NewGuid().ToString('N') + '.py')
    try {
        Write-Note 'Preparing pip for the portable Python...'
        Invoke-WebRequest -UseBasicParsing -Uri 'https://bootstrap.pypa.io/get-pip.py' -OutFile $gp -TimeoutSec 300
        $runArgs = $Py.Prefix + @($gp, '--no-warn-script-location')
        $null = Invoke-Native $Py.Name $runArgs
        $res = Invoke-Native $Py.Name $pipArgs
        return ($res.Code -eq 0)
    } catch { return $false }
    finally { Remove-Item -Path $gp -Force -ErrorAction SilentlyContinue }
}

function Install-YtDlp($Py) {
    if (-not $Py) { return $false }
    Write-Note 'Installing yt-dlp (recommended fallback)...'
    if (-not (Ensure-Pip $Py)) {
        Write-Bad 'pip is unavailable, so yt-dlp could not be installed (Invidious fallback still works).'
        return $false
    }
    $pipInstall = $Py.Prefix + @('-m', 'pip', 'install', '--upgrade', '--disable-pip-version-check', '--no-warn-script-location', 'yt-dlp')
    $null = Invoke-Native $Py.Name $pipInstall
    return (Test-YtDlp $Py)
}

# ---------------------------------------------------------------- files
function Get-ServerFile([string]$Name) {
    $local = Join-Path $scriptDir $Name
    if (Test-Path $local) { return $local }
    $out = Join-Path $env:TEMP ('ds_' + [guid]::NewGuid().ToString('N') + '_' + $Name)
    Invoke-WebRequest -UseBasicParsing -Uri "$REPO_RAW/$Name" -OutFile $out -TimeoutSec 120
    return $out
}

function Stop-OldServer {
    foreach ($port in $PORTS) {
        try {
            $ping = Invoke-RestMethod -Uri "http://127.0.0.1:$port/ping" -UseBasicParsing -TimeoutSec 1
            if ($ping.app -eq 'download-song') {
                Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
                    Select-Object -ExpandProperty OwningProcess -Unique |
                    ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
            }
        } catch {}
    }
    Get-CimInstance Win32_Process -Filter "Name='wscript.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*DownloadSong*watchdog.vbs*' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*DownloadSong*song-server.py*' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 400
}

function Wait-ForServer {
    for ($i = 0; $i -lt 60; $i++) {
        foreach ($port in $PORTS) {
            try {
                $ping = Invoke-RestMethod -Uri "http://127.0.0.1:$port/ping" -UseBasicParsing -TimeoutSec 1
                if ($ping.app -eq 'download-song') { return $port }
            } catch {}
        }
        Start-Sleep -Milliseconds 500
    }
    return $null
}

function Install-ManualExtension {
    $spicetify = Join-Path $env:LOCALAPPDATA 'spicetify\spicetify.exe'
    if (-not (Test-Path $spicetify)) {
        $cmd = Get-Command spicetify -ErrorAction SilentlyContinue
        if ($cmd) { $spicetify = $cmd.Source }
    }
    if (-not (Test-Path $spicetify)) {
        Write-Bad 'Spicetify CLI not found; enable Download Song in Marketplace instead.'
        return $false
    }

    $extDir = Join-Path $env:APPDATA 'spicetify\Extensions'
    New-Item -ItemType Directory -Path $extDir -Force | Out-Null
    $js = Get-ServerFile 'download-song.js'
    Copy-Item -Path $js -Destination (Join-Path $extDir 'download-song.js') -Force

    $useAdmin = Test-IsElevated
    $configArgs = @('config', 'extensions', 'download-song.js')
    $applyArgs = @('apply')
    if ($useAdmin) { $configArgs += '--bypass-admin'; $applyArgs += '--bypass-admin' }
    $null = Invoke-Native $spicetify $configArgs
    $applyRes = Invoke-Native $spicetify $applyArgs
    return ($applyRes.Code -eq 0)
}

# ---------------------------------------------------------------- main
Write-Banner

$totalSteps = 5
if ($CheckOnly) { $totalSteps = 3 }
elseif ($Manual) { $totalSteps = 6 }

Write-Step 1 $totalSteps 'Checking Python...'
$py = Find-Python
if ($py) {
    Write-Good ("Python {0}  ({1})" -f $py.Version, $py.Exe)
} elseif ($CheckOnly) {
    Write-Bad 'Python 3 not found'
} else {
    Write-Note 'Python 3 not found.'
    if (Confirm-Step 'Install Python 3.13 now?') {
        $py = Install-Python
        if ($py) { Write-Good ("Python {0} installed" -f $py.Version) }
        else { Write-Bad 'Python install failed. Install it from https://www.python.org/downloads/ and re-run.'; return }
    } else {
        Write-Bad 'Python 3 is required for the helper server.'
        return
    }
}
if ($py) { Add-ToProcessPath (Split-Path -Parent $py.Exe) }

Write-Step 2 $totalSteps 'Checking ffmpeg...'
$ffmpeg = Find-Ffmpeg
if ($ffmpeg) {
    Write-Good ('ffmpeg  ({0})' -f $ffmpeg)
} elseif ($CheckOnly) {
    Write-Bad 'ffmpeg not found'
} else {
    Write-Note 'ffmpeg is required to create MP3s.'
    if (Confirm-Step 'Install ffmpeg now?') {
        $ffmpeg = Install-Ffmpeg
        if ($ffmpeg) { Write-Good ('ffmpeg installed  ({0})' -f $ffmpeg) }
        else { Write-Bad 'ffmpeg still missing; MP3 conversion will not work.' }
    } else {
        Write-Bad 'Skipped ffmpeg; MP3 conversion will not work.'
    }
}

Write-Step 3 $totalSteps 'Checking yt-dlp...'
if (Test-YtDlp $py) {
    Write-Good 'yt-dlp  (up to date)'
} elseif ($CheckOnly) {
    Write-Bad 'yt-dlp not found'
} elseif ($py -and (Confirm-Step 'Install yt-dlp fallback now?')) {
    if (Install-YtDlp $py) { Write-Good 'yt-dlp installed' }
    else { Write-Bad 'yt-dlp install failed (optional fallback).' }
}

if ($CheckOnly) {
    Write-Host ''
    Write-Host '  Check complete - nothing was changed.' -ForegroundColor Cyan
    Write-Host ''
    return
}

Write-Step 4 $totalSteps 'Installing helper files...'
New-Item -ItemType Directory -Path $DEST -Force | Out-Null
foreach ($name in @('song-server.py', 'watchdog.vbs', 'uninstall.bat')) {
    $src = $null
    try { $src = Get-ServerFile $name } catch {}
    if ($src -and (Test-Path $src)) {
        Copy-Item -Path $src -Destination (Join-Path $DEST $name) -Force
    }
}
if (-not (Test-Path (Join-Path $DEST 'song-server.py'))) {
    Write-Bad 'song-server.py could not be installed.'
    return
}

# pythonw.exe keeps the helper completely hidden.
$pyw = Join-Path (Split-Path -Parent $py.Exe) 'pythonw.exe'
if (-not (Test-Path $pyw)) { $pyw = $py.Exe }
[System.IO.File]::WriteAllText((Join-Path $DEST 'pythonw.path'), $pyw)
Write-Good ("Helper files  ({0})" -f $DEST)

Write-Step 5 $totalSteps 'Starting helper...'
Stop-OldServer

$startup = [Environment]::GetFolderPath('Startup')
$shortcut = Join-Path $startup 'DownloadSong.lnk'
try {
    $ws = New-Object -ComObject WScript.Shell
    $lnk = $ws.CreateShortcut($shortcut)
    $lnk.TargetPath = 'wscript.exe'
    $lnk.Arguments = '"' + (Join-Path $DEST 'watchdog.vbs') + '"'
    $lnk.WindowStyle = 7
    $lnk.Description = 'Download Song helper'
    $lnk.Save()
} catch {
    Write-Bad 'Could not enable start-at-login (the helper still runs now).'
}

Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + (Join-Path $DEST 'watchdog.vbs') + '"')
$port = Wait-ForServer
if (-not $port) {
    Write-Bad 'Helper did not answer on ports 7879-7883.'
    Write-Ok ("Log: {0}" -f (Join-Path $DEST 'server.log'))
    return
}
Write-Good ("Helper running on port {0}" -f $port)

$saveDir = $null
try {
    $setup = Invoke-RestMethod -Uri "http://127.0.0.1:$port/setup" -UseBasicParsing -TimeoutSec 20
    if ($setup.added) { Write-Good 'Spotify Local Files folder registered' }
    elseif ($setup.registered) { Write-Good 'Spotify Local Files folder already configured' }
    else { Write-Note 'Could not register the Local Files folder (you can add it manually in Spotify settings).' }
    if ($setup.saveDir) { $saveDir = $setup.saveDir }
} catch {}

if (-not $saveDir) {
    try {
        $saveDir = (Invoke-RestMethod -Uri "http://127.0.0.1:$port/ping" -UseBasicParsing -TimeoutSec 5).saveDir
    } catch {}
}
if (-not $saveDir) { $saveDir = Join-Path $env:USERPROFILE 'Music\Spotify Downloads' }

if ($Manual) {
    Write-Host ''
    Write-Step 6 6 'Installing Spicetify extension (manual mode)...'
    if (Install-ManualExtension) { Write-Good 'Extension installed and applied' }
    else { Write-Bad 'Extension install failed; use Marketplace to enable Download Song.' }
}

if (-not $NoLaunch) {
    $spotify = Join-Path $env:APPDATA 'Spotify\Spotify.exe'
    if ((Test-Path $spotify) -and -not (Get-Process -Name Spotify -ErrorAction SilentlyContinue)) {
        Start-Process -FilePath $spotify
    }
}

Write-Host ''
Write-Host '  Setup complete' -ForegroundColor Green
Write-Host '  --------------' -ForegroundColor DarkGray
Write-Host '  Open Spotify, then click the download icon on the player bar (or right-click a track).'
Write-Host ("  Downloads : {0}" -f $saveDir)
Write-Host ("  Log       : {0}" -f (Join-Path $DEST 'server.log'))
Write-Host '  The helper starts automatically at login and restarts itself if it stops.'
Write-Host ''

