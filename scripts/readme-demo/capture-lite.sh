#!/usr/bin/env bash
set -euo pipefail

# Headless README screenshot & GIF generator for KuKu Remote Lite (`kuku-remote-lite`).
#
# Uses the build-gated `--features readme-demo` offscreen renderer (`cpui::Offscreen`) so no
# OS window or screen-recording permission is required, then encodes 1600px PNGs and 960px GIFs
# with ffmpeg into `<assets>/readme/{en,zh}/`.
#
# Usage:
#   bash kuku-remote/scripts/readme-demo/capture-lite.sh [--lang en|zh|all]

LANG_FILTER="all"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --lang)
      LANG_FILTER="${2:-all}"
      shift 2
      ;;
    -h|--help)
      sed -n '4,14p' "$0"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument '$1'" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLIENT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
if [[ -f "$CLIENT_ROOT/Cargo.toml" ]]; then
  WORKSPACE_ROOT="$CLIENT_ROOT"
else
  WORKSPACE_ROOT="$(cd "$CLIENT_ROOT/.." && pwd)"
fi

if [[ -d "$CLIENT_ROOT/oss-overlay/assets" ]]; then
  ASSETS_DIR="$CLIENT_ROOT/oss-overlay/assets"
else
  ASSETS_DIR="$CLIENT_ROOT/assets"
fi

CARGO_BIN="${CARGO:-cargo}"
FFMPEG_BIN="${FFMPEG:-}"
if [[ -z "$FFMPEG_BIN" ]]; then
  if command -v ffmpeg >/dev/null 2>&1; then
    FFMPEG_BIN="$(command -v ffmpeg)"
  elif [[ -x "/opt/homebrew/bin/ffmpeg" ]]; then
    FFMPEG_BIN="/opt/homebrew/bin/ffmpeg"
  else
    echo "ERROR: ffmpeg is required but was not found on PATH" >&2
    exit 1
  fi
fi

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-target}"
TMP="${KUKU_DEMO_TMP:-${TMPDIR:-/tmp}}"
if [[ "$(uname -s)" == "Darwin" ]]; then
  export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-11.0}"
fi
export TMPDIR="$TMP"
mkdir -p "$TMP"

if [[ "$CARGO_TARGET_DIR" = /* ]]; then
  TARGET_ABS="$CARGO_TARGET_DIR"
else
  TARGET_ABS="$WORKSPACE_ROOT/$CARGO_TARGET_DIR"
fi

echo "==> Building kuku-remote-lite (--features readme-demo)..."
(
  cd "$WORKSPACE_ROOT"
  "$CARGO_BIN" build -p kuku-remote-lite --features readme-demo
)

BIN_EXT=""
if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* || "$(uname -s)" == CYGWIN* ]]; then
  BIN_EXT=".exe"
fi
BIN_PATH="$TARGET_ABS/debug/kuku-remote-lite${BIN_EXT}"
if [[ ! -x "$BIN_PATH" ]]; then
  echo "ERROR: Built binary not found at $BIN_PATH" >&2
  exit 1
fi

SCENES=(
  "lite-remote"
  "lite-remote-light"
  "lite-host"
  "lite-relay"
  "lite-service"
  "lite-stage"
  "lite-stage-fullscreen"
)

case "$LANG_FILTER" in
  all) LOCALES=("en" "zh") ;;
  en|zh) LOCALES=("$LANG_FILTER") ;;
  *)
    echo "ERROR: --lang must be 'en', 'zh', or 'all' (got '$LANG_FILTER')" >&2
    exit 1
    ;;
esac

WORK_ROOT="$(mktemp -d "${TMP%/}/kuku-lite-demo.XXXXXX")"
trap 'rm -rf "$WORK_ROOT"' EXIT

for lang in "${LOCALES[@]}"; do
  render_dir="$WORK_ROOT/render-$lang"
  data_dir="$WORK_ROOT/data-$lang"
  out_dir="$ASSETS_DIR/readme/$lang"
  mkdir -p "$render_dir" "$data_dir" "$out_dir"

  echo "==> Rendering KuKu Remote Lite scenes (lang=$lang)..."
  KUKU_LITE_DEMO_LANG="$lang" \
  KUKU_LITE_DEMO_RENDER_DIR="$render_dir" \
  KUKU_REMOTE_DATA_DIR="$data_dir" \
    "$BIN_PATH"

  for scene in "${SCENES[@]}"; do
    ppm_in="$render_dir/${scene}.ppm"
    png_out="$out_dir/${scene}.png"
    "$FFMPEG_BIN" -y -loglevel error \
      -i "$ppm_in" \
      -vf "scale=1600:-1:flags=lanczos" \
      -frames:v 1 -update 1 \
      "$png_out"
  done

  gif_out="$out_dir/demo-lite.gif"
  "$FFMPEG_BIN" -y -loglevel error \
    -framerate 10 -i "$render_dir/frames/frame_%04d.ppm" \
    -vf "scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3" \
    -loop 0 \
    "$gif_out"

  echo "    Written assets in $out_dir:"
  ls -lh "$out_dir"/lite-*.png "$out_dir/demo-lite.gif"
done

echo "==> Done regenerating KuKu Remote Lite README assets."
