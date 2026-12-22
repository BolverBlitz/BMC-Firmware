#!/usr/bin/env bash
# Offline board-specific packaging for the prepared PR #258 / U-Boot 2024 lab.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
sdk=${TP2_SDK:-$HOME/rkweb}
qos="$sdk/qos"
base="${TP2_BASE:-$root/dist/TP2-PR258/OTA-Test/TP2-OTA-v2.3.0-Uboot2024-TEST.tpu}"
out="$root/dist/TP2-Monorepo/TP2-Uboot2024-QoS-TEST-$(date -u +%Y%m%d-%H%M%S).tpu"
headers=("$sdk"/build/target/armv7-unknown-linux-gnueabi/release/build/openssl-sys-*/out/openssl-build/install/include)
for file in "$base" "$sdk/env.sh" "$qos/running.config" "$qos/linux-6.18.50.tar.xz" \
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
    cargo test --locked -p bmcd
    cargo build --release --locked --target armv7-unknown-linux-gnueabi -p bmcd
    qemu-arm-static -L "$sdk/rootfs" -E LD_BIND_NOW=1 "$daemon" --version
)

export PATH="$sdk/fs/usr/bin:$qos/tools/usr/bin:/usr/local/bin:/usr/bin:/bin"
export M4="$qos/tools/usr/bin/m4" BISON_PKGDATADIR="$qos/tools/usr/share/bison"
export CROSS_COMPILE="$qos/gcc-15.3.0-nolibc/arm-linux-gnueabi/bin/arm-linux-gnueabi-"
bash webui/tests/qos.sh
tar -xJf "$qos/linux-6.18.50.tar.xz" -C "$work"
linux="$work/linux-6.18.50"
bash webui/kernel/build-linux.sh "$linux" "$root" "$qos/running.config"
TMPDIR="$work" bash webui/kernel/package-ota.sh "$base" "$linux" "$daemon" "$work/bmc-ui/dist" "$out"
(cd "$(dirname "$out")" && sha256sum -c "$(basename "$out").sha256")
echo "Test OTA: $out"
