#!/bin/bash
# Build the local U-Boot 2024 trial image from a checked, previously tested base.
# Never opens a device or changes a running BMC.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
if [[ ${1:-} != --inside ]]; then
    [[ $# == 5 || ( $# == 6 && $6 == --thermal && $2 != --keep-kernel ) ]] ||
        { echo "usage: $0 base.tpu patched-linux-tree|--keep-kernel arm-bmcd ui-dist output.tpu [--thermal]"; exit 1; }
    mode=${6:-full}
    if [[ $2 == --keep-kernel || $mode == --thermal ]]; then
        # Exact rootfs read back from the running board on 2026-12-23.
        expected=d64233fbec1d7d458df5b2e6380562dc86c5e3a92d9b868739417d822ffa39b0
    else
        expected=7202f37df19866417f099ce50de376439e27a129bf02919069a63410577e7ecd
    fi
    echo "$expected  $1" | sha256sum -c -
    work=$(mktemp -d)
    echo "Staging under $work"
    if [[ $2 == --keep-kernel ]]; then
        mode=--keep-kernel
        linux=--keep-kernel
    else
        linux=$(realpath "$2")
        lib=$linux/scripts/dtc/libfdt
        gcc -shared -fPIC -O2 -I"$lib" "$lib"/*.c -o "$work/libfdt.so"
    fi
    exec fakeroot bash "$0" --inside "$work" "$(realpath "$1")" "$linux" "$(realpath "$3")" "$(realpath "$4")" "$(realpath -m "$5")" "$mode"
fi
shift
work=$1 base=$2 linux=$3 daemon=$4 web=$5 out=$6 mode=$7
cd "$work"
test ! -e "$out"
test -s "$web/index.html"
test -z "$(find "$web" -type l -print -quit)"
fsck.erofs --preserve --extract=tree "$base"
test -u tree/usr/bin/sudo
test -u tree/bin/busybox
test -d tree/srv/bmcd/www
test ! -L tree/srv/bmcd/www
mv tree/srv/bmcd/www original-ui
mkdir -m 755 tree/srv/bmcd/www
cp -R "$web"/. tree/srv/bmcd/www/
find tree/srv/bmcd/www -type d -exec chmod 755 {} +
find tree/srv/bmcd/www -type f -exec chmod 644 {} +
chown -R 0:0 tree/srv/bmcd/www
install -m 755 "$daemon" tree/usr/bin/bmcd
if [[ $mode != full ]]; then
    fsck.erofs --preserve --extract=reference "$base"
fi
if [[ $mode != --keep-kernel ]]; then
    bash "$here/../../tp2bmc/scripts/stamp-firmware-version.sh" tree
    python3 "$here/fit.py" "$work/libfdt.so" tree/boot/turing-pi2.itb "$linux/arch/arm/boot" "$mode"
fi
if [[ $mode == full ]]; then
    test "$(cat "$linux/include/config/kernel.release")" = 6.18.50
    grep -aq tp2_qos_store "$linux/vmlinux"
    firmware_overlay="$here/../../tp2bmc/board/tp2bmc/overlay"
    # Keep the bond setup and boot helpers in sync with the new DSA driver.
    for helper in etc/init.d/S41bond-br0-dhcp etc/network/tp2-{bond-up,net-config,lag-bridge-fixup-refresh}.sh; do
        install -m 755 "$firmware_overlay/$helper" "tree/$helper"
    done
    install -m 644 "$firmware_overlay/etc/ssh/sshd_config" tree/etc/ssh/sshd_config
    install -m 644 "$firmware_overlay/etc/chrony.conf" tree/etc/chrony.conf
    ntp_sources=usr/share/chrony/sources.d/bmc.sources
    install -D -m 644 "$firmware_overlay/$ntp_sources" "tree/$ntp_sources"
    install -m 755 "$here/S93tp2qos" tree/etc/init.d/S93tp2qos
    mods=tree/lib/modules/6.18.50/kernel
    while read -r mod; do
        test -f "$linux/$mod"
        install -m 644 "$linux/$mod" "$mods/$mod"
    done < <(cd "$mods" && find net -type f -name '*.ko')
fi
mkfs.erofs -zlz4hc,12 -d1 candidate.erofs tree > mkfs.log 2>&1 || { tail -12 mkfs.log; exit 1; }
bytes=$(stat -c %s candidate.erofs)
echo "EROFS $bytes bytes"
test "$bytes" -le $((370 * 126976))
fsck.erofs --preserve --extract=roundtrip candidate.erofs
python3 - "$mode" <<'PY'
from pathlib import Path
import stat,os,hashlib,sys
def manifest(dirname):
    base=Path(dirname)
    entries={}
    for path in base.rglob('*'):
        s=path.lstat()
        x=(s.st_mode,s.st_uid,s.st_gid)
        if stat.S_ISLNK(s.st_mode):
            x+=(os.readlink(path),)
        elif stat.S_ISREG(s.st_mode):
            x+=(hashlib.sha256(path.read_bytes()).digest(),)
        entries[str(path.relative_to(base))]=x
    return entries
a,b=manifest('tree'),manifest('roundtrip')
diff=[k for k in a.keys()|b.keys() if a.get(k)!=b.get(k)]
if diff:
    raise SystemExit(f"EROFS round-trip mismatch: {diff[:12]}")
print(len(a),"entries verified, including contents, modes, targets and ownership")
if sys.argv[1] != 'full':
    ref = manifest('reference')
    changes = {k for k in ref.keys() | b.keys() if ref.get(k) != b.get(k)}
    daemon = 'usr/bin/bmcd'
    outside_web = {k for k in changes if not k.startswith('srv/bmcd/www/')}
    expected = {daemon}
    if sys.argv[1] == '--thermal':
        expected.update({'boot/turing-pi2.itb', 'usr/lib/os-release'})
    if outside_web != expected or any(b[k][:3] != ref[k][:3] for k in expected):
        raise SystemExit(f"Unexpected base changes: {sorted(outside_web)}")
    if 'srv/bmcd/www/index.html' not in changes:
        raise SystemExit("Web UI was not updated")
    print("Verified against 2026-12-22: Web UI and", sorted(expected))
    for path in ('boot/boot.scr.uimg', 'boot/turing-pi2.itb', 'etc/ssh/sshd_config', daemon):
        print(b[path][3].hex(), path)
PY
mkdir -p "$(dirname "$out")"
cp candidate.erofs "$out"
cd "$(dirname "$out")"
sha256sum "$(basename "$out")" > "$(basename "$out").sha256"
cat "$(basename "$out").sha256"
