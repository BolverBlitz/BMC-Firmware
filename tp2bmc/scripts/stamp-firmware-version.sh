#!/usr/bin/env bash
# bmcd reads VERSION via /etc/os-release. Keep Buildroot's own VERSION_ID.
set -euo pipefail
version=$(<"$(dirname "$0")/../VERSION")
release=${1:?expected target root}/usr/lib/os-release
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && -f $release && ! -L $release ]] ||
    { echo "Invalid firmware version or os-release path" >&2; exit 1; }
[[ $(grep -c '^VERSION=' "$release") == 1 ]] ||
    { echo "Expected exactly one VERSION in $release" >&2; exit 1; }
sed -i "s/^VERSION=.*/VERSION=v$version/" "$release"
