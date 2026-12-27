#!/bin/bash
# Keep Buildroot and the standalone cross build on the same board patch series.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
fw=$(realpath "$2")/tp2bmc
version=$3
cd "$1"
wiring=$here/wiring.patch
case $version in
    6.18.50) series_list=(generic/i2c generic/pwm generic/thermal net-dsa) ;;
    7.3.11)
        # D1 thermal and the RTL8365MB bridge/FDB/VLAN backport are upstream.
        series_list=(generic/i2c generic/pwm net-dsa)
        wiring=$here/linux73/wiring.patch
        ;;
    *) echo "Unsupported Linux version: $version" >&2; exit 1 ;;
esac
[[ ! -e drivers/net/dsa/realtek/rtl8370mb_tp2.h ]]
for series in "${series_list[@]}" tp2/gpio tp2/power tp2/tpi-smi-mux tp2/uart; do
    for patch in "$fw"/patches/linux/"$series"/*.patch; do
        if [[ $version == 7.3.11 ]]; then
            case "$series/${patch##*/}" in
                net-dsa/0001-*) continue ;;
                net-dsa/0007-*) patch --batch --forward -p1 < "$here/linux73/stp-errors.patch" ;;
                tp2/uart/0002-*)
                    # The 7.3 THRE wait helper takes an additional argument.
                    sed 's/serial8250_fifo_wait_for_lsr_thre(up, p->fifosize)/serial8250_fifo_wait_for_lsr_thre(up, NULL, p->fifosize)/' "$patch" |
                        patch --batch --forward -p1
                    continue ;;
            esac
        fi
        patch --batch --forward -p1 < "$patch"
    done
done
patch --batch --forward -p1 < "$wiring"
install -m 644 "$here/rtl8370mb_tp2.h" drivers/net/dsa/realtek/
