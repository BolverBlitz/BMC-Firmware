#!/usr/bin/env bash
# shellcheck shell=bash

set -eo pipefail

# Configure directories
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../" && pwd)"
dist="${root}/dist"
build_root="${root}/buildroot"
release="$(date +'%Y.%m.%d'-"$(git -C "$root" rev-parse --short=8 HEAD)")"
package=""

# Function to display usage
usage() {
    echo "Usage: $0 [--dir|-d <directory>] [--release|-r] [--package|-p] [--help|-h]"
    exit 1
}

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --dir|-d)
            if [[ -n "$2" ]]; then
                build_root="$2"
                shift 2
            else
                shift 1
            fi
            ;;
        --release|-r)
            if [[ -n "$2" ]]; then
                release="$2"
                shift 2
            else
                shift 1
            fi
            ;;
        --help|-h)
            usage
            ;;
        --package|-p)
            if [[ -n "$2" ]]; then
                package="$2"
                shift 2
            else
                shift 1
            fi
            ;;
        *)
            usage
            ;;
    esac
done

# Resolve a relative --dir before entering Buildroot.
build_root=$(cd "$build_root" && pwd)
cd "$build_root"
make BR2_EXTERNAL="$root/tp2bmc" tp2bmc_defconfig

if [[ -n "$package" ]]; then
    make "$package"
    exit 0
fi

make

if [[ "${HOST_OS^^}" == DARWIN ]]; then
    dist=/mnt/dist
fi
mkdir -p "$dist"

publish_image() {
    local source="$build_root/output/images/$1" name="$2"
    if [[ ! -s "$source" ]]; then
        echo "Error: missing or empty image: $source" >&2
        exit 1
    fi
    cp -v "$source" "$dist/$name"
    (cd "$dist" && sha256sum -b "$name" > "$name.sha256" && sha256sum -c "$name.sha256")
}

publish_image rootfs.erofs "tp2-bmc-firmware-ota-$release.tpu"
publish_image tp2-bmc-firmware-sdcard.img "tp2-bmc-firmware-sdcard-$release.img"

if [[ "${HOST_OS^^}" == DARWIN ]]; then
    "$root/scripts/sync.sh"
fi
