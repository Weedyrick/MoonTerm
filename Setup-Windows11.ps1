# Without -EnableKvm, only install the optional WSL guest runtime.
[CmdletBinding()]
param([switch]$EnableKvm)
$ErrorActionPreference = 'Stop'
if ($EnableKvm) {
    $account = (& wsl.exe -d Ubuntu --exec /usr/bin/id -un)
    if ($LASTEXITCODE -or !$account -or $account -notmatch '^[a-z_][a-z0-9_-]*[$]?$' -or $account -eq 'root') {
        throw 'Set a non-root default account for the Ubuntu distribution first.'
    }
    & wsl.exe -d Ubuntu --exec /usr/bin/test -c /dev/kvm
    if ($LASTEXITCODE) { throw 'No /dev/kvm. Check host CPU virtualization and WSL2 nested virtualization.' }
    & wsl.exe -d Ubuntu --exec /usr/bin/getent group kvm | Out-Null
    if ($LASTEXITCODE) { throw 'Ubuntu has no kvm group. Check your WSL installation.' }
    & wsl.exe -d Ubuntu --exec /usr/bin/test -w /dev/kvm
    if ($LASTEXITCODE) {
        & wsl.exe -d Ubuntu --user root --exec /usr/sbin/usermod -aG kvm -- $account
        if ($LASTEXITCODE) { throw "Unable to grant KVM device access to $account." }
    }
    & wsl.exe -d Ubuntu --exec python3 -c "import os,fcntl; k=os.open('/dev/kvm',os.O_RDWR); assert fcntl.ioctl(k,0xae00,0)==12; v=fcntl.ioctl(k,0xae01,0); os.close(v); os.close(k)"
    if ($LASTEXITCODE) { throw 'KVM creation failed. Check hardware virtualization and start a fresh WSL session.' }
    Write-Host "KVM verified for $account. Restart a stopped Windows 11 VM using Auto."
    return
}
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
