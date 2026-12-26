#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -f "$work/policy.inc" "$work/test"; rmdir "$work"' EXIT
sed -n '/^static const u8 tp2_port/,/^static int tp2_parse/p
        /^static int tp2_parse/,/^}/{ /^static int tp2_parse/!p; }
        /^static struct rtl8365mb \*tp2_mb(/,/^}/p
        /^static ssize_t tp2_\(qos_show\|qos_store\|octets_show\)(/,/^}/p' ../kernel/rtl8370mb_tp2.h > "$work/policy.inc"
gcc -Wall -Werror -g -fsanitize=undefined -I"$work" qos.c -o "$work/test"
"$work/test"
