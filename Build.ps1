[CmdletBinding()]
param(
  [string]$SigningThumbprint,
  [switch]$Test,
  [switch]$VersionedRelease,
  [switch]$RestoreUi
)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$previousFlags=$env:CARGO_ENCODED_RUSTFLAGS
Push-Location $PSScriptRoot
try {
  # Rust panic locations can otherwise embed the build machine's user profile.
  $flags = if ($previousFlags) { @($previousFlags -split [char]31) }
    elseif ($env:RUSTFLAGS) { @($env:RUSTFLAGS -split '\s+' | Where-Object { $_ }) }
  $env:CARGO_ENCODED_RUSTFLAGS = (@($flags | Where-Object { $_ }) + @(
    "--remap-path-prefix=$env:USERPROFILE=/user"
    "--remap-path-prefix=$PSScriptRoot=/moonterm"
  )) -join [char]31
  if (Test-Path -LiteralPath '.tooling\cargo\bin\cargo.exe') {
    $env:CARGO_HOME=Join-Path $PSScriptRoot '.tooling\cargo'
    $env:RUSTUP_HOME=Join-Path $PSScriptRoot '.tooling\rustup'
    $env:Path="$env:CARGO_HOME\bin;$env:Path"
  }
  Push-Location ui
  try {
    if (Test-Path ..\.tooling\npm\node_modules\.bin\npm.cmd) {
      $env:Path="$(Resolve-Path ..\.tooling\npm\node_modules\.bin);$env:Path"
    }
    if ($RestoreUi -or !(Test-Path -LiteralPath 'node_modules\.bin\tsc.cmd')) {
      npm ci --ignore-scripts --no-audit --no-fund
    }
    if ($Test) { npm test }
    npm run build
  } finally { Pop-Location }
  $manifest='src-tauri\Cargo.toml'
  if ($Test) {
    if (!(Test-Path -LiteralPath '.testenv\Scripts\python.exe')) {
      python -m venv .testenv
      & .\.testenv\Scripts\python.exe -m pip install -r tests\requirements.txt
    }
    cargo test --manifest-path $manifest --release --locked
    cargo build --manifest-path $manifest --release --locked --features fixture
    & .\.testenv\Scripts\python.exe -X utf8 tests\run.py --check-zapx
    & .\.testenv\Scripts\python.exe -X utf8 tests\run.py --check-workspace
    & .\.testenv\Scripts\python.exe -X utf8 tests\run.py --check-portable
    & .\.testenv\Scripts\python.exe -X utf8 tests\run.py --check-login
    & .\.testenv\Scripts\python.exe -X utf8 tests\run.py --check-root
    & .\.testenv\Scripts\python.exe -X utf8 tests\run.py --check-terminal
    & .\.testenv\Scripts\python.exe -X utf8 tests\run.py --check-connections
    & .\.testenv\Scripts\python.exe -X utf8 tests\run.py
  }
  # The shipping executable always comes from a build without the fixture feature.
  cargo build --manifest-path $manifest --locked --release
  $compiled=Join-Path $PSScriptRoot 'src-tauri\target\release\moonterm.exe'
  $bytes=[IO.File]::ReadAllBytes($compiled)
  foreach ($encoding in @([Text.Encoding]::UTF8,[Text.Encoding]::Unicode)) {
    if ($encoding.GetString($bytes).Replace('/','\').Contains($env:USERPROFILE,[StringComparison]::OrdinalIgnoreCase)) {
      throw 'Local profile path detected in compiled executable. Do not distribute this build.'
    }
  }
  if (!$SigningThumbprint) {
    Write-Output "Unsigned build at $compiled"
    return
  }
  if ($SigningThumbprint -notmatch '^[a-fA-F0-9]{40}$') {throw 'Expected a certificate thumbprint.'}
  $cert=Get-Item -LiteralPath "Cert:\CurrentUser\My\$SigningThumbprint"
  if (!$cert.HasPrivateKey -or $cert.NotAfter -le (Get-Date)) {throw 'A current code signing certificate with its private key is required.'}
  $tool=Get-ChildItem -LiteralPath "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Recurse -Filter 'signtool.exe' |
    Where-Object FullName -Like '*\x64\signtool.exe' | Sort-Object FullName -Descending | Select-Object -First 1
  if (!$tool) {throw 'Windows SDK x64 SignTool not found.'}
  $destination=Join-Path $PSScriptRoot 'release'
  if ($VersionedRelease) {
    $productVersion=(Get-Item -LiteralPath $compiled).VersionInfo.ProductVersion
    if ($productVersion -notmatch '^\d+\.\d+\.\d+$') {throw 'Invalid release version.'}
    $destination=Join-Path $destination $productVersion
  }
  New-Item -Path $destination -ItemType Directory -Force | Out-Null
  $staged=Join-Path $PSScriptRoot 'src-tauri\target\release\MoonTerm.signed.exe'
  Copy-Item -LiteralPath $compiled -Destination $staged -Force
  & $tool.FullName sign /s My /sha1 $SigningThumbprint /fd SHA256 /d 'MoonTerm' $staged
  Export-Certificate -Cert $cert -FilePath "$destination\MoonTerm-Publisher.cer" -Force | Out-Null
  Copy-Item -LiteralPath Verify-MoonTerm.ps1 -Destination $destination -Force
  & "$destination\Verify-MoonTerm.ps1" -Path $staged | Format-List
  $target=Join-Path $destination 'MoonTerm.exe'
  Copy-Item -LiteralPath $staged -Destination $target -Force
  $hash=Get-FileHash -LiteralPath $target -Algorithm SHA256
  "$($hash.Hash.ToLowerInvariant())  MoonTerm.exe" | Set-Content -LiteralPath "$destination\SHA256SUMS.txt" -Encoding ascii
  node notices.mjs $destination
  if(Test-Path -LiteralPath 'README.md'){Copy-Item -LiteralPath 'README.md' -Destination $destination -Force}
} finally { $env:CARGO_ENCODED_RUSTFLAGS=$previousFlags; Pop-Location }

