#!/bin/bash
# Use a fresh Linux 6.18.50 source tree and the TP2 v2.3.0 tag.
set -euo pipefail
[[ $# == 3 ]] || { echo "usage: $0 Linux-tree firmware-tree running.config"; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
fw=$(realpath "$2")/tp2bmc
cfg=$(realpath "$3")
cd "$1"
export ARCH=arm
: "${CROSS_COMPILE:?Set CROSS_COMPILE to the ARM GNU toolchain prefix}"
export CROSS_COMPILE
[[ $(make -s kernelversion) = 6.18.50 ]]
[[ ! -e drivers/net/dsa/realtek/rtl8370mb_tp2.h ]]
for series in generic/i2c generic/pwm net-dsa tp2/gpio tp2/power tp2/tpi-smi-mux; do
    for patch in "$fw"/patches/linux/"$series"/*.patch; do
        patch --batch --forward -p1 < "$patch"
    done
done
patch --batch --forward -p1 < "$here/wiring.patch"
install -m 644 "$here/rtl8370mb_tp2.h" drivers/net/dsa/realtek/
cp "$cfg" .config
make olddefconfig
make -j"${JOBS:-8}" zImage modules
"${CROSS_COMPILE}nm" vmlinux | grep -E ' tp2_(qos_store|octets_show)$'
test "$(cat include/config/kernel.release)" = 6.18.50
