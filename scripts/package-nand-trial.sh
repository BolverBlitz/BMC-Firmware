#!/usr/bin/env bash
# Offline only. Combine Buildroot userspace with the tested 7.3.11 payload.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
board="$repo/tp2bmc/board/tp2bmc"
if [[ ${1:-} != --inside ]]; then
    [[ $# == 4 && ! -e $4 ]] || {
        echo "Usage: $0 uboot-output userspace.erofs tested-2026.08.tpu new-directory" >&2
        exit 2
    }
    output=$(realpath "$1")
    userspace=$(realpath "$2")
    tested=$(realpath "$3")
    dest=$(realpath -m "$4")
    export PATH="$output/host/bin:$output/host/sbin:$PATH"
    echo "6e2864a1846a305cce2ba2ec1fa45257758da29f85a52f1ee2b87c81f5ef8cc4  $tested" | sha256sum -c -
    work=$(mktemp -d)
    trap 'rm -rf -- "$work"' EXIT
    mkdir -p "$work/out/"{01-SD-Test,02-OTA-Trial,03-NAND-Erase}
    fakeroot bash "$0" --inside "$work" "$userspace" "$tested" "$output"
    name=TP2-Linux7.3.11-BR2026.11
    ota="$work/out/02-OTA-Trial/$name-Uboot2024-TRIAL.tpu"
    cp "$work/trial.erofs" "$ota"
    fakeroot bash "$repo/scripts/check-nand-trial.sh" "$ota"
    bash "$repo/scripts/build-uboot-sd.sh" "$output" "$ota" "$work/out/01-SD-Test/$name-Uboot2026.10-SD-TEST.img"
    bash "$repo/scripts/build-uboot-sd.sh" --installer "$output" "$work/install.erofs" \
        "$work/out/03-NAND-Erase/$name-Uboot2026.10-INSTALL-ERASE.img"
    (cd "$work/out/02-OTA-Trial" && sha256sum *.tpu > "$(basename "$ota").sha256")
    mkdir -p "$(dirname "$dest")"
    mkdir "$dest"
    cp -R "$work/out/." "$dest/"
    for dir in "$dest"/*/; do (cd "$dir" && sha256sum -c ./*.sha256); done
    exit 0
fi

cd "$2"
fsck.erofs --preserve --extract=tree "$3"
fsck.erofs --preserve --extract=reference "$4"
output=$5
grep -qx 'VERSION_ID=2026.11' tree/usr/lib/os-release
test -u tree/usr/bin/sudo
test -u tree/bin/busybox
test -s tree/srv/bmcd/www/index.html
export TARGET_DIR="$PWD/tree" TP2_BUILD_DIR="$(dirname "$3")/../build"
bash "$board/finalize-userspace.sh"
for f in usr/bin/{tpi,bmcd} usr/sbin/sshd sbin/{preinit,mount_overlay,osupdate} etc/init.d/{S94bmcd,S99postupdate}; do
    test -x "tree/$f" || { echo "Missing executable: $f" >&2; exit 1; }
done
mkdir -p tree/boot tree/lib/modules
test ! -e tree/lib/modules/7.3.11
cp -a reference/lib/modules/7.3.11 tree/lib/modules/
cp -a reference/boot/{boot.scr.uimg,turing-pi2.itb} tree/boot/
echo "fda3500bc3518c4cd21e802240d466c4ec25518b6fdd8446185e5c7267a0f770  tree/boot/turing-pi2.itb" | sha256sum -c -
for mode in trial install; do
    if [[ $mode == install ]]; then
        # A fresh NAND installation always includes the new bootloader.
        "$output/build/uboot-2026.10/tools/mkimage" -A arm -T script -d "$board/boot.scr" tree/boot/boot.scr.uimg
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
