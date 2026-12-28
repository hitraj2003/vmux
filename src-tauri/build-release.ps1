# Builds the Windows installer without the builder's user folder in the executable's file paths.
# Each replacement also covers CARGO_TARGET_DIR and the source folder when they are under the user folder.
$ErrorActionPreference = 'Stop'
$separator = [char]0x1f
$env:CARGO_ENCODED_RUSTFLAGS = "--remap-path-prefix=$env:USERPROFILE=~", '-Clink-arg=/PDBALTPATH:%_PDB%' -join $separator
# Updater signature: the key stays outside the repository. Builds fail without it, so no unsigned update ships.
if (-not $env:TAURI_SIGNING_PRIVATE_KEY) { $env:TAURI_SIGNING_PRIVATE_KEY = Join-Path $env:USERPROFILE '.tauri\vmux-updater.key' }
if (-not (Test-Path $env:TAURI_SIGNING_PRIVATE_KEY) -and $env:TAURI_SIGNING_PRIVATE_KEY -notmatch '^\S{100,}$') { throw "Updater signing key not found: $env:TAURI_SIGNING_PRIVATE_KEY" }
if ($null -eq $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) { $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '' }
Push-Location (Split-Path $PSScriptRoot)
try { cargo tauri build --bundles nsis; if ($LASTEXITCODE) { throw "Build failed with exit code $LASTEXITCODE" } }
finally { Pop-Location }
