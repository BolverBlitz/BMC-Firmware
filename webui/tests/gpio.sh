#!/bin/bash
# Run from Linux as a normal user. The private sysfs contains only test files.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "${1:-$here/../../bmcd}"
lab=$(mktemp -d)
trap 'rm -rf "$lab"' EXIT
cargo test -p bmcd --locked --no-run --message-format=json > "$lab/build.json"
python3 - "$lab/build.json" > "$lab/args" <<'PY'
import json, sys
from pathlib import Path
deps = {}
for line in open(sys.argv[1]):
    item = json.loads(line)
    name = item.get("target", {}).get("name")
    if name in ("anyhow", "gpiod", "tokio", "tracing", "nix") and item["reason"] == "compiler-artifact":
        deps[name] = next(f for f in item["filenames"] if f.endswith(".rlib"))
assert len(deps) == 5
print("-Ldependency=" + str(Path(deps["gpiod"]).parent))
for name, path in deps.items():
    print("--extern=" + name + "=" + path)
PY
cp "$here/gpio.rs" bmcd/src/hal/helpers.rs "$lab/"
mkdir "$lab/power_controller"
sed 's@/dev/mem@/sys/bus/platform/devices/tp2-sram-fixture@g' bmcd/src/hal/power_controller/latch.rs > "$lab/power_controller/latch.rs"
sed -E 's@/dev/gpiochip[12]@/dev/null@g' "${2:-bmcd/src/hal/power_controller.rs}" > "$lab/power_controller.rs"
cd "$lab"
cc -Wall -Werror -c "$here/gpio.c" -o driver.o
rustc --edition 2021 @args -C link-arg=driver.o -C link-arg=-Wl,--wrap=ioctl gpio.rs
unshare --user --map-root-user --mount bash -ec '
    mount --make-rprivate /
    mount -t tmpfs tmpfs /sys
    mkdir -p /sys/dev/char/1:3 /sys/bus/gpio /sys/bus/platform/devices
    ln -s /sys/bus/gpio /sys/dev/char/1:3/subsystem
    touch /sys/bus/platform/devices/tp2-fixture
    ./gpio
'
