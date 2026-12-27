#!/bin/bash
# Use a fresh source tree. The legacy trial uses 6.18.50.
set -euo pipefail
[[ $# == 3 || ( $# == 4 && $4 == --thermal ) ]] || { echo "usage: $0 Linux-tree firmware-tree running.config [--thermal]"; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
fw=$(realpath "$2")/tp2bmc
cfg=$(realpath "$3")
cd "$1"
export ARCH=arm
: "${CROSS_COMPILE:?Set CROSS_COMPILE to the ARM GNU toolchain prefix}"
export CROSS_COMPILE
version=$(make -s kernelversion)
if [[ $version == 7.3.11 && $# != 3 ]]; then
    echo "7.3 requires a full build" >&2
    exit 1
fi
bash "$here/patch-linux.sh" "$PWD" "$fw/.." "$version"
cp "$cfg" .config
make olddefconfig
for option in SERIAL_8250_DW SUN8I_THERMAL THERMAL_OF NVMEM_SUNXI_SID; do
    grep -qx "CONFIG_$option=y" .config || { echo "Missing CONFIG_$option=y" >&2; exit 1; }
done
install -m 644 "$fw"/board/tp2bmc/sun8i-t113s-turing-pi2{.dtsi,-v*.dts} arch/arm/boot/dts/
# Match Buildroot's overlay support so the existing locked overlay still resolves.
make -j"${JOBS:-8}" DTC_FLAGS=-@ sun8i-t113s-turing-pi2-v{2.4,2.5,2.5.1,2.5.2}.dtb
if [[ ${4:-} == --thermal ]]; then
    exit 0
fi
make -j"${JOBS:-8}" zImage modules
"${CROSS_COMPILE}nm" vmlinux | grep -E ' tp2_(qos_store|octets_show)$'
test "$(cat include/config/kernel.release)" = "$version"
