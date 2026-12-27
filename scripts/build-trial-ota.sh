#!/usr/bin/env bash
# Offline board-specific packaging for the prepared PR #258 / U-Boot 2024 lab.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
sdk=${TP2_SDK:-$HOME/rkweb}
qos="$sdk/qos"
base="${TP2_BASE:-$root/dist/TP2-PR258/OTA-Test/TP2-OTA-v2.3.0-Uboot2024-TEST.tpu}"
name="TP2-v$(<"$root/tp2bmc/VERSION")-Uboot2024-QoS-TEST"
features=()
kernel_inputs=("$qos/running.config" "$qos/linux-6.18.50.tar.xz")
mode=()
if [[ $# == 1 && ( $1 == --users-only || $1 == --thermal ) ]]; then
    base="${TP2_BASE:-$root/dist/TP2-Monorepo/TP2-Monorepo-Uboot2024-QoS-TEST.tpu}"
    features=(--features password-only)
    if [[ $1 == --thermal ]]; then
        name="TP2-v$(<"$root/tp2bmc/VERSION")-Uboot2024-Thermal-TEST"
        mode=(--thermal)
    else
        name=TP2-Users-TEST-Base20261222
        kernel_inputs=()
    fi
elif [[ $# != 0 ]]; then
    echo "usage: $0 [--users-only | --thermal]" >&2
    exit 2
fi
out="$root/dist/TP2-Monorepo/$name-$(date -u +%Y%m%d-%H%M%S).tpu"
headers=("$sdk"/build/target/armv7-unknown-linux-gnueabi/release/build/openssl-sys-*/out/openssl-build/install/include)
for file in "$base" "$sdk/env.sh" "${kernel_inputs[@]}" \
    "$qos/link/libc.so" "$sdk/rootfs/usr/lib/libssl.so" "${headers[0]}/openssl/opensslv.h"; do
    [[ -s "$file" ]] || { echo "Missing trial build input: $file" >&2; exit 1; }
done

# Keep Linux dependencies and generated files out of a Windows checkout.
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$root"
rsync -a --exclude=node_modules --exclude=dist --exclude=target \
    --exclude=test-results --exclude=playwright-report bmc-ui bmcd "$work/"
(
    cd "$work/bmc-ui"
    npm exec --yes --package=node@24.24.0 --package=npm@11.5.2 -- \
        bash -ec 'npm ci --no-fund --no-audit && npm test && npm run build'
)

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/tp2-trial/target}"
daemon="$CARGO_TARGET_DIR/armv7-unknown-linux-gnueabi/release/bmcd"
(
    # shellcheck disable=SC1091
    source "$sdk/env.sh"
    cd "$work/bmcd"
    export ARMV7_UNKNOWN_LINUX_GNUEABI_OPENSSL_STATIC=0
    export ARMV7_UNKNOWN_LINUX_GNUEABI_OPENSSL_LIB_DIR="$sdk/rootfs/usr/lib"
    export ARMV7_UNKNOWN_LINUX_GNUEABI_OPENSSL_INCLUDE_DIR="${headers[0]}"
    export CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABI_RUSTFLAGS="$CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABI_RUSTFLAGS -L native=$qos/link -C link-arg=-Wl,-rpath-link,$sdk/rootfs/lib"
    cargo test --locked -p bmcd "${features[@]}"
    cargo build --release --locked --target armv7-unknown-linux-gnueabi -p bmcd "${features[@]}"
    # Keep a private copy even when another build shares CARGO_TARGET_DIR.
    install -m 755 "$daemon" "$work/bmcd-arm"
    qemu-arm-static -L "$sdk/rootfs" -E LD_BIND_NOW=1 "$work/bmcd-arm" --version
)

export PATH="$sdk/fs/usr/bin:$qos/tools/usr/bin:/usr/local/bin:/usr/bin:/bin"
export M4="$qos/tools/usr/bin/m4" BISON_PKGDATADIR="$qos/tools/usr/share/bison"
export CROSS_COMPILE="$qos/gcc-15.3.0-nolibc/arm-linux-gnueabi/bin/arm-linux-gnueabi-"
bash webui/tests/qos.sh
if [[ ${1:-} == --users-only ]]; then
    linux=--keep-kernel
else
    tar -xJf "$qos/linux-6.18.50.tar.xz" -C "$work"
    linux="$work/linux-6.18.50"
    bash webui/kernel/build-linux.sh "$linux" "$root" "$qos/running.config" "${mode[@]}"
    if [[ ${1:-} != --thermal ]]; then
        bash webui/tests/uart.sh "$linux/drivers/tty/serial/8250/8250_dw.c"
        bash webui/tests/active-backup.sh "$linux/drivers/net/dsa/realtek/rtl8365mb_main.c"
    fi
fi
TMPDIR="$work" bash webui/kernel/package-ota.sh "$base" "$linux" "$work/bmcd-arm" "$work/bmc-ui/dist" "$out" "${mode[@]}"
(cd "$(dirname "$out")" && sha256sum -c "$(basename "$out").sha256")
echo "Test OTA: $out"
