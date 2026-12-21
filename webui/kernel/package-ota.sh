#!/bin/bash
# Build the local U-Boot 2024 trial image from a checked, previously tested base.
# Never opens a device or changes a running BMC.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
if [[ ${1:-} != --inside ]]; then
    [[ $# == 5 ]] || { echo "usage: $0 base.tpu patched-linux-tree arm-bmcd ui-dist output.tpu"; exit 1; }
    echo "7202f37df19866417f099ce50de376439e27a129bf02919069a63410577e7ecd  $1" | sha256sum -c -
    work=$(mktemp -d)
    echo "Staging under $work"
    lib=$2/scripts/dtc/libfdt
    gcc -shared -fPIC -O2 -I"$lib" "$lib"/*.c -o "$work/libfdt.so"
    exec fakeroot bash "$0" --inside "$work" "$(realpath "$1")" "$(realpath "$2")" "$(realpath "$3")" "$(realpath "$4")" "$(realpath -m "$5")"
fi
shift
work=$1 base=$2 linux=$3 daemon=$4 web=$5 out=$6
cd "$work"
test ! -e "$out"
test -s "$web/index.html"
test -z "$(find "$web" -type l -print -quit)"
test "$(cat "$linux/include/config/kernel.release")" = 6.18.50
grep -aq tp2_qos_store "$linux/vmlinux"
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
install -m 755 "$here/S93tp2qos" tree/etc/init.d/S93tp2qos
python3 "$here/fit.py" "$work/libfdt.so" tree/boot/turing-pi2.itb "$linux/arch/arm/boot/zImage"
mods=tree/lib/modules/6.18.50/kernel
while read -r mod; do
    test -f "$linux/$mod"
    install -m 644 "$linux/$mod" "$mods/$mod"
done < <(cd "$mods" && find net -type f -name '*.ko')
mkfs.erofs -zlz4hc,12 -d1 candidate.erofs tree > mkfs.log 2>&1 || { tail -12 mkfs.log; exit 1; }
bytes=$(stat -c %s candidate.erofs)
echo "EROFS $bytes bytes"
test "$bytes" -le $((370 * 126976))
fsck.erofs --preserve --extract=roundtrip candidate.erofs
python3 - <<'PY'
from pathlib import Path
import stat,os,hashlib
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
assert not diff, diff[:12]
print(len(a),"entries verified, including contents, modes, targets and ownership")
PY
mkdir -p "$(dirname "$out")"
cp candidate.erofs "$out"
cd "$(dirname "$out")"
sha256sum "$(basename "$out")" > "$(basename "$out").sha256"
cat "$(basename "$out").sha256"
