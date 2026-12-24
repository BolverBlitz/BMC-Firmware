#!/bin/bash
# Use a fresh Linux 6.18.50 source tree and the TP2 v2.3.0 tag.
set -euo pipefail
[[ $# == 3 || ( $# == 4 && $4 == --thermal ) ]] || { echo "usage: $0 Linux-tree firmware-tree running.config [--thermal]"; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
fw=$(realpath "$2")/tp2bmc
cfg=$(realpath "$3")
cd "$1"
export ARCH=arm
: "${CROSS_COMPILE:?Set CROSS_COMPILE to the ARM GNU toolchain prefix}"
export CROSS_COMPILE
[[ $(make -s kernelversion) = 6.18.50 ]]
[[ ! -e drivers/net/dsa/realtek/rtl8370mb_tp2.h ]]
for series in generic/i2c generic/pwm generic/thermal net-dsa tp2/gpio tp2/power tp2/tpi-smi-mux; do
    for patch in "$fw"/patches/linux/"$series"/*.patch; do
        patch --batch --forward -p1 < "$patch"
    done
done
patch --batch --forward -p1 < "$here/wiring.patch"
install -m 644 "$here/rtl8370mb_tp2.h" drivers/net/dsa/realtek/
cp "$cfg" .config
make olddefconfig
for option in SUN8I_THERMAL THERMAL_OF NVMEM_SUNXI_SID; do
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
test "$(cat include/config/kernel.release)" = 6.18.50
