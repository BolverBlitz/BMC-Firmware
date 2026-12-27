#!/usr/bin/env bash
# Package an existing EROFS firmware with the current U-Boot. The default
# image boots from SD. Only --installer adds the NAND installer and marker.
set -euo pipefail
mode=test
if [[ ${1:-} == --installer ]]; then
    mode=installer
    shift
fi
if [[ $# != 3 || ! -d $1/host || ! -f $2 || $3 != *.img || -e $3 || -L $3 ]]; then
    echo "Usage: $0 [--installer] buildroot/output firmware.tpu new.img" >&2
    exit 2
fi
root=$(cd "$(dirname "$0")/.." && pwd)
board="$root/tp2bmc/board/tp2bmc"
output=$(realpath "$1")
firmware=$(realpath "$2")
dest=$(realpath -m "$3")
export PATH="$output/host/bin:$output/host/sbin:$PATH"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"

cp "$output/images/u-boot-sunxi-with-spl.bin" .
cp "$firmware" rootfs.erofs
BUILD_DIR="$output/build" bash "$root/tp2bmc/scripts/validate_spi_boot_stack.sh" \
    "$work/u-boot-sunxi-with-spl.bin"
mkdir -p fat/boot
dump.erofs --cat --path=/boot/turing-pi2.itb rootfs.erofs > fat/boot/turing-pi2.itb
for config in config-v2.4.0 config-v2.5.0 config-v2.5.1 config-v2.5.2 locked; do
    fdtget fat/boot/turing-pi2.itb "/configurations/$config" fdt >/dev/null
done
if [[ $mode == installer ]]; then
    [[ $(basename "$dest") == *INSTALL* ]] || {
        echo "Name the NAND installer image with INSTALL in the filename" >&2
        exit 2
    }
    cp "$board/sdcard_overlay/install.txt" fat/
    mkimage -A arm -T ramdisk -d "$output/images/installer.cpio.gz" fat/boot/install.img
    bootscript=install.scr
else
    bootscript=sd-test.scr
fi
mkimage -A arm -T script -d "$board/$bootscript" fat/boot/boot.scr.uimg
genimage --inputpath . --outputpath . --rootpath fat --config "$board/genimage.cfg"
img=tp2-bmc-firmware-sdcard.img
bash "$root/tp2bmc/scripts/check_sdcard_install_image.sh" "$img" 2 rootfs.erofs
cmp -n "$(stat -c %s u-boot-sunxi-with-spl.bin)" -i 8192:0 "$img" u-boot-sunxi-with-spl.bin
for file in fat/boot/* fat/*.txt; do
    [[ -f $file ]] || continue
    mtype -i "$img@@1048576" "::/${file#fat/}" | cmp - "$file"
done
if [[ $mode == test ]] && { mdir -i "$img@@1048576" ::/install.txt >/dev/null 2>&1 ||
    mdir -i "$img@@1048576" ::/boot/install.img >/dev/null 2>&1; }; then
    echo "Unexpected installer files in SD test image" >&2
    exit 1
fi
mkdir -p "$(dirname "$dest")"
cp "$img" "$dest"
(cd "$(dirname "$dest")" && sha256sum "$(basename "$dest")" > "$dest.sha256")
echo "SD $mode image: $dest"
