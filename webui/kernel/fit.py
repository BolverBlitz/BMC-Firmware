"""Replace only the kernel payload and its checksum in the pinned trial FIT."""
import ctypes as c
from hashlib import sha1
from pathlib import Path
import sys

lib, image, kernel = sys.argv[1:]
f = c.CDLL(lib)
f.fdt_getprop.restype = c.c_void_p
data = Path(image).read_bytes()
payload = Path(kernel).read_bytes()
size = int.from_bytes(data[4:8], "big")
assert size % 4 == 0
buf = c.create_string_buffer(data[:size])
external = data[size:]
def check(result):
    if result < 0:
        raise ValueError(f"libfdt error {result}")
    return result
def node(path):
    return check(f.fdt_path_offset(buf, path.encode()))
def get(path, key):
    size = c.c_int()
    ptr = f.fdt_getprop(buf, node(path), key.encode(), c.byref(size))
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
assert payload[36:40] == bytes.fromhex("18286f01")
before["kernel6_18"] = payload
external = bytearray()
for name, blob in before.items():
    path = "/images/" + name
    put(path, "data-offset", len(external).to_bytes(4, "big"))
    put(path, "data-size", len(blob).to_bytes(4, "big"))
    external.extend(blob)
    external.extend(bytes(-len(blob) % 4))
put("/images/kernel6_18/hash-1", "value", sha1(payload).digest())
assert verify() == before
Path(image).write_bytes(buf.raw[:size] + external)
print("FIT verified, original five DT blobs retained",size + len(external))
