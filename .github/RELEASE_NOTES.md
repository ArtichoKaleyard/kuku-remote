# KuKu Remote `v0.1.9.024` (2026-12-20)

**Fix KuKu-GFX Dark-UI Color Mismatch Between Lossless Tiles and Video Blocks & Fix Disappearing or Frozen Mouse Cursor in 1:1 Fullscreen Resolution Switch and Static-Desktop Hover Stall**  
*修复 KuKu-GFX 暗色界面图块与视频流色差及光标闪烁黑块问题、修复 1:1 全屏切换分辨率后鼠标指针消失停滞及静态桌面悬停误降级问题*

### 🐛 Bug Fixes
- **`remote`**: Aligned sRGB transfer characteristics (IEC 61966-2-1) and BT.709 studio-range color matrices across multi-platform H.264/HEVC encoders, client SPS VUI normalization, and Lite software decoding, eliminating dark-input-box luminance seams and cursor-blink block mismatches.
- **`remote`**: Fixed an issue where entering 1:1 fullscreen across mismatched screen resolutions could hide or freeze the mouse pointer after host display mode switching, and prevented passive mouse hover on static desktops from triggering false stream stalls.

### 📋 中文更新说明
- **[修复 · `remote`]** 统一多端 H.264/HEVC 硬件编码、客户端 SPS VUI 色彩空间改写与轻量版软解的 sRGB 传递特性（IEC 61966-2-1）及 BT.709 色域矩阵，消除暗色输入框下无损图块与视频分块的灰阶断层及光标闪烁色差。
- **[修复 · `remote`]** 修复不同分辨率屏幕开启 1:1 全屏自动切换被控端分辨率后，鼠标指针偶发隐藏不显示、无法移动，以及静态画面移动鼠标触发视频流误重连的问题。

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`, `kuku-remote-core-win-x64-0.1.9.024.exe.gz`
- **macOS Apple Silicon (`arm64`)**: `KuKu-Remote-0.1.9.024-arm64.dmg`, `KuKu-Remote-macos-arm64-0.1.9.024.app.tar.gz`, `kuku-darwin-arm64`, `kuku-remote-agent-darwin-arm64`
- **macOS Intel (`x86_64`)**: `KuKu-Remote-0.1.9.024-x64.dmg`, `KuKu-Remote-macos-x64-0.1.9.024.app.tar.gz`, `kuku-darwin-x64`, `kuku-remote-agent-darwin-x64`
- **Linux (`x86_64` & `aarch64`)**: `.deb`, `.AppImage`, `kuku-remote-core-linux-x64-0.1.9.024.gz`, static `kuku-remote-agent-*`, `kuku-linux-*`
- **Android (`arm64-v8a`, fixed release keystore SHA-256)**: `full`, `controller`, `agent` APKs
- **iOS / iPadOS 14+ (`arm64`)**: `KuKu-Remote-ios-arm64-unsigned.ipa`
- **Split UI OTA (`UIBundle`)**: `ui-bundle-0.1.9.024.tar.gz`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
