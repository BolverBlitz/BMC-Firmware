#!/usr/bin/env bash
# Validate u-boot-sunxi-with-spl.bin SPI layout against working references
# (b04fcbf / feat/buildroot2025.11: legacy mkimage @ 0x8000, not SPL FIT).
set -euo pipefail

IMG="${1:-}"
if [[ -z "$IMG" || ! -f "$IMG" ]]; then
	echo "usage: $0 <u-boot-sunxi-with-spl.bin>" >&2
	exit 2
fi

python3 - "$IMG" <<'PY'
import struct
import sys
import zlib
from pathlib import Path

# BMC-Installer eef33d0, src/turing_pi.rs: read_from_sdcard() copies
# exactly six erase blocks from SD offset 8192, even on 256 MiB boards.
limit = 6 * 64 * 2048
offset = 0x8000
data = Path(sys.argv[1]).read_bytes()
if len(data) > limit:
    sys.exit(f"FAIL: installer would truncate U-Boot ({len(data)} > {limit} bytes)")
if len(data) < offset + 64 or data[4:12] != b"eGON.BT0":
    sys.exit("FAIL: missing SPL or U-Boot header")
checksum, size = struct.unpack_from("<II", data, 12)
if not 20 <= size <= offset or size % 4:
    sys.exit(f"FAIL: invalid eGON length {size}")
words = struct.unpack_from(f"<{size // 4}I", data)
if (sum(words) - checksum + 0x5f0a6c39) & 0xffffffff != checksum:
    sys.exit("FAIL: bad eGON checksum")

header = bytearray(data[offset:offset + 64])
magic, hcrc, _, length, _, _, dcrc = struct.unpack_from(">7I", header)
if magic != 0x27051956:
    sys.exit("FAIL: expected legacy mkimage at 0x8000 (check OF_EMBED and SPL_LOAD_FIT)")
header[4:8] = bytes(4)
if zlib.crc32(header) != hcrc:
    sys.exit("FAIL: bad U-Boot header CRC")
payload = data[offset + 64:offset + 64 + length]
if not length or len(payload) != length or zlib.crc32(payload) != dcrc:
    sys.exit("FAIL: missing, truncated or corrupt U-Boot payload")
print(f"OK: SPL and legacy image at 0x8000, {len(data)}/{limit} installer bytes")
PY
