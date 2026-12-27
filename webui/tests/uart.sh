#!/bin/bash
# Exercise the actual 8250_dw routines from the patched Linux tree.
set -euo pipefail
src=${1:?expected path to patched 8250_dw.c}
work=$(mktemp -d)
trap 'rm -f "$work/driver.inc" "$work/test"; rmdir "$work"' EXIT
sed -n '/^static void dw8250_write_lcr(/,/^}/p
        /^static void dw8250_idle_exit(/,/^}/p
        /^static int dw8250_idle_enter(/,/^}/p
        /^static void dw8250_set_divisor(/,/^}/p
        /^static void dw8250_check_lcr(/,/^}/p' "$src" > "$work/driver.inc"
gcc -Wall -Werror -g -fsanitize=undefined -I"$work" "$(dirname "$0")/uart.c" -o "$work/test"
"$work/test"
