"""Refresh the kernel and board DTBs while preserving the trial FIT's locked overlay."""
import ctypes as c
from hashlib import sha1
from pathlib import Path
import sys

lib, image, boot_dir, mode = sys.argv[1:]
boot = Path(boot_dir)
f = c.CDLL(lib)
f.fdt_getprop.restype = c.c_void_p
data = Path(image).read_bytes()
size = int.from_bytes(data[4:8], "big")
assert size % 4 == 0
buf = c.create_string_buffer(data[:size])
external = data[size:]
def check(result):
    if result < 0:
        raise ValueError(f"libfdt error {result}")
    return result
def node(path, tree=buf):
    return check(f.fdt_path_offset(tree, path.encode()))
def get(path, key, tree=buf):
    size = c.c_int()
    ptr = f.fdt_getprop(tree, node(path, tree), key.encode(), c.byref(size))
    if not ptr:
        raise ValueError((path, key))
    return c.string_at(ptr, size.value)
def put(path, key, value):
    check(f.fdt_setprop_inplace(buf, node(path), key.encode(), value, len(value)))
def verify():
    blobs = {}
    for name in ("kernel6_18","fdt-v2.4.0","fdt-v2.5.0","fdt-v2.5.1","fdt-v2.5.2","fdt-locked"):
        path = "/images/" + name
        offset = int.from_bytes(get(path, "data-offset"), "big")
        length = int.from_bytes(get(path, "data-size"), "big")
        blob = external[offset:offset+length]
        assert len(blob) == length
        h = path + "/hash-1"
        assert get(h, "algo") == b"sha1\0"
        assert get(h, "value") == sha1(blob).digest()
        blobs[name] = blob
    for v in ("2.4.0","2.5.0","2.5.1","2.5.2"):
        path = "/configurations/config-v" + v
        assert get(path,"kernel") == b"kernel6_18\0"
        assert get(path,"fdt") == ("fdt-v" + v).encode() + b"\0"
    assert get("/configurations/locked","fdt") == b"fdt-locked\0"
    return blobs

check(f.fdt_check_header(buf))
before = verify()
if mode == "full":
    payload = (boot / "zImage").read_bytes()
    assert payload[36:40] == bytes.fromhex("18286f01")
    before["kernel6_18"] = payload
elif mode != "--thermal":
    raise ValueError(f"Unknown FIT mode {mode}")
for version in ("2.4.0", "2.5.0", "2.5.1", "2.5.2"):
    board = version.removesuffix(".0")
    dtb = (boot / "dts" / f"sun8i-t113s-turing-pi2-v{board}.dtb").read_bytes()
    if len(dtb) < 40 or int.from_bytes(dtb[4:8], "big") != len(dtb):
        raise ValueError(f"{board}: invalid DTB size")
    check(f.fdt_check_header(dtb))
    name = "fdt-v" + version
    if get("/", "model", dtb) != get("/", "model", before[name]):
        raise ValueError(f"{name}: unexpected board model")
    ths = "/soc/thermal-sensor@2009400"
    if (get(ths, "compatible", dtb) != b"allwinner,sun20i-d1-ths\0" or
            get("/thermal-zones/cpu-thermal", "thermal-sensors", dtb) != get(ths, "phandle", dtb)):
        raise ValueError(f"{name}: missing CPU thermal sensor")
    before[name] = dtb
external = bytearray()
for name, blob in before.items():
    path = "/images/" + name
    put(path, "data-offset", len(external).to_bytes(4, "big"))
    put(path, "data-size", len(blob).to_bytes(4, "big"))
    put(path + "/hash-1", "value", sha1(blob).digest())
    external.extend(blob)
    external.extend(bytes(-len(blob) % 4))
assert verify() == before
Path(image).write_bytes(buf.raw[:size] + external)
print("FIT verified, four thermal DTBs and original locked overlay", size + len(external))
