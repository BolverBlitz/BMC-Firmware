#!/usr/bin/env bash
# Requires Linux, Node 24, Rust >=1.88, a soft-float ARM cross toolchain and a
# host OpenSSL/libusb development environment. CROSS_SYSROOT is optional.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
(
    cd "$root/bmc-ui"
    npm ci --no-fund --no-audit
    npm test
    npm run lint
    npm run build
    if [ "${RUN_E2E:-0}" = 1 ]; then TEST_BUILD=1 npm run test:e2e; fi
)
(
    cd "$root/bmcd"
    export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
    export CC_armv7_unknown_linux_gnueabi=arm-linux-gnueabi-gcc
    export AR_armv7_unknown_linux_gnueabi=arm-linux-gnueabi-ar
    export CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABI_LINKER=arm-linux-gnueabi-gcc
    export CFLAGS_armv7_unknown_linux_gnueabi="-march=armv7-a -mfloat-abi=soft"
    if [ -n "${CROSS_SYSROOT:-}" ]; then
        export CFLAGS_armv7_unknown_linux_gnueabi="--sysroot=$CROSS_SYSROOT $CFLAGS_armv7_unknown_linux_gnueabi"
        export CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABI_RUSTFLAGS="-C link-arg=--sysroot=$CROSS_SYSROOT"
    fi
    cargo test -p bmcd --locked
    cargo build --target armv7-unknown-linux-gnueabi -p bmcd --release --locked --features vendored
    python3 "$here/package.py" "$CARGO_TARGET_DIR/armv7-unknown-linux-gnueabi/release/bmcd" "$root/bmc-ui/dist"
)
cp "$here/Anleitung.md" "$here/../dist/TP2-WebUI/"
