#!/usr/bin/env python3
"""Rewrite PE32+ `combase.dll` import descriptor -> `ole32.dll` for Windows 7 SP1 compatibility.

Rust `windows-core` 0.62 (`windows-link`) uses `#[link(name = "combase.dll", kind = "raw-dylib")]`
for `CoTaskMemAlloc`, `CoTaskMemFree`, and `CoCreateFreeThreadedMarshaler`. Windows 7 SP1 lacks
`combase.dll` (introduced in Windows 8) because all three APIs live natively inside `ole32.dll`.
"""

import argparse
import struct
import sys
from pathlib import Path

WIN7_OLE32_ALLOWLIST = {
    "CoCreateFreeThreadedMarshaler",
    "CoTaskMemAlloc",
    "CoTaskMemFree",
    "CoInitializeEx",
    "CoUninitialize",
    "CoCreateInstance",
}


def rva_to_offset(sections: list[tuple[int, int, int, int]], rva: int) -> int:
    for vaddr, vsize, raw_off, raw_size in sections:
        span = max(vsize, raw_size)
        if vaddr <= rva < vaddr + span:
            return raw_off + (rva - vaddr)
    raise ValueError(f"RVA 0x{rva:x} not mapped to any section")


def read_cstr(blob: bytes, offset: int) -> str:
    end = blob.find(b"\x00", offset)
    if end == -1:
        end = len(blob)
    return blob[offset:end].decode("ascii", errors="replace")


def parse_iat_names(
    data: bytes, sections: list[tuple[int, int, int, int]], thunk_rva: int
) -> list[str]:
    names: list[str] = []
    if thunk_rva == 0:
        return names
    off = rva_to_offset(sections, thunk_rva)
    while True:
        (val,) = struct.unpack_from("<Q", data, off)
        off += 8
        if val == 0:
            break
        if val & (1 << 63):
            names.append(f"Ordinal#{val & 0xFFFF}")
        else:
            name_rva = val & 0x7FFFFFFF
            name_off = rva_to_offset(sections, name_rva)
            names.append(read_cstr(data, name_off + 2))
    return names


def recompute_pe_checksum(buf: bytearray, opt_off: int) -> int:
    checksum_field_off = opt_off + 64
    struct.pack_into("<I", buf, checksum_field_off, 0)
    checksum = 0
    total_len = len(buf)
    limit = total_len - (total_len % 4)
    for off in range(0, limit, 4):
        (word_pair,) = struct.unpack_from("<I", buf, off)
        checksum = (checksum & 0xFFFFFFFF) + word_pair
        if checksum > 0xFFFFFFFF:
            checksum = (checksum & 0xFFFFFFFF) + (checksum >> 32)
    if total_len % 4:
        tail = buf[limit:] + b"\x00" * (4 - (total_len % 4))
        (word_pair,) = struct.unpack_from("<I", tail, 0)
        checksum += word_pair
        if checksum > 0xFFFFFFFF:
            checksum = (checksum & 0xFFFFFFFF) + (checksum >> 32)
    checksum = (checksum & 0xFFFF) + (checksum >> 16)
    checksum = checksum + (checksum >> 16)
    checksum = (checksum & 0xFFFF) + total_len
    struct.pack_into("<I", buf, checksum_field_off, checksum)
    return checksum


def fix_combase_imports(path: Path) -> int:
    raw = bytearray(path.read_bytes())
    if raw[:2] != b"MZ":
        raise ValueError(f"{path} is not a valid MZ executable")
    (pe_off,) = struct.unpack_from("<I", raw, 0x3C)
    if raw[pe_off : pe_off + 4] != b"PE\x00\x00":
        raise ValueError(f"{path} has invalid PE signature")

    coff_off = pe_off + 4
    _machine, num_sections, _, _, _, opt_size, _ = struct.unpack_from("<HHIIIHH", raw, coff_off)
    opt_off = coff_off + 20
    (magic,) = struct.unpack_from("<H", raw, opt_off)
    if magic != 0x20B:
        raise ValueError(f"Expected PE32+ (0x20B), got 0x{magic:x}")

    (num_rva_sizes,) = struct.unpack_from("<I", raw, opt_off + 108)
    if num_rva_sizes < 2:
        return 0
    import_rva, import_size = struct.unpack_from("<II", raw, opt_off + 112 + 8)
    if import_rva == 0 or import_size == 0:
        return 0

    sec_off = opt_off + opt_size
    sections: list[tuple[int, int, int, int]] = []
    for i in range(num_sections):
        s_off = sec_off + i * 40
        vsize, vaddr, raw_size, raw_off = struct.unpack_from("<IIII", raw, s_off + 8)
        sections.append((vaddr, vsize, raw_off, raw_size))

    off = rva_to_offset(sections, import_rva)
    rewritten = 0
    while True:
        oft, _ts, _fwd, name_rva, ft = struct.unpack_from("<IIIII", raw, off)
        off += 20
        if oft == 0 and name_rva == 0 and ft == 0:
            break
        name_off = rva_to_offset(sections, name_rva)
        dll_name = read_cstr(raw, name_off)
        if dll_name.lower() == "combase.dll":
            funcs = parse_iat_names(raw, sections, oft if oft != 0 else ft)
            disallowed = [f for f in funcs if f not in WIN7_OLE32_ALLOWLIST]
            if disallowed:
                raise RuntimeError(
                    f"Cannot redirect combase.dll -> ole32.dll for {path}: unsupported Win8+ COM APIs: {', '.join(disallowed)}"
                )
            replacement = b"ole32.dll\x00\x00\x00"
            old_bytes = raw[name_off : name_off + len(replacement)]
            if len(dll_name.encode("ascii")) + 1 > len(replacement):
                raise RuntimeError("Unexpected combase.dll name length")
            if old_bytes.lower().startswith(b"combase.dll\x00"):
                raw[name_off : name_off + len(replacement)] = replacement
                rewritten += 1
                print(
                    f"Redirected combase.dll -> ole32.dll ({len(funcs)} symbols: {', '.join(funcs)})"
                )

    if rewritten > 0:
        new_sum = recompute_pe_checksum(raw, opt_off)
        path.write_bytes(raw)
        print(f"Updated PE CheckSum=0x{new_sum:08x} in {path}")
    else:
        print(f"No combase.dll descriptor found in {path} (already clean)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Redirect Win7-safe combase.dll imports to ole32.dll")
    ap.add_argument("exe", type=Path, help="Path to PE32+ .exe")
    args = ap.parse_args()
    if not args.exe.is_file():
        print(f"ERROR: File not found: {args.exe}", file=sys.stderr)
        return 2
    try:
        return fix_combase_imports(args.exe)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
