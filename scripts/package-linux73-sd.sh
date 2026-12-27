#!/usr/bin/env bash
# Offline SD trial using the working QoS userspace and a separate ARM kernel.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
board="$repo/tp2bmc/board/tp2bmc"
version=7.3.11
if [[ ${1:-} != --inside ]]; then
    [[ $# == 4 && ! -e $4 ]] || {
        echo "Usage: $0 buildroot/output base.tpu built-linux-7.3.11 new-directory" >&2
        exit 2
    }
    export ARCH=arm CROSS_COMPILE="${CROSS_COMPILE:?Set the ARM EABI cross prefix}"
    output=$(realpath "$1")
    export PATH="$output/host/bin:$output/host/sbin:$PATH"
    # The generic Buildroot host mkimage may have no FIT hash algorithms.
    # Use the tool built alongside the U-Boot that will verify this FIT.
    source "$board/uboot_build_dir.sh"
    pin=$(tp2bmc_uboot_pin "$repo/tp2bmc/configs/tp2bmc_defconfig")
    uboot=$(tp2bmc_uboot_resolve_dir "$output/build" "$pin")
    export FIT_MKIMAGE="$uboot/tools/mkimage"
    test -x "$FIT_MKIMAGE"
    base=$(realpath "$2")
    linux=$(realpath "$3")
    dest=$(realpath -m "$4")
    echo "792fb94868bc2e65941c1ac44bbcf9da0a0b5ab878b09543653c2b648825e127  $base" | sha256sum -c -
    [[ $(<"$linux/include/config/kernel.release") == "$version" ]]
    work=$(mktemp -d)
    trap 'rm -rf -- "$work"' EXIT
    mkdir "$work/rockusb"
    cp "$repo"/tp2bmc/package/rockusb/{Makefile,rockusb.c} "$work/rockusb/"
    make -C "$linux" M="$work/rockusb" modules
    make -C "$linux" modules_install INSTALL_MOD_PATH="$work/mods" INSTALL_MOD_STRIP=1
    make -C "$linux" M="$work/rockusb" modules_install INSTALL_MOD_PATH="$work/mods" INSTALL_MOD_STRIP=1
    rm -f "$work/mods/lib/modules/$version/"{build,source}
    depmod -b "$work/mods" "$version"
    for mod in rockusb iptable_mangle ip6_tables ip6table_filter ip6table_mangle; do
        [[ $(modinfo -b "$work/mods" -k "$version" -F vermagic "$mod") == "$version "* ]]
    done
    fakeroot bash "$0" --inside "$work" "$base" "$linux"
    mkdir "$work/result"
    bash "$repo/scripts/build-uboot-sd.sh" "$output" "$work/trial.erofs" "$work/result/TP2-SD-TEST-Linux-$version.img"
    cp "$work/linux73.itb" "$work/result/"
    # Keep the exact EROFS for the U-Boot 2024 trial and later userspace builds.
    cp "$work/trial.erofs" "$work/result/TP2-OTA-TRIAL-Uboot2024-Linux$version-BR2026.08.tpu"
    tar -C "$work/mods/lib/modules" --owner=0 --group=0 -czf "$work/result/modules-$version.tar.gz" "$version"
    (cd "$work/result" && sha256sum linux73.itb modules-*.tar.gz *.tpu > SHA256SUMS)
    mkdir -p "$(dirname "$dest")"
    mkdir "$dest"
    cp "$work/result/"* "$dest/"
    (cd "$dest" && sha256sum -c SHA256SUMS && sha256sum -c ./*.img.sha256)
    exit 0
fi

cd "$2"
base=$3 linux=$4
fsck.erofs --preserve --extract=tree "$base"
test -u tree/usr/bin/sudo
test -u tree/bin/busybox
mv tree/lib/modules/6.18.50 old-modules
cp -a "mods/lib/modules/$version" tree/lib/modules/
chown -R 0:0 "tree/lib/modules/$version"
cp "$linux/arch/arm/boot/zImage" .
cp "$linux"/arch/arm/boot/dts/sun8i-t113s-turing-pi2-v{2.4,2.5,2.5.1,2.5.2}.dtb .
locked=sun8i-t113s-turing-pi2-locked.dtb
dtc -@ -I dts -O dtb -o "$locked" "$board/${locked%.dtb}.dts"
for dtb in sun8i-t113s-turing-pi2-v*.dtb; do
    fdtoverlay -i "$dtb" -o merged.dtb "$locked"
    flash=$(fdtget merged.dtb /__symbols__ flash0)
    i2c=$(fdtget merged.dtb /__symbols__ i2c2)
    fdtget merged.dtb "$flash/partitions/partition@0" read-only >/dev/null
    fdtget merged.dtb "$i2c/eeprom@50" read-only >/dev/null
    fdtget merged.dtb /thermal-zones/cpu-thermal thermal-sensors >/dev/null
done
cp "$board/turing-pi2.its" trial.its
"$FIT_MKIMAGE" -E -f trial.its linux73.itb
for v in 2.4.0 2.5.0 2.5.1 2.5.2; do
    [[ $(fdtget linux73.itb "/configurations/config-v$v" kernel) == kernel7_3 ]]
done
cat linux73.itb > tree/boot/turing-pi2.itb
mkfs.erofs -zlz4hc,12 -d1 trial.erofs tree
bytes=$(stat -c %s trial.erofs)
echo "EROFS: $bytes bytes"
(( bytes <= 45880 * 1024 ))
fsck.erofs --preserve --extract=roundtrip trial.erofs
for dir in tree roundtrip; do
    (
        cd "$dir"
        find . -printf '%p %m %U %G %y %l\n' | LC_ALL=C sort
        find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum
    ) > "$dir.manifest"
done
cmp tree.manifest roundtrip.manifest
