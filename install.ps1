$ErrorActionPreference = 'Stop'
$repo = $PSScriptRoot
uv sync --project $repo
if ($LASTEXITCODE -ne 0) { throw 'uv sync failed' }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { throw 'ffmpeg not found on PATH' }

$pythonw = Join-Path $repo '.venv\Scripts\pythonw.exe'
$lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Beat Markers.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = $pythonw
$s.Arguments = '-m beatmarkers.server'
$s.WorkingDirectory = $repo
$s.Save()
Write-Host "Shortcut: $lnk (search 'Beat Markers' in Start)"
