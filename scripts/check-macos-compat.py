#!/usr/bin/env python3
"""Audit a macOS Mach-O binary for minimum OS version (`minos`) and forbidden hard-linked
frameworks (such as non-weak `ScreenCaptureKit.framework` blocking macOS 11 Big Sur launch).

Usage:
  python3 scripts/check-macos-compat.py --max-minos 11.0 [-v] <binary_path>
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from typing import List, Tuple

# Frameworks introduced after macOS 11.0 that must NEVER be hard-linked (`LC_LOAD_DYLIB`)
# in a binary targeting macOS 11.0 Big Sur (`LC_LOAD_WEAK_DYLIB` is allowed).
FORBIDDEN_HARD_FRAMEWORKS = (
    "ScreenCaptureKit.framework",
    "ExtensionKit.framework",
    "AppIntents.framework",
    "SwiftData.framework",
    "TipKit.framework",
    "DockKit.framework",
    "BrowserEngineKit.framework",
    "Translation.framework",
    "WritingTools.framework",
)


def parse_version_tuple(raw: str) -> Tuple[int, int, int]:
    parts = [int(p) for p in raw.strip().split(".")[:3]]
    while len(parts) < 3:
        parts.append(0)
    return (parts[0], parts[1], parts[2])


def run_otool(binary: str) -> str:
    env = os.environ.copy()
    if "DEVELOPER_DIR" not in env and os.path.isdir("/Library/Developer/CommandLineTools"):
        env["DEVELOPER_DIR"] = "/Library/Developer/CommandLineTools"
    proc = subprocess.run(
        ["otool", "-l", binary],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"otool -l failed ({proc.returncode}): {proc.stderr.strip()}")
    return proc.stdout


def audit_macho(text: str, max_minos: str) -> Tuple[List[str], List[str], List[str], List[str]]:
    minos_versions: List[str] = []
    hard_dylibs: List[str] = []
    weak_dylibs: List[str] = []

    current_cmd = None
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if line.startswith("cmd "):
            current_cmd = line.split()[1]
            continue
        if current_cmd == "LC_BUILD_VERSION" and line.startswith("minos "):
            minos_versions.append(line.split()[1])
        elif current_cmd == "LC_VERSION_MIN_MACOSX" and line.startswith("version "):
            minos_versions.append(line.split()[1])
        elif current_cmd in ("LC_LOAD_DYLIB", "LC_REEXPORT_DYLIB") and line.startswith("name "):
            name = line[len("name ") :].split(" (offset")[0].strip()
            hard_dylibs.append(name)
        elif current_cmd == "LC_LOAD_WEAK_DYLIB" and line.startswith("name "):
            name = line[len("name ") :].split(" (offset")[0].strip()
            weak_dylibs.append(name)

    errors: List[str] = []
    max_tuple = parse_version_tuple(max_minos)
    if not minos_versions:
        errors.append("Missing LC_BUILD_VERSION minos / LC_VERSION_MIN_MACOSX version in Mach-O headers")
    else:
        for mv in minos_versions:
            if parse_version_tuple(mv) > max_tuple:
                errors.append(f"Binary minos {mv} exceeds allowed maximum {max_minos}")

    for dylib in hard_dylibs:
        for fw in FORBIDDEN_HARD_FRAMEWORKS:
            if re.search(rf"(^|/){re.escape(fw)}(/|$)", dylib):
                errors.append(
                    f"Hard-linked post-11.0 framework in LC_LOAD_DYLIB (must be weak_framework): {dylib}"
                )

    return minos_versions, hard_dylibs, weak_dylibs, errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify macOS Mach-O deployment target compatibility")
    parser.add_argument("binary", help="Path to macOS Mach-O executable")
    parser.add_argument(
        "--max-minos",
        default="11.0",
        help="Maximum allowed LC_BUILD_VERSION minos (default: 11.0)",
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="Print full load commands summary")
    args = parser.parse_args()

    if not os.path.isfile(args.binary):
        print(f"ERROR: Binary not found: {args.binary}", file=sys.stderr)
        return 2

    try:
        otool_out = run_otool(args.binary)
    except RuntimeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    minos_versions, hard_dylibs, weak_dylibs, errors = audit_macho(otool_out, args.max_minos)

    print(f"File: {args.binary}")
    print(f"minos: {', '.join(minos_versions) if minos_versions else 'unknown'} (max allowed: {args.max_minos})")
    print(f"Hard dylibs ({len(hard_dylibs)}), Weak dylibs ({len(weak_dylibs)})")
    if args.verbose:
        for w in weak_dylibs:
            print(f"  [WEAK] {w}")
        for h in hard_dylibs:
            print(f"  [HARD] {h}")

    if errors:
        for err in errors:
            print(f"  [FAIL] {err}", file=sys.stderr)
        return 1

    print(f"  [PASS] Mach-O compatible with macOS >= {args.max_minos} (0 post-{args.max_minos} hard dylib blockers).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
