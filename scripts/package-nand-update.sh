#!/usr/bin/env bash
# Refresh bmcd and the UI on the hardware-tested 2026.11 installer.
# This script only creates files. Nothing is written to a device.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
board="$repo/tp2bmc/board/tp2bmc"
if [[ ${1:-} != --inside ]]; then
    mode=both
    if [[ ${1:-} == --ota-only ]]; then
        mode=ota
        shift
    fi
    if [[ $# != 5 || -e $5 || -L $5 ]]; then
        echo "Usage: $0 [--ota-only] uboot-output previous-INSTALL-ERASE.img stripped-arm-bmcd ui-dist new-directory" >&2
        exit 2
    fi
    output=$(realpath "$1")
    base=$(realpath "$2")
    daemon=$(realpath "$3")
    ui=$(realpath "$4")
    dest=$(realpath -m "$5")
    commit=$(git -C "$repo" rev-parse HEAD)
    export PATH="$output/host/bin:$output/host/sbin:$PATH"
    echo "c9a8763e49f32c8e9a230b57102886291a46febbd5cbf9c1275e1381c18ed119  $base" | sha256sum -c -
    test -s "$ui/index.html"
    test -z "$(find "$ui" ! -type d ! -type f -print -quit)"
    grep -Fql "$commit" "$ui"/assets/*.js
    LC_ALL=C readelf -h "$daemon" | grep -Eq 'Machine: +ARM$'
    grep -aqF '/proc/device-tree/chosen/u-boot,version' "$daemon"
    work=$(mktemp -d)
    trap 'rm -rf -- "$work"' EXIT
    mkdir "$work/out"
    # The pinned GPT image has p2 at 17 MiB with zero padding after EROFS.
    dd if="$base" of="$work/base.erofs" bs=4096 skip=4352 count=11435 status=none
    echo "33aa3f07842116de3af38123b112cc9429a69448533ec8e92ce90c6c05067633  $work/base.erofs" | sha256sum -c -
    fakeroot bash "$0" --inside "$work" "$daemon" "$ui" "$output" "$mode"
    version=$(<"$repo/tp2bmc/VERSION")
    name="TP2-Linux7.3.11-BR2026.11-Uboot2026.10-${commit:0:10}"
    if [[ $mode == ota ]]; then
        name="TP2-v$version-Linux7.3.11-BR2026.11-Uboot2026.10"
    fi
    ota="$work/out/$name-TRIAL.tpu"
    cp "$work/trial.erofs" "$ota"
    fakeroot bash "$repo/scripts/check-nand-trial.sh" "$ota" 2026.10
    if [[ $mode == both ]]; then
        bash "$repo/scripts/build-uboot-sd.sh" --installer "$output" "$work/install.erofs" \
            "$work/out/$name-INSTALL-ERASE.img"
    fi
    (cd "$work/out" && sha256sum *.tpu > "$(basename "$ota").sha256")
    mkdir -p "$(dirname "$dest")"
    mkdir "$dest"
    cp "$work/out/"* "$dest/"
    (cd "$dest" && sha256sum -c ./*.sha256)
    exit 0
fi

cd "$2"
fsck.erofs --preserve --extract=tree base.erofs
grep -qx 'VERSION_ID=2026.11' tree/usr/lib/os-release
bash "$repo/tp2bmc/scripts/stamp-firmware-version.sh" tree
grep -Fxq "VERSION=v$(<"$repo/tp2bmc/VERSION")" tree/usr/lib/os-release
test -u tree/usr/bin/sudo
test -u tree/bin/busybox
test -x tree/usr/sbin/ubirename
cmp "$board/overlay/sbin/osupdate" tree/sbin/osupdate
tail -c +73 tree/boot/boot.scr.uimg | cmp - "$board/boot.scr"
echo "fda3500bc3518c4cd21e802240d466c4ec25518b6fdd8446185e5c7267a0f770  tree/boot/turing-pi2.itb" | sha256sum -c -
install -m 755 "$3" tree/usr/bin/bmcd
# Keep the IPv4 redirect rule in sync with the daemon in this update.
test -f tree/etc/iptables/rules.v4
test ! -L tree/etc/iptables/rules.v4
cat "$board/overlay/etc/iptables/rules.v4" > tree/etc/iptables/rules.v4
mv tree/srv/bmcd/www old-www
mkdir tree/srv/bmcd/www
cp -R "$4/." tree/srv/bmcd/www/
find tree/srv/bmcd/www -type d -exec chmod 755 {} +
find tree/srv/bmcd/www -type f -exec chmod 644 {} +
for mode in install trial; do
    if [[ $mode == install && $6 == ota ]]; then
        continue
    fi
    if [[ $mode == trial ]]; then
        "$5/build/uboot-2026.10/tools/mkimage" -A arm -T script \
            -d "$board/nand-trial.scr" tree/boot/boot.scr.uimg
    fi
    mkfs.erofs -zlz4hc,12 -d1 "$mode.erofs" tree
    bytes=$(stat -c %s "$mode.erofs")
    echo "$mode EROFS: $bytes bytes"
    (( bytes <= 370 * 126976 ))
    fsck.erofs --preserve --extract="$mode" "$mode.erofs"
    for dir in tree "$mode"; do
        (
            cd "$dir"
            find . -printf '%p %m %U %G %y %l\n' | LC_ALL=C sort
            find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum
        ) > "$dir.manifest"
    done
    cmp tree.manifest "$mode.manifest"
done
