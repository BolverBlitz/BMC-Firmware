#!/bin/bash

set -euo pipefail

BOARD_DIR="$(cd "$(dirname "$0")" && pwd)"
TP2BMC_DIR="$(cd "${BOARD_DIR}/../.." && pwd)"
CHECK_SPI_IMG="${TP2BMC_DIR}/scripts/check_spi_boot_image.sh"
# shellcheck source=uboot_build_dir.sh
source "${BOARD_DIR}/uboot_build_dir.sh"

# buildroots uboot-tools are ancient. Use the one from our uboot build.
pin="$(tp2bmc_uboot_pin "${TP2BMC_DIR}/configs/tp2bmc_defconfig")"
if ! uboot_build="$(tp2bmc_uboot_resolve_dir "${BUILD_DIR}" "${pin}")"; then
	echo "${uboot_build}" >&2
	exit 1
fi
mkimage="${uboot_build}/tools/mkimage"
if [[ ! -x "${mkimage}" ]]; then
	echo "error: U-Boot mkimage not found at ${mkimage}" >&2
	exit 1
fi

cd "${0%/*}"
mkdir -p "$TARGET_DIR/boot/"
"$mkimage" -A arm -T script -d boot.scr "$TARGET_DIR/boot/boot.scr.uimg"

# turing-pi2.its incbins DTBs/zImage from BINARIES_DIR. Sync board DTS into the
# kernel tree and build any missing DTBs (e.g. after adding v2.5.2.dts without
# make linux-reconfigure).
linux_bdir=""
for d in "${BUILD_DIR}"/linux-*; do
	[[ -d "$d" ]] || continue
	linux_bdir="$d"
	break
done
if [[ -z "$linux_bdir" ]]; then
	echo "error: linux build dir not found under ${BUILD_DIR}" >&2
	exit 1
fi

linux_dts_dir="${linux_bdir}/arch/arm/boot/dts"
mkdir -p "${linux_dts_dir}"
for f in "${BOARD_DIR}"/sun8i-t113s-turing-pi2*.dts "${BOARD_DIR}"/sun8i-t113s-turing-pi2*.dtsi; do
	[[ -f "$f" ]] || continue
	install -D -m 0644 "$f" "${linux_dts_dir}/$(basename "$f")"
done

cross="${TARGET_CROSS:-${HOST_DIR}/bin/arm-buildroot-linux-gnueabi-}"
kmake=(make -C "${linux_bdir}" ARCH=arm CROSS_COMPILE="${cross}"
	DTC_EXT="${HOST_DIR}/bin/dtc" DTC_FLAGS=-@)

fit_dtbs=(sun8i-t113s-turing-pi2-v2.4.dtb sun8i-t113s-turing-pi2-v2.5.dtb
	sun8i-t113s-turing-pi2-v2.5.1.dtb sun8i-t113s-turing-pi2-v2.5.2.dtb
	sun8i-t113s-turing-pi2-locked.dtb)

need_build=0
for dtb in "${fit_dtbs[@]}"; do
	[[ -f "${linux_dts_dir}/${dtb}" ]] || need_build=1
done
if [[ "$need_build" -eq 1 ]]; then
	"${kmake[@]}" "${fit_dtbs[@]}"
fi

for dtb in "${fit_dtbs[@]}"; do
	src="${linux_dts_dir}/${dtb}"
	if [[ ! -f "$src" ]]; then
		echo "error: failed to build ${src}" >&2
		exit 1
	fi
	if [[ $dtb == *-v*.dtb ]] && ! "${HOST_DIR}/bin/fdtget" "$src" /thermal-zones/cpu-thermal thermal-sensors >/dev/null; then
		echo "error: $dtb lacks the BMC thermal zone. Run make linux-dirclean and rebuild." >&2
		exit 1
	fi
	install -D -m 0644 "$src" "${BINARIES_DIR}/${dtb}"
done
# Always refresh: BINARIES_DIR/zImage survives make linux-dirclean/linux and
# would otherwise leave turing-pi2.itb packing a stale kernel.
install -D -m 0644 "${linux_bdir}/arch/arm/boot/zImage" "${BINARIES_DIR}/zImage"

# LAG fixup helpers are static — verify source + that the object was linked
# (dev_dbg format strings are omitted from release builds; use nm + a durable
# summary string that stays as dev_info).
main_c="${linux_bdir}/drivers/net/dsa/realtek/rtl8365mb_main.c"
lag_c="${linux_bdir}/drivers/net/dsa/realtek/rtl8365mb_lag.c"
lag_o="${linux_bdir}/drivers/net/dsa/realtek/rtl8365mb_lag.o"
linux_stamp="${linux_bdir}/.stamp_built"
vmlinux="${linux_bdir}/vmlinux"

if ! grep -q 'rtl8365mb_port_fdb_add' "$main_c" 2>/dev/null; then
	echo "FAIL: net-dsa/0004 LAG fixup not applied to kernel tree" >&2
	exit 1
fi
if ! grep -q 'rtl8365mb_lag_bridge_isolation_fixup' "$lag_c" 2>/dev/null; then
	echo "FAIL: net-dsa/0004 LAG bridge uplink fixup missing in kernel tree" >&2
	exit 1
fi
for f in "$main_c" "$lag_c"; do
	if [[ -f "$linux_stamp" && "$f" -nt "$linux_stamp" ]]; then
		echo "FAIL: kernel sources newer than last build — run: make linux-dirclean linux" >&2
		exit 1
	fi
done

lag_fixup_ok=0
if [[ -f "$lag_o" ]] && nm "$lag_o" 2>/dev/null | grep -q 'rtl8365mb_lag_bridge_isolation_fixup'; then
	lag_fixup_ok=1
fi
if [[ "$lag_fixup_ok" -ne 1 ]]; then
	for blob in "$vmlinux" "$lag_o"; do
		if [[ -f "$blob" ]] && strings "$blob" 2>/dev/null | grep -qF 'LAG bridge uplink fixup'; then
			lag_fixup_ok=1
			break
		fi
	done
fi
if [[ "$lag_fixup_ok" -ne 1 ]]; then
	echo "FAIL: LAG bridge uplink fixup not in built kernel (expect isolation_fixup in rtl8365mb_lag.o)" >&2
	echo "      Run: make linux-dirclean linux && make target-finalize rootfs-erofs" >&2
	exit 1
fi

cp "$PWD"/*.its "$BINARIES_DIR/"
cd "$BINARIES_DIR"
fit_itb="$BINARIES_DIR/turing-pi2.itb"
"$mkimage" -E -f turing-pi2.its "$fit_itb"
if [ ! -f "$fit_itb" ]; then
	echo "error: mkimage did not create ${fit_itb}" >&2
	exit 1
fi
install -D -m 0644 "$fit_itb" "$TARGET_DIR/boot/turing-pi2.itb"

# SPI cold-boot: must be legacy mkimage @ 0x8000 (b04fcbf / feat/buildroot2025.11 layout).
uboot_img="${BINARIES_DIR}/u-boot-sunxi-with-spl.bin"
if [[ ! -f "${CHECK_SPI_IMG}" ]]; then
	echo "error: missing ${CHECK_SPI_IMG}" >&2
	exit 1
fi
if [[ ! -f "${uboot_img}" ]]; then
	echo "error: missing ${uboot_img} (U-Boot must be built before target-finalize)" >&2
	exit 1
fi
bash "${CHECK_SPI_IMG}" "${uboot_img}"

bash "$BOARD_DIR/finalize-userspace.sh"
