#!/bin/bash
# Shared userspace finalization for full firmware and standalone trial packaging.
set -euo pipefail
BOARD_DIR="$(cd "$(dirname "$0")" && pwd)"
TP2BMC_DIR="$(cd "$BOARD_DIR/../.." && pwd)"
bash "$TP2BMC_DIR/scripts/stamp-firmware-version.sh" "$TARGET_DIR"
install -D -m 755 "$TP2BMC_DIR/../webui/kernel/S93tp2qos" "$TARGET_DIR/etc/init.d/S93tp2qos"

# /dev/ttyGS0 only exists while the ACM gadget is bound, so a respawn entry
# here makes init log "GS0 respawning too fast" on every boot without a USB
# host. mdev-ttyGS0-getty runs the getty instead; drop the entry incremental
# builds may still carry.
if [ -e "${TARGET_DIR}/etc/inittab" ]; then
	sed -i '/^GS0::/d' "${TARGET_DIR}/etc/inittab"
fi

# Bill of materials helper: every per-package build directory under output/build/
# (names are usually <pkg>-<upstream-version>). Present on the flashed BMC at:
#   /usr/share/doc/turing-pi-bmc/buildroot-output-build-dir-listing.txt
docdir="${TARGET_DIR}/usr/share/doc/turing-pi-bmc"
mkdir -p "${docdir}"
builddir=${TP2_BUILD_DIR:-$(dirname "${TARGET_DIR}")/build}
if [[ -d "$builddir" ]]; then
	{
		echo "Turing Pi BMC — Buildroot output/build directory listing"
		echo "One line per directory under the Buildroot output build tree."
		echo "Typical pattern: <package-name>-<upstream-version> (see Buildroot manual)."
		echo "host-* entries are host tools; most other lines are target rootfs inputs."
		echo "Generated at rootfs image assembly."
		echo ""
		ls -1 "$builddir" | LC_ALL=C sort -f
	} > "${docdir}/buildroot-output-build-dir-listing.txt"
else
	echo "Build directory missing ($builddir), BOM listing skipped." \
		> "${docdir}/buildroot-output-build-dir-listing.txt"
fi

# Logging: only Buildroot S01syslogd + S02klogd (/etc/default/syslogd for -R).
rm -f "${TARGET_DIR}/etc/init.d/S01syslog"

# Overlay checkout may drop +x; rcS execs init scripts — must be 755 on erofs.
find "${TARGET_DIR}/etc/init.d" -maxdepth 1 -name 'S*' -exec chmod 755 {} + 2>/dev/null || true

# A per-file list here goes stale silently: a script added to the overlay ships
# non-executable and only fails at runtime. Cover every overlay file that starts
# with a shebang instead.
while IFS= read -r src; do
	IFS= read -r shebang < "$src" || continue
	[[ "$shebang" == '#!'* ]] || continue
	dst="${TARGET_DIR}${src#"${BOARD_DIR}/overlay"}"
	if [[ -f "$dst" ]]; then
		chmod 755 "$dst"
	fi
done < <(find "${BOARD_DIR}/overlay" -type f)

# #225: mdev hooks for /dev/disk/by-tpi/nodeN (block + USB hub port remove).
mdev_script="mdev-tpi-msd-symlink"
mconf="${TARGET_DIR}/etc/mdev.conf"
chmod 755 "${TARGET_DIR}/usr/bin/${mdev_script}" 2>/dev/null || true
if [ -f "${mconf}" ]; then
	# Idempotent: drop corrupt/duplicate hooks (must invoke @/usr/bin/..., not a host path).
	sed -i '\|tp2bmc/board.*mdev-tpi-msd-symlink|d' "${mconf}"
	sed -i 's/root:usb/root:root/g' "${mconf}"
	sed -i '/# mdev-tpi-msd-symlink (#225)/d' "${mconf}"
	sed -i '/# mdev-tpi-msd-usb (#225)/d' "${mconf}"
	sed -i '/sd\[a-z\].*mdev-tpi-msd-symlink/d' "${mconf}"
	sed -i '/[12]-1\\.[1-4].*mdev-tpi-msd-symlink/d' "${mconf}"
	if ! grep -q '@/usr/bin/mdev-tpi-msd-symlink' "${mconf}"; then
		printf '\n# mdev-tpi-msd-symlink (#225)\nsd[a-z]\troot:disk\t660\t@/usr/bin/%s\n' \
			"${mdev_script}" >>"${mconf}"
		printf '# mdev-tpi-msd-usb (#225) — stale by-tpi on hub port disconnect\n' >>"${mconf}"
		# root:root — there is no "usb" group in Buildroot; root:usb breaks mdev -s.
		printf '1-1\\.[1-4](:.*)?\troot:root\t660\t@/usr/bin/%s\n' "${mdev_script}" >>"${mconf}"
		printf '2-1\\.[1-4](:.*)?\troot:root\t660\t@/usr/bin/%s\n' "${mdev_script}" >>"${mconf}"
	fi
fi

# USB-gadget serial console: run a getty only while /dev/ttyGS0 exists.
chmod 755 "${TARGET_DIR}/usr/bin/mdev-ttyGS0-getty" 2>/dev/null || true
chmod 755 "${TARGET_DIR}/etc/init.d/S11bmc-otg" 2>/dev/null || true
chmod 755 "${TARGET_DIR}/etc/init.d/S35iptables" 2>/dev/null || true
if [ -f "${TARGET_DIR}/etc/sudoers.d/turing" ]; then
	chmod 440 "${TARGET_DIR}/etc/sudoers.d/turing"
fi
if [ -f "${mconf}" ]; then
	sed -i '/# mdev-ttyGS0-getty/d' "${mconf}"
	sed -i '/ttyGS0.*mdev-ttyGS0-getty/d' "${mconf}"
	# '*' runs the helper on both add and remove; it reads $ACTION.
	printf '\n# mdev-ttyGS0-getty — USB-OTG serial console\nttyGS0\troot:root\t660\t*/usr/bin/mdev-ttyGS0-getty\n' \
		>>"${mconf}"
fi

# Rootfs size snapshot (NAND / 370 LEB budget).
if [[ -d "${TARGET_DIR}" ]]; then
	{
		echo "Turing Pi BMC — staged rootfs size (Buildroot TARGET_DIR)"
		echo "Generated at rootfs image assembly."
		echo ""
		du -sh "${TARGET_DIR}"
		echo ""
		echo "Top-level directories:"
		du -h -d 1 "${TARGET_DIR}" 2>/dev/null | LC_ALL=C sort -hr
		echo ""
		echo "Largest paths under usr/ and lib/ (if present):"
		du -h "${TARGET_DIR}/usr" "${TARGET_DIR}/lib" 2>/dev/null | LC_ALL=C sort -hr | sed -n '1,25p'
	} >"${docdir}/rootfs-staged-size.txt"
fi
