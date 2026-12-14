#!/usr/bin/env python3
"""PE32+ Header, Subsystem, Import Table & Delay-Load Table Windows 7 SP1 x64 Auditor."""

import argparse
import struct
import sys
from pathlib import Path

# DLLs and API-sets absent in Windows 7 SP1 x64 (introduced in Win8 / Win8.1 / Win10 / Win11)
WIN8_PLUS_DLL_PREFIXES = (
    "api-ms-win-core-winrt-",
    "api-ms-win-core-synch-l1-2-",
    "api-ms-win-core-sysinfo-l1-2-",
    "api-ms-win-core-processthreads-l1-1-2",
    "api-ms-win-core-processthreads-l1-1-3",
    "api-ms-win-core-com-l1-1-",
    "api-ms-win-core-path-l1-1-",
    "api-ms-win-shcore-",
    "ext-ms-",
)

WIN8_PLUS_DLLS = {
    "combase.dll",
    "shcore.dll",
    "dcomp.dll",
    "bcryptprimitives.dll",
    "twinapi.appcore.dll",
    "coremessaging.dll",
    "windows.ui.dll",
    "d3d12.dll",
    "webview2loader.dll",
}

UCRT_OR_VCRT_DLLS = {
    "vcruntime140.dll",
    "vcruntime140_1.dll",
    "msvcp140.dll",
    "ucrtbase.dll",
}

# Win8+/Win10+ functions exported by DLLs that exist on Windows 7 SP1
WIN8_PLUS_EXPORTS = {
    "kernel32.dll": {
        "GetSystemTimePreciseAsFileTime",
        "GetCurrentThreadStackLimits",
        "SetThreadDescription",
        "GetThreadDescription",
        "CreatePseudoConsole",
        "ResizePseudoConsole",
        "ClosePseudoConsole",
        "PackageIdFromFullName",
        "GetPackageFullName",
        "GetCurrentPackageFullName",
        "PrefetchVirtualMemory",
        "WaitOnAddress",
        "WakeByAddressSingle",
        "WakeByAddressAll",
        "IsWow64Process2",
        "SetProcessInformation",
        "GetProcessInformation",
        "SetThreadInformation",
        "DiscardVirtualMemory",
        "OfferVirtualMemory",
        "ReclaimVirtualMemory",
        "CopyFile2",
        "AddDllDirectory",
        "RemoveDllDirectory",
        "SetDefaultDllDirectories",
        "ResolveDelayLoadedAPI",
        "K32GetProcessMemoryInfo",
    },
    "user32.dll": {
        "GetDpiForWindow",
        "GetDpiForSystem",
        "SetProcessDpiAwarenessContext",
        "SetThreadDpiAwarenessContext",
        "GetThreadDpiAwarenessContext",
        "EnableNonClientDpiScaling",
        "AdjustWindowRectExForDpi",
        "GetSystemMetricsForDpi",
        "SystemParametersInfoForDpi",
        "AreDpiAwarenessContextsEqual",
        "GetWindowDpiAwarenessContext",
        "GetAwarenessFromDpiAwarenessContext",
        "GetPointerType",
        "GetPointerInfo",
        "GetPointerPenInfo",
        "GetPointerTouchInfo",
        "GetPointerFrameTouchInfo",
        "EnableMouseInPointer",
        "IsMouseInPointerEnabled",
        "RegisterPointerInputTarget",
        "InitializeTouchInjection",
        "InjectTouchInput",
        "GetDisplayAutoRotationPreferences",
        "SetDisplayAutoRotationPreferences",
    },
    "ntdll.dll": {
        "RtlWaitOnAddress",
        "RtlWakeAddressSingle",
        "RtlWakeAddressAll",
        "NtCreateUserProcess",
    },
    "dwmapi.dll": {
        "DwmGetUnmetTabRequirements",
    },
    "gdi32.dll": {
        "D3DKMTWaitForVerticalBlankEvent",
    },
    "advapi32.dll": {
        "EventSetInformation",
    },
    "shell32.dll": {
        "Shell_NotifyIconGetRect",
    },
    "ole32.dll": {
        "RoInitialize",
        "RoUninitialize",
        "RoGetActivationFactory",
    },
    "uiautomationcore.dll": {
        "UiaClientsAreListening",
        "UiaRaiseNotificationEvent",
        "UiaRaiseActiveTextPositionChangedEvent",
        "UiaRaiseTextEditTextChangedEvent",
    },
    "mfplat.dll": {
        "MFCreate2DMediaBuffer",
        "MFTEnum2",
        "MFCreateDXGIDeviceManager",
        "MFCreateDXGISurfaceBuffer",
    },
}


