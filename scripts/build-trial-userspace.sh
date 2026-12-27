#!/usr/bin/env bash
# Build the userspace separately so the tested FIT and modules can be reused.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
if [[ $# != 2 || ! -d $1 || ! -x $2/bin/arm-buildroot-linux-gnueabi-gcc ]]; then
    echo "Usage: $0 fresh-buildroot-2026.11 buildroot-gcc15-glibc-sdk" >&2
    exit 2
fi
br=$(realpath "$1")
sdk=$(realpath "$2")
[[ ! -e $br/.config && ! -e $br/output ]] || {
    echo "Use a fresh Buildroot directory" >&2
    exit 1
}
cfg="$br/tp2-trial.config"
# The SDK was built for Cortex-A7 softfp, glibc and 6.18 UAPI headers.
# The kernel and bootloader are provided by the separate packaging step.
sed -E '/^BR2_(TOOLCHAIN_BUILDROOT_CXX|KERNEL_HEADERS_AS_KERNEL|PACKAGE_HOST_LINUX_HEADERS_CUSTOM_.*|LINUX_KERNEL.*|TARGET_UBOOT.*|PACKAGE_BMC_INSTALLER|PACKAGE_ROCKUSB|ROOTFS_POST_.*SCRIPT)=/d' \
    "$repo/tp2bmc/configs/tp2bmc_defconfig" > "$cfg"
cat >> "$cfg" <<EOF
BR2_TOOLCHAIN_EXTERNAL=y
BR2_TOOLCHAIN_EXTERNAL_CUSTOM=y
BR2_TOOLCHAIN_EXTERNAL_PREINSTALLED=y
BR2_TOOLCHAIN_EXTERNAL_PATH="$sdk"
BR2_TOOLCHAIN_EXTERNAL_CUSTOM_PREFIX="arm-buildroot-linux-gnueabi"
BR2_TOOLCHAIN_EXTERNAL_GCC_15=y
BR2_TOOLCHAIN_EXTERNAL_HEADERS_6_18=y
BR2_TOOLCHAIN_EXTERNAL_CUSTOM_GLIBC=y
BR2_TOOLCHAIN_EXTERNAL_CXX=y
BR2_TOOLCHAIN_EXTERNAL_HAS_SSP=y
BR2_TOOLCHAIN_EXTERNAL_HAS_SSP_STRONG=y
# BR2_TOOLCHAIN_EXTERNAL_INET_RPC is not set
EOF
make -C "$br" BR2_EXTERNAL="$repo/tp2bmc" BR2_DEFCONFIG="$cfg" defconfig
make -C "$br"
