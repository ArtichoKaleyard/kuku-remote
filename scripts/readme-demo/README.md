# Regenerating Full Client README Screenshots & GIFs

All full-client README screenshots and animations are rendered from fictional sample data using a build-gated demo runtime (`VITE_KUKU_DEMO=1` at build time and `?demo=1` at runtime). Release builds omit `VITE_KUKU_DEMO`, so demo fixtures and the synthetic desktop renderer are completely tree-shaken from shipped binaries.

## Prerequisites

- **Node.js 22+** with workspace dependencies installed (`pnpm install --frozen-lockfile`)
- **Playwright** (`playwright` or `playwright-core`, or pass `KUKU_PLAYWRIGHT_MODULE`) and **Google Chrome** / Chromium (`CHROME_PATH`)
- **ffmpeg** (`FFMPEG_BIN`, defaults to `/opt/homebrew/bin/ffmpeg` or `ffmpeg` on `PATH`)

## Command

From the `kuku-remote/` directory:

```bash
node scripts/readme-demo/capture-full.mjs
```

### Optional Environment Overrides & Flags

| Variable / Flag | Purpose |
|---|---|
| `KUKU_PLAYWRIGHT_MODULE` | Path to an existing `playwright` or `playwright-core` package |
| `CHROME_PATH` | Path to Chrome / Chromium executable |
| `KUKU_DEMO_TMP` | Temporary directory for the demo Vite bundle and raw frames |
| `FFMPEG_BIN` | Path to `ffmpeg` binary |
| `--locales en,zh` | Capture only specific locale(s) (`en`, `zh`) |
| `--only home,stage` | Capture only specific asset name(s) |
| `--skip-build` | Reuse the existing `<tmp>/kuku-demo-dist` bundle |

## Outputs

Writes 14 PNG screenshots and 2 animated GIFs per locale (`en`, `zh`) in Light theme to `oss-overlay/assets/readme/{en,zh}/` (or `assets/readme/{en,zh}/` in the standalone OSS checkout):

- Desktop (`1920×1200` PNG, Light theme): `home.png`, `devices.png`, `remote-connect.png`, `stage.png`, `screen-wall.png`, `terminal.png`, `files.png`, `toolbox.png`, `settings-appearance.png` (General & right-side outline), `settings-security.png` (Security split cards & right-side outline), `announcements.png`
- Mobile (`780 px` / `1688 px` PNG, Light theme): `mobile-devices.png`, `mobile-profile.png`, `mobile-stage.png`
- Animated demos (`960 px` GIF, Light theme): `demo-stage.gif`, `demo-terminal.gif`