def rva_to_offset(sections: list[tuple[int, int, int, int]], rva: int) -> int:
    for vaddr, vsize, raw_off, raw_size in sections:
        span = max(vsize, raw_size)
        if vaddr <= rva < vaddr + span:
            return raw_off + (rva - vaddr)
    raise ValueError(f"RVA 0x{rva:x} not mapped to any section")


def read_cstr(data: bytes, off: int) -> str:
    end = data.find(b"\x00", off)
    if end == -1:
        end = len(data)
    return data[off:end].decode("ascii", errors="replace")


def parse_iat_list(data: bytes, sections: list[tuple[int, int, int, int]], thunk_rva: int) -> list[str]:
    imports: list[str] = []
    if thunk_rva == 0:
        return imports
    off = rva_to_offset(sections, thunk_rva)
    while True:
        (val,) = struct.unpack_from("<Q", data, off)
        off += 8
        if val == 0:
            break
        if val & (1 << 63):
            imports.append(f"Ordinal#{val & 0xFFFF}")
        else:
            name_rva = val & 0x7FFFFFFF
            name_off = rva_to_offset(sections, name_rva)
            _hint = struct.unpack_from("<H", data, name_off)[0]
            imports.append(read_cstr(data, name_off + 2))
    return imports


def audit_pe(path: Path, allow_ucrt: bool = False, verbose: bool = False) -> int:
    data = path.read_bytes()
    if data[:2] != b"MZ":
        print(f"ERROR: {path} is not a valid MZ executable", file=sys.stderr)
        return 1
    (pe_off,) = struct.unpack_from("<I", data, 0x3C)
    if data[pe_off : pe_off + 4] != b"PE\x00\x00":
        print(f"ERROR: {path} has invalid PE signature", file=sys.stderr)
        return 1

    coff_off = pe_off + 4
    machine, num_sections, _, _, _, opt_size, _ = struct.unpack_from("<HHIIIHH", data, coff_off)
    opt_off = coff_off + 20
    (magic,) = struct.unpack_from("<H", data, opt_off)
    if magic != 0x20B:
        print(f"ERROR: Expected PE32+ (0x20B), got 0x{magic:x}", file=sys.stderr)
        return 1

    major_os, minor_os, _, _, major_sub, minor_sub = struct.unpack_from("<HHHHHH", data, opt_off + 40)
    subsystem, dll_chars = struct.unpack_from("<HH", data, opt_off + 68)
    (num_rva_sizes,) = struct.unpack_from("<I", data, opt_off + 108)
    dd_off = opt_off + 112

    data_dirs = [struct.unpack_from("<II", data, dd_off + i * 8) for i in range(num_rva_sizes)]

    sec_off = opt_off + opt_size
    sections = []
    for i in range(num_sections):
        s_off = sec_off + i * 40
        vsize, vaddr, raw_size, raw_off = struct.unpack_from("<IIII", data, s_off + 8)
        sections.append((vaddr, vsize, raw_off, raw_size))

    print(f"File: {path} ({len(data):,} bytes)")
    print(f"Machine: 0x{machine:04x} | Subsystem: {subsystem} ({'WINDOWS_GUI' if subsystem == 2 else 'OTHER'})")
    print(f"OS Version: {major_os}.{minor_os} | Subsystem Version: {major_sub}.{minor_sub}")
    print(f"DllCharacteristics: 0x{dll_chars:04x}")

    def parse_imports(dir_idx: int, is_delay: bool) -> list[tuple[str, list[str]]]:
        if dir_idx >= len(data_dirs):
            return []
        rva, size = data_dirs[dir_idx]
        if rva == 0 or size == 0:
            return []
        off = rva_to_offset(sections, rva)
        result = []
        while True:
            if not is_delay:
                oft, _ts, _fwd, name_rva, ft = struct.unpack_from("<IIIII", data, off)
                off += 20
                if oft == 0 and name_rva == 0 and ft == 0:
                    break
                thunk_rva = oft if oft != 0 else ft
            else:
                _attrs, name_rva, _hmod, _iat, int_rva, _bound, _unload, _ts = struct.unpack_from(
                    "<IIIIIIII", data, off
                )
                off += 32
                if name_rva == 0:
                    break
                thunk_rva = int_rva
            dll_name = read_cstr(data, rva_to_offset(sections, name_rva))
            funcs = parse_iat_list(data, sections, thunk_rva)
            result.append((dll_name, funcs))
        return result

    std_imports = parse_imports(1, is_delay=False)
    delay_imports = parse_imports(13, is_delay=True)

    win8_blockers: list[str] = []
    ucrt_warnings: list[str] = []

    print(f"\n=== Standard Import Table ({len(std_imports)} DLLs) ===")
    for dll, funcs in std_imports:
        dll_low = dll.lower()
        print(f"  [{dll}] ({len(funcs)} imports)")
        if verbose:
            for fn in funcs:
                print(f"    - {fn}")
        if dll_low.startswith(WIN8_PLUS_DLL_PREFIXES) or dll_low in WIN8_PLUS_DLLS:
            win8_blockers.append(f"Win8+ DLL static import: {dll} ({len(funcs)} funcs: {', '.join(funcs[:6])})")
        if dll_low.startswith("api-ms-win-crt-") or dll_low in UCRT_OR_VCRT_DLLS:
            ucrt_warnings.append(f"UCRT/VCRT dynamic import (requires KB2999226 / VC++ redist on unpatched Win7): {dll}")
        bad_set = WIN8_PLUS_EXPORTS.get(dll_low, set())
        for fn in funcs:
            if fn in bad_set:
                win8_blockers.append(f"Win8+ API static import: {dll}!{fn}")

    print(f"\n=== Delay-Load Import Table ({len(delay_imports)} DLLs) ===")
    if not delay_imports:
        print("  (none)")
    for dll, funcs in delay_imports:
        print(f"  [{dll}] ({len(funcs)} delay-loaded imports)")
        if verbose:
            for fn in funcs:
                print(f"    - {fn}")

    print("\n=== Win7 SP1 x64 Audit Summary ===")
    if major_sub > 6 or (major_sub == 6 and minor_sub > 1):
        win8_blockers.append(f"Subsystem version {major_sub}.{minor_sub} > 6.1 (Windows 7 refuses to run)")
    if subsystem != 2:
        win8_blockers.append(f"Subsystem {subsystem} != 2 (WINDOWS_GUI)")

    for w in ucrt_warnings:
        print(f"  [{'WARN' if allow_ucrt else 'BLOCKER'}] {w}")
        if not allow_ucrt:
            win8_blockers.append(w)

    if win8_blockers:
        for b in win8_blockers:
            print(f"  [BLOCKER] {b}")
        return 2

    print("  [PASS] 0 Win8/Win10+ static DLL/symbol blockers detected (Win7 SP1 x64 load-safe)!")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit PE32+ binary for Windows 7 SP1 x64 load compatibility")
    parser.add_argument("exe", type=Path, help="Path to PE32+ .exe")
    parser.add_argument("--allow-ucrt", action="store_true", help="Warn instead of failing on dynamic VCRUNTIME140/api-ms-win-crt-* imports")
    parser.add_argument("-v", "--verbose", action="store_true", help="Print every imported function name")
    args = parser.parse_args()
    return audit_pe(args.exe, allow_ucrt=args.allow_ucrt, verbose=args.verbose)


if __name__ == "__main__":
    raise SystemExit(main())
