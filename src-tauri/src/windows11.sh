#!/bin/bash
# Launched in the VM directory. All values are positional arguments.
set -euo pipefail
umask 077
runtime=$(wslpath -u "$1")/usr
name=$2 ram=$3 cores=$4 network=$5 accel=$6 media=$7
libs=$runtime/lib/x86_64-linux-gnu
export LD_LIBRARY_PATH="$libs:$libs/swtpm:$libs/pulseaudio"
export QEMU_MODULE_DIR="$libs/qemu"
export QEMU_AUDIO_DRV=none
fw=$runtime/share/OVMF
ulimit -c 0
sealed=${8:-legacy}
tpm_args=()
secret_args=()
disk=file=disk.qcow2,format=qcow2,if=ide,index=0
if [[ $sealed == sealed ]]; then
    IFS= read -r diskkey
    IFS= read -r tpmkey
    [[ $diskkey =~ ^[0-9a-f]{64}$ && $tpmkey =~ ^[0-9a-f]{64}$ ]] || exit 1
    exec 3< <(printf '%s' "$tpmkey")
    unset tpmkey
    tpm_args=(--key fd=3,mode=aes-256-cbc,format=hex)
    secret_args=(-object secret,id=mtkey,file=/dev/fd/4)
    disk+=,encrypt.key-secret=mtkey
fi
[[ -x "$runtime/bin/swtpm" && -f "$fw/OVMF_VARS_4M.ms.fd" ]] || { echo 'Run Setup-Windows11.ps1 to install the WSL runtime.' >&2; exit 1; }
[[ -n "$DISPLAY" ]] || { echo 'Enable WSLg to show the guest desktop.' >&2; exit 1; }
[[ -f disk.qcow2 ]] || exit 1
exec 9>win11.lock
flock -n 9 || { echo 'VM already open' >&2; exit 1; }
if [[ -f security-initialized || -e tpm/tpm2-00.permall ]]; then
    [[ -s secure-vars.fd && -s tpm/tpm2-00.permall ]] || { echo 'Missing TPM or firmware state. Restore the VM backup before booting.' >&2; exit 1; }
fi
if [[ ! -e secure-vars.fd ]]; then
    cp "$fw/OVMF_VARS_4M.ms.fd" secure-vars.tmp
    mv secure-vars.tmp secure-vars.fd
fi
mkdir -p tpm
socket=$(mktemp -d /tmp/moonterm-vtpm.XXXXXXXX)
"$runtime/bin/swtpm" socket --tpm2 "${tpm_args[@]}" --tpmstate dir=tpm --ctrl "type=unixio,path=$socket/control" --terminate &
pid=$!
if [[ $sealed == sealed ]]; then
    exec 3<&-
    exec 4< <(printf '%s' "$diskkey")
    unset diskkey
fi
cleanup(){
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    rm -f "$socket/control"
    rmdir "$socket"
}
trap cleanup EXIT
for i in {1..150}; do
    [[ -S $socket/control ]] && break
    kill -0 "$pid" || exit 1
    sleep .02
done
[[ -S $socket/control ]] || { echo 'TPM startup timed out.' >&2; exit 1; }
cpu=max
if [[ $accel == auto && -w /dev/kvm && -r /dev/kvm ]]; then
    accel=kvm
    cpu=host
else
    accel=tcg
fi
args=()
if [[ $media != - ]]; then
    iso=$(wslpath -u "$media")
    args+=(-drive "file=${iso//,/,,},format=raw,media=cdrom,readonly=on,if=ide,index=2" -boot order=c,once=d,menu=on)
else
    args+=(-boot order=c,menu=on)
fi
code=$fw/OVMF_CODE_4M.secboot.fd
"$runtime/bin/qemu-system-x86_64" -L "$runtime/share/qemu" -L "$runtime/share/seabios" \
    -name "$name" -machine q35,smm=on,dump-guest-core=off -global ICH9-LPC.disable_s3=1 -global ICH9-LPC.disable_s4=1 -accel "$accel" -cpu "$cpu" \
    -smp "$cores,sockets=1,cores=$cores,threads=1" -m "$ram" \
    -global driver=cfi.pflash01,property=secure,value=on \
    -drive "if=pflash,unit=0,format=raw,readonly=on,file=${code//,/,,}" \
    -drive if=pflash,unit=1,format=raw,file=secure-vars.fd \
    -chardev "socket,id=vtpm,path=$socket/control" \
    -tpmdev emulator,id=tpm0,chardev=vtpm -device tpm-crb,tpmdev=tpm0 \
    -display gtk,zoom-to-fit=on -vga std -device qemu-xhci -device usb-tablet \
    -nic "$network" "${secret_args[@]}" -drive "$disk" \
    "${args[@]}" -qmp stdio
if [[ -s tpm/tpm2-00.permall ]]; then touch security-initialized; fi
