# Builds the Windows installer without the builder's user folder in the executable's file paths.
# Each replacement also covers CARGO_TARGET_DIR and the source folder when they are under the user folder.
$ErrorActionPreference = 'Stop'
$separator = [char]0x1f
$env:CARGO_ENCODED_RUSTFLAGS = "--remap-path-prefix=$env:USERPROFILE=~", '-Clink-arg=/PDBALTPATH:%_PDB%' -join $separator
Push-Location (Split-Path $PSScriptRoot)
try { cargo tauri build --bundles nsis; if ($LASTEXITCODE) { throw "Build failed with exit code $LASTEXITCODE" } }
finally { Pop-Location }
