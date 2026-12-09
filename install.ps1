$ErrorActionPreference = 'Stop'
$repo = $PSScriptRoot
uv sync --project $repo
if ($LASTEXITCODE -ne 0) { throw 'uv sync failed' }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { throw 'ffmpeg not found on PATH' }

$pythonw = Join-Path $repo '.venv\Scripts\pythonw.exe'
$programs = [Environment]::GetFolderPath('Programs')
Remove-Item (Join-Path $programs 'Beat Markers.lnk') -ErrorAction SilentlyContinue
$lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Downbeat.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = $pythonw
$s.Arguments = '-m beatmarkers.server'
$s.WorkingDirectory = $repo
$s.Save()
Write-Host "Shortcut: $lnk (search 'Downbeat' in Start)"
