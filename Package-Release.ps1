#requires -Version 7.2
# Build.ps1 signs locally. Packaging never exports a private key or sends files.
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[0-9a-fA-F]{40}$')]
    [string]$SigningThumbprint
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Push-Location -LiteralPath $PSScriptRoot
try {
    if (!(Test-Path -LiteralPath .git)) { throw 'Package from the Git checkout.' }
    if (git status --porcelain --untracked-files=normal) {
        throw 'Commit the release files and review untracked files before packaging.'
    }
    $commit = git rev-parse --verify HEAD
    if ($LASTEXITCODE -or !$commit) { throw 'Missing release commit.' }
    $version = (Get-Content -Raw -LiteralPath src-tauri/tauri.conf.json | ConvertFrom-Json).version
    if ($version -notmatch '^\d+\.\d+\.\d+$' -or
        (Get-Content -Raw -LiteralPath ui/package.json | ConvertFrom-Json).version -ne $version) {
        throw 'Check the desktop and UI versions.'
    }
    $release = Join-Path $PSScriptRoot "release/$version"
    $exe = Get-Item -LiteralPath "$release/MoonTerm.exe"
    if ($exe.VersionInfo.ProductVersion -ne $version) { throw 'Wrong executable version.' }
    $check = & ./Verify-MoonTerm.ps1 -Path $exe.FullName -Certificate "$release/MoonTerm-Publisher.cer"
    if ($check.Signature -ne 'Verified' -or $check.Thumbprint -ne $SigningThumbprint) {
        throw 'Signature verification failed or unexpected publisher.'
    }
    if ([Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($exe.FullName)).Contains('MOON_TEST')) {
        throw 'Test executable detected. Build the shipping target.'
    }
    $exeHash = $check.FileSHA256.ToLowerInvariant()
    if (!((Get-Content -Raw -LiteralPath TEST-RESULTS.md).Contains($exeHash))) {
        throw 'Document the verified build digest in TEST-RESULTS.md before packaging.'
    }
    $output = Join-Path $release 'assets'
    if (Test-Path -LiteralPath $output) { throw "Existing assets preserved at $output. Use a fresh release version." }
    $stage = Join-Path $release ('.pack-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $stage | Out-Null
    $sourceName = "MoonTerm-$version-source.zip"
    $portableName = "MoonTerm-$version-win-x64.zip"
    git archive --format=zip --prefix=MoonTerm/ "--output=$stage/$sourceName" $commit
    if ($LASTEXITCODE) { throw 'Source archive failed.' }
    Copy-Item -LiteralPath $exe.FullName -Destination "$stage/MoonTerm.exe"

    $package = [IO.Compression.ZipFile]::Open("$stage/$portableName", [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in 'MoonTerm.exe','MoonTerm-Publisher.cer','THIRD-PARTY-NOTICES.txt','SHA256SUMS.txt') {
            $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($package, "$release/$file", $file)
        }
        foreach ($file in 'README.md','GUIDE.md','RELEASING.md','TEST-RESULTS.md','Verify-MoonTerm.ps1',
                           'ui/src/logo.svg','docs/images/home.png','docs/images/four.png','docs/images/fleet.png') {
            $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($package, "$PSScriptRoot/$file", $file)
        }
    } finally { $package.Dispose() }

    $digest = [Security.Cryptography.SHA256]::Create()
    try {
        foreach ($name in $portableName,$sourceName) {
            $zip = [IO.Compression.ZipFile]::OpenRead("$stage/$name")
            try {
                if ($name -eq $portableName) {
                    $stream = $zip.GetEntry('MoonTerm.exe').Open()
                    try {
                        if ([Convert]::ToHexString($digest.ComputeHash($stream)) -ne $exeHash) { throw 'EXE mismatch.' }
                    } finally { $stream.Dispose() }
                    if (!$zip.GetEntry('GUIDE.md')) { throw 'Missing guide.' }
                } else {
                    foreach ($required in 'Build.ps1','src-tauri/Cargo.lock','ui/package-lock.json','ui/src/app.ts','src-tauri/src/main.rs') {
                        if (!$zip.GetEntry("MoonTerm/$required")) { throw "Missing source file $required." }
                    }
                    foreach ($entry in $zip.Entries) {
                        if ($entry.FullName -match '(^|/)(\.env([./]|$)|\.local-test|\.tooling/|tests/tmp/|release/|node_modules/|target/|ai-runtime/)|\.(exe|ppk|pfx|p12|pem|key|sqlite\d*|db|gguf|zip)$') {
                            throw "Review unexpected source entry $($entry.FullName)."
                        }
                    }
                }
            } finally { $zip.Dispose() }
        }
    } finally { $digest.Dispose() }
    $sums = foreach ($name in 'MoonTerm.exe',$portableName,$sourceName) {
        $hash = (Get-FileHash -LiteralPath "$stage/$name" -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $name"
    }
    $sums | Set-Content -LiteralPath "$stage/SHA256SUMS.txt" -Encoding ascii
    Rename-Item -LiteralPath $stage -NewName 'assets'
    Write-Output "Release v$version from $commit"
    Get-ChildItem -LiteralPath $output -File | Select-Object Name, Length, FullName
} finally { Pop-Location }
