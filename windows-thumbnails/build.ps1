# Builds the thumbnail DLL, then the one-file installer that embeds it.
# Output: windows-thumbnails\dist\3DViewer-Thumbnails-Setup.exe
# Failures are detected by exit code: cargo prints progress and warnings on stderr, which
# Windows PowerShell 5.1 would otherwise treat as errors.
Set-Location $PSScriptRoot -ErrorAction Stop

cargo build --release --locked -p viewer3d_thumbs --lib
if ($LASTEXITCODE) { exit $LASTEXITCODE }
cargo build --release --locked -p setup
if ($LASTEXITCODE) { exit $LASTEXITCODE }

New-Item -ItemType Directory -Force dist -ErrorAction Stop | Out-Null
Copy-Item target\release\3DViewer-Thumbnails-Setup.exe dist\ -Force -ErrorAction Stop
Get-Item dist\3DViewer-Thumbnails-Setup.exe | Select-Object Name, Length
