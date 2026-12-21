# Install only the optional WSL guest runtime. No guest or Windows settings are changed.
$ErrorActionPreference = 'Stop'
$parent = Join-Path $env:LOCALAPPDATA 'MoonTerm\Runtime'
$target = Join-Path $parent 'Win11'
if (Test-Path -LiteralPath $target) {
    throw "Runtime already exists at $target. Back up your existing runtime before replacing it."
}
$stage = Join-Path $parent ("Win11-setup-" + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $stage -Force | Out-Null
$script = @'
set -euo pipefail
test -n "$DISPLAY" || { echo "WSLg is required" >&2; exit 1; }
mkdir packages
cd packages
required=(qemu-system-x86 qemu-system-common qemu-system-gui qemu-system-data seabios ipxe-qemu swtpm swtpm-libs ovmf-generic)
apt-get -s --no-install-recommends install "${required[@]}" | awk '/^Inst / {print $2}' > list
mapfile -t deps < list
apt-get download "${required[@]}" "${deps[@]}"
for pkg in *.deb; do dpkg-deb -x "$pkg" ..; done
cd ..
libs=$PWD/usr/lib/x86_64-linux-gnu
export LD_LIBRARY_PATH=$libs:$libs/swtpm:$libs/pulseaudio
export QEMU_MODULE_DIR=$libs/qemu
usr/bin/swtpm --version
usr/bin/qemu-system-x86_64 -tpmdev help 2>&1 | grep emulator
test -s usr/share/OVMF/OVMF_VARS_4M.ms.fd
test -s usr/share/OVMF/OVMF_CODE_4M.secboot.fd
test -s "$QEMU_MODULE_DIR/ui-gtk.so"
'@
[IO.File]::WriteAllText((Join-Path $stage 'prepare.sh'),$script.Replace([string][char]13,''),[Text.UTF8Encoding]::new($false))
& wsl.exe -d Ubuntu --cd $stage --exec /bin/bash ./prepare.sh
if ($LASTEXITCODE) { throw "Setup failed. Check the Ubuntu 26.04 package index and WSLg. Staged files remain in $stage." }
Move-Item -LiteralPath $stage -Destination $target
Write-Host "Windows 11 guest runtime ready at $target"
