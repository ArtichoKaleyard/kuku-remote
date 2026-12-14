# Regenerating KuKu Remote Lite README Assets (`LITE.md`)

All **KuKu Remote Lite** screenshots and the animated GIF under `assets/readme/{en,zh}/` are generated deterministically from fictional sample fixtures using a build-gated headless offscreen mode (`--features readme-demo`).

## How it works

1. **Build-gated demo mode (`--features readme-demo`)**:
   - Release builds never enable `readme-demo`, so zero fixture data or renderer code ships in production binaries.
   - When `kuku-remote-lite` is built with `--features readme-demo` and `KUKU_LITE_DEMO_RENDER_DIR` is set, `main()` skips single-instance locking, network startup side effects, and OS window creation.
2. **Headless `cpui::Offscreen` rendering**:
   - Renders directly into an in-memory `1080×720` logical target at `2×` scale (`2160×1440` physical pixels), avoiding any OS screen-recording permission requirement.
   - Uses `FontSet::default()` with `cjk_language` aligned to the target locale (`en-US` or `zh-CN`) so both Latin and Simplified Chinese glyphs render cleanly.
3. **Loopback KRP host & synthetic desktop**:
   - Spawns a local `KrpHostServer` on `127.0.0.1:0` backed by a procedural 1920×1080 Windows 11-style desktop (`src-lite/src/demo/desktop.rs`).
   - Drives real pointer clicks and hover moves through `cpui` accessibility bounds to connect, switch stream quality, toggle fullscreen, and trigger the top-edge HUD auto-reveal/hide behavior.
4. **Encoding**:
   - Static screenshots are scaled with `ffmpeg` (`lanczos`) to `1600 px` wide PNGs.
   - The timeline animation (`frames/frame_%04d.ppm`) is encoded at `10 fps`, `960 px` wide using two-pass palette generation (`stats_mode=diff`) into `demo-lite.gif`.

## Prerequisites

- Rust toolchain (`cargo`) matching the workspace `rust-version`
- `ffmpeg` available on `PATH` (or `FFMPEG=/path/to/ffmpeg`)

## Quick regeneration

From the repository root:

```bash
bash scripts/readme-demo/capture-lite.sh
```

In a monorepo checkout (where this script lives under `kuku-remote/scripts/readme-demo/`), run:

```bash
bash kuku-remote/scripts/readme-demo/capture-lite.sh
```

Optional flags & environment variables:

- `--lang en` or `--lang zh`: render only one locale instead of both `en` and `zh`.
- `CARGO_TARGET_DIR`: custom Cargo build directory (defaults to `target`).
- `KUKU_DEMO_TMP`: temporary scratch directory for intermediate PPM frames and demo app state (defaults to `${TMPDIR:-/tmp}`).
- `MACOSX_DEPLOYMENT_TARGET`: defaults to `11.0` on macOS.

## Generated files

For each locale (`en` and `zh`), the script writes into `<assets>/readme/<lang>/`:

| File | Description |
|---|---|
| `lite-remote.png` | Devices & Remote Control hub (dark theme) |
| `lite-remote-light.png` | Devices & Remote Control hub (light theme) |
| `lite-host.png` | Local Host & Security tab (ID, dynamic code, toggles, trusted controllers) |
| `lite-relay.png` | Relays, Private Cloud & Network Proxy tab |
| `lite-service.png` | Settings, Updates & Diagnostics tab |
| `lite-stage.png` | Live remote viewer with HUD bar visible |
| `lite-stage-fullscreen.png` | Edge-to-edge fullscreen viewer with HUD hidden |
| `demo-lite.gif` | Animated walkthrough: connect → stream → switch quality → fullscreen → top-edge HUD reveal/hide |

## Zero-warning & feature verification

```bash
cargo clippy -p kuku-remote-lite --all-targets -- -D warnings
cargo clippy -p kuku-remote-lite --features readme-demo --all-targets -- -D warnings
cargo test -p kuku-remote-lite
```
