#!/usr/bin/env bash
# Test the trial convention without touching any UBI volume.
set -euo pipefail
ota=$(realpath "${1:?expected a trial OTA}")
repo=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
fsck.erofs --extract=trial "$ota"
cmp "$repo/tp2bmc/board/tp2bmc/overlay/etc/init.d/S99postupdate" trial/etc/init.d/S99postupdate
tail -c +73 trial/boot/boot.scr.uimg > boot.cmd
case ${2:-2024} in
    2024) echo "5fc68385978ef8d5456c99a924ddfa9ad101521ed2d0ddbf2b00c128c9354ec9  trial/boot/boot.scr.uimg" | sha256sum -c - ;;
    2026.10) cmp "$repo/tp2bmc/board/tp2bmc/nand-trial.scr" boot.cmd ;;
    *) exit 2 ;;
esac
test -s trial/lib/modules/7.3.11/updates/rockusb.ko
test -s trial/srv/bmcd/www/index.html
test -x trial/usr/bin/bmcd
test -x trial/etc/init.d/S93tp2qos
test -x trial/sbin/preinit
for cfg in config-v2.4.0 config-v2.5.0 config-v2.5.1 config-v2.5.2; do
    [[ $(fdtget trial/boot/turing-pi2.itb "/configurations/$cfg" kernel) == kernel7_3 ]]
done
[[ $(fdtget trial/boot/turing-pi2.itb /configurations/locked fdt) == fdt-locked ]]
cat > check-boot.sh <<'SH'
set -eu
devtype=ubi
devnum=0
loadaddr=0x42000000
setenv() { k=$1; shift; export "$k=$*"; }
tpi_info() { test "$probe" = ok && test "$1" = hw_version && export "$2=$hw"; }
load() { test "$loading" = ok && test "$1" = ubi && test "$2" = "0:$distro_bootpart" && test "$3" = 0x42000000 && test "$4" = /boot/turing-pi2.itb; }
env() { test "$1" = exists && test "$2" = boot_unlocked && test "$unlocked" = yes; }
bootm() { echo "$* $bootargs" >result; }
for hw in v2.5.1 v2.5.2; do
 for bootmode in postupdate normalboot safemode; do
  for unlocked in no yes; do
   for probe in ok fail; do
    for loading in ok fail; do
     distro_bootpart=rootfs
     marker=$bootmode
     if [ "$bootmode" = postupdate ]; then distro_bootpart=rootfs_new; marker=tp2trial; fi
     suffix='#locked'
     if [ "$unlocked" = yes ]; then suffix=''; fi
     if [ "$1" = 2026.10 ]; then
      tpi_fit_config=
      if [ "$probe" = ok ]; then tpi_fit_config="config-$hw"; fi
     fi
     : >result
     . ./boot.cmd
     if test "$probe" = fail || test "$loading" = fail; then
      test ! -s result
     else
      expected="0x42000000#config-$hw$suffix loglevel=4 cma=8M init=/sbin/preinit rootwait=5 ubi.mtd=ubi ubi.block=0,$distro_bootpart root=254:0 $marker"
      test "$(cat result)" = "$expected"
      if [ "$hw" = v2.5.2 ] && [ "$unlocked" = no ]; then cat result; fi
     fi
    done
   done
  done
 done
done
echo '48 shell mock boot paths OK'
SH
bash ./check-boot.sh "${2:-2024}"
mkdir -p mock/sys/class/block/ubiblock0_1 mock/sys/class/ubi/ubi0/ubi0_1 mock/sys/class/ubi/ubi0/ubi0_3 mock/bin
echo rootfs_new >mock/sys/class/ubi/ubi0/ubi0_1/name
echo rootfs >mock/sys/class/ubi/ubi0/ubi0_3/name
ln -s ubi0/ubi0_1 mock/sys/class/ubi/ubi0_1
sed -e "s@/sys/class/@$PWD/mock/sys/class/@g" -e "s@/proc/cmdline@$PWD/mock/cmdline@g" trial/etc/init.d/S99postupdate >mock/confirm.sh
printf '#!/bin/sh\necho "$*" > $PWD/mock/renames\n' >mock/bin/ubirename
chmod +x mock/bin/ubirename
export PATH="$PWD/mock/bin:$PATH"
echo 'ubi.block=0,rootfs_new root=254:0 tp2trial' >mock/cmdline
bash -e mock/confirm.sh start
test ! -f mock/renames
bash -e mock/confirm.sh force
test "$(cat mock/renames)" = "/dev/ubi0 rootfs rootfs_prev rootfs_new rootfs"
echo 'Trial preserves primary until explicit confirmation'
