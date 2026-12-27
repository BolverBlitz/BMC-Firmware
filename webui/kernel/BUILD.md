# RTL8370MB-CG test build

This is an experimental downstream patch set for [community v2.3.0](https://github.com/danste22/Turing-pi-BMC-Firmware/releases/tag/v2.3.0), commit `5901709f25643613527efaa82f1162eb28204fd6`, Linux 6.18.50. It rebuilds the four board Device Trees with the [upstream T113 CPU thermal zone](https://github.com/torvalds/linux/commit/f36e738549d483878ebf4cc9826c46d9dc4aa496) and retains the locked overlay and U-Boot 2024 trial script. It does not update U-Boot. See [the hardware test plan](TEST.md) before considering installation.

## Kernel

### Optional SD trial with Linux 7.3.11

The legacy trial OTA script still uses 6.18.50. To try the newer
[longterm series](https://www.kernel.org/category/releases.html), start with
the [7.3.11 source archive](https://cdn.kernel.org/pub/linux/kernel/v7.x/linux-7.3.11.tar.xz)
and the same running 6.18.50 configuration and cross compiler. The 7.3 tree
already includes D1 thermal support and the Realtek bridge/FDB/VLAN changes.
Build outside a Git working tree. Set `OUTPUT` to the Buildroot output with
the tested 2026.10 U-Boot and host tools, and `BASE` to the December 26
`TP2-v2.4.0-Uboot2024-QoS-TEST-20261226-125702.tpu` userspace image.

```sh
echo "8113b22d40f3b971283e134e5c666b3ad7f3874d9c1e9bbc0356ca3ff6cfc65e  $ARCHIVE" | sha256sum -c -
work=$(mktemp -d)
tar -xJf "$ARCHIVE" -C "$work"
linux=$work/linux-7.3.11
export CROSS_COMPILE=/path/to/bin/arm-linux-gnueabi-
bash webui/kernel/build-linux.sh "$linux" "$PWD" "$CONFIG"
bash webui/tests/uart.sh "$linux/drivers/tty/serial/8250/8250_dw.c"
bash webui/tests/active-backup.sh "$linux/drivers/net/dsa/realtek/rtl8365mb_main.c"
bash webui/tests/qos.sh
bash scripts/package-linux73-sd.sh "$OUTPUT" "$BASE" "$linux" dist/TP2-Linux-7.3.11
```

The output includes a complete SD test image without installer files.
For a one-time trial on a running **SD** system with the same base, verify
the checksums, decompress `modules-7.3.11.tar.gz` on the host (the BMC
BusyBox tar lacks gzip support), extract the tar under `/lib/modules/` on
the SD overlay and copy `linux73.itb` to `/mnt/sdcard/boot/linux73.itb`.
Keep the original FIT, boot script and 6.18.50 modules. Sync and interrupt
autoboot on the BMC UART. On the tested board, confirm MMC device 0, the
board configuration and the SD root UUID before starting the trial.

```text
printenv tpi_fit_config loadaddr
part uuid mmc 0:2 sd_root_uuid
printenv sd_root_uuid
load mmc 0:1 ${loadaddr} /boot/linux73.itb
setenv bootargs loglevel=4 cma=8M init=/sbin/preinit rootwait=5 root=PARTUUID=${sd_root_uuid} normalboot tp2sd
bootm ${loadaddr}#${tpi_fit_config}#locked
```

Stop on any error. Do not save the environment. With the original card
and its default FIT intact, a normal reset returns to 6.18.50. A card
written from the standalone 7.3.11 image boots 7.3.11 by default.

### Linux 6.18.50

Use an unmodified Linux 6.18.50 tree, this repository, an ARM EABI cross toolchain and a copy of the running 6.18.50 kernel configuration obtained with `zcat /proc/config.gz`. The built test image uses the kernel.org ARM GNU EABI GCC 15.3.0 toolchain. Build outside a Git working tree so that the kernel release stays exactly 6.18.50.

```sh
export CROSS_COMPILE=/path/to/bin/arm-linux-gnueabi-
bash webui/kernel/build-linux.sh "$LINUX" "$PWD" "$CONFIG"
bash webui/tests/qos.sh
bash webui/tests/active-backup.sh "$LINUX/drivers/net/dsa/realtek/rtl8365mb_main.c"
```

The active-backup host test runs the patched driver callbacks with a simulated
MSTI register. It checks both failover event orders, bridge state changes,
MAC flushing, failed writes, teardown and hash-mode dispatch. Verify actual
forwarding and CPU-port traffic on the [board](../../README.md#active-backup)
before deploying. The thermal and keep-kernel variants retain the old driver.

The sysfs attributes on the switch platform device are created only for the Turing Pi compatible and chip ID 0x6368 version 0x0010. No user-controlled register numbers are accepted. A port profile contains six ordered rows of name, ingress kbit/s, egress kbit/s and priority. A single write stages a 120-second trial. The first line of the readback is either `idle` or `pending SECONDS ID`. The kernel accepts `confirm ID` and `revert ID` for the current unexpired transaction. The boot service applies a saved profile only if its readback matches. The web service prevents simultaneous VLAN and port policy trials. Initial values are read before exposing the interface. Zero limits restore the corresponding original fields. Enabling priority selects a shared decision table and the eight-queue map. Other software must not simultaneously program these tables.

The host test builds the policy, parsing, timeout and store functions against fake registers, including failed writes. It cannot verify the register interpretation on physical silicon. Register references include the [Realtek port rate interfaces](https://github.com/shiroichiheisen/Realtek-Unmanaged-Switch-Arduino-Library/blob/main/rate.c), [register definitions](https://github.com/shiroichiheisen/Realtek-Unmanaged-Switch-Arduino-Library/blob/main/rtl8367c_reg.h) and the [Linux QoS proposal](https://lists.openwall.net/linux-kernel/2026/11/16/3335). No vendor driver is linked or shipped.

## Daemon and UI

Build [the local UI](../../bmc-ui/) with `npm ci` and `npm run build` inside `bmc-ui/`. For the OTA variant use a soft-float ARMv7 EABI toolchain with the target sysroot, target OpenSSL 3.6 headers and libraries. Use the Cargo target variables from [build.sh](../build.sh) with a suitable linker and set `ARMV7_UNKNOWN_LINUX_GNUEABI_OPENSSL_STATIC=0`, `ARMV7_UNKNOWN_LINUX_GNUEABI_OPENSSL_LIB_DIR` and `ARMV7_UNKNOWN_LINUX_GNUEABI_OPENSSL_INCLUDE_DIR`. Run the following inside [the daemon workspace](../../bmcd/).

```sh
cargo test --locked -p bmcd
cargo build --locked --release --target armv7-unknown-linux-gnueabi -p bmcd
```

The standalone overlay build vendors OpenSSL. For this OTA, dynamic linking against the target libraries saves space and permits the existing firmware libraries to service both the daemon and other programs. Verify immediate symbol resolution under QEMU with the extracted target rootfs and `LD_BIND_NOW=1`.

## Offline packaging

Install fakeroot, GCC, Python 3 and erofs-utils with LZ4HC support. Pass the original local U-Boot 2024 **trial** OTA, the patched Linux build tree, the ARM daemon, the Vite dist directory and a new output filename.

```sh
bash webui/kernel/package-ota.sh "$BASE" "$LINUX" "$DAEMON" "$UI_DIST" "$OUTPUT"
```

The script pins the input digest, uses Linux libfdt to update the external kernel and DTB payloads, checks the FIT hashes and board configurations, replaces the four existing kernel modules, adds the boot hook and embeds the UI and daemon in EROFS. It enforces the 370-LEB size limit and compares every staged entry against a fresh extraction. It leaves the working directory in the location printed at startup for inspection. No upload or device write occurs.

For the [thermal trial](../../OTA.md), `scripts/build-trial-ota.sh --thermal` passes `--thermal` to both scripts. This uses the pinned December 22 QoS image, compiles just the board DTBs from Linux, and retains the original kernel and modules. Its built-in sun8i thermal driver reads the T113-S3 calibration cell from the SID. The temperature is available in millidegrees Celsius under the `cpu-thermal` zone. The trial kernel has CPU frequency scaling disabled, so the passive trip alone does not provide CPU throttling.
