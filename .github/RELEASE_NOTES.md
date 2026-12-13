# KuKu Remote `v0.1.8.0087` (2026-12-13)

**Fix iOS SideStore App Extension ASCII Name, Elevated Windows WebView2 Fullscreen Cursor, Control Center Display Controls & Device List Flicker**  
*修复 iOS SideStore 自签扩展英文名校验、Windows 管理员权限全屏光标冻结、控制中心画面调节与设备列表闪空*

### 🐛 Bug Fixes
- **`remote`**: Changed the iOS ReplayKit broadcast upload extension (KukuReplayKitBroadcast.appex) CFBundleDisplayName to pure-ASCII 'KuKu Broadcast' with packaging ASCII verification so SideStore/AltStore appIdName refreshes no longer fail on non-ASCII characters; fixed elevated Windows WebView2 ignoring environment browser flags by programmatically passing matching additionalBrowserArgs (including disabling DCompPresenter and DirectComposition MPO) across tauri.conf.json and all native window builders to eliminate borderless fullscreen cursor freezes; distinguished synchronous hardware MFTs from software CPU MFTs with diagnostic logging and unlocked manual up-to-60fps / 20Mbps ceilings, enabled Desktop Control Center 90-degree screen rotation and custom zoom slider/presets, and propagated SetDisplayResolution quality changes immediately; eliminated My Devices empty-list flickering by preserving last-known per-source lists on transient fetch errors, dropping out-of-order polls, extending keep-alive pool timeout with fresh-connection retry, and skipping uninitialized rev=0 directory snapshots.

### 📋 中文更新说明
- **[修复 · `remote`]** 将 iOS 屏幕共享扩展（KukuReplayKitBroadcast.appex）的 CFBundleDisplayName 改为纯英文 KuKu Broadcast（CFBundleDevelopmentRegion 设为 en）并增加 IPA 打包纯 ASCII 校验，解决 SideStore / AltStore 刷新自签时因含中文名被苹果签名接口拒绝的问题；修复 Windows 端在管理员权限下 WebView2 忽略环境变量的问题，在 tauri.conf.json 与全部原生 WebviewWindowBuilder 统一编程注入 additionalBrowserArgs（含禁用 DCompPresenter 与 DirectComposition MPO 合成）彻底消除无边框全屏硬件光标冻结；区分 Windows 同步硬件 MFT 与系统 CPU 软件 MFT（记录硬件回退原因并放开手动 60fps / 20Mbps 上限），修复桌面端控制中心「旋转画面 90°」按钮、补充「自定义缩放」百分比预设与滑块、并立即同步切换分辨率后的流控与动态帧率标志；彻底修复前端每 5 秒轮询将偶发网络错误吞并成空数组、无乱序保护、HTTP 连接池 6 秒超时撞车及信令句柄重建推送 rev=0 空列表导致「我的设备」频繁闪空的问题。

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`, `kuku-remote-core-win-x64-0.1.8.0087.exe.gz`
- **macOS Apple Silicon (`arm64`)**: `KuKu-Remote-0.1.8.0087-arm64.dmg`, `KuKu-Remote-macos-arm64-0.1.8.0087.app.tar.gz`, `kuku-darwin-arm64`, `kuku-remote-agent-darwin-arm64`
- **macOS Intel (`x86_64`)**: `KuKu-Remote-0.1.8.0087-x64.dmg`, `KuKu-Remote-macos-x64-0.1.8.0087.app.tar.gz`, `kuku-darwin-x64`, `kuku-remote-agent-darwin-x64`
- **Linux (`x86_64` & `aarch64`)**: `.deb`, `.AppImage`, `kuku-remote-core-linux-x64-0.1.8.0087.gz`, static `kuku-remote-agent-*`, `kuku-linux-*`
- **Android (`arm64-v8a`, fixed release keystore SHA-256)**: `full`, `controller`, `agent` APKs
- **iOS / iPadOS 14+ (`arm64`)**: `KuKu-Remote-ios-arm64-unsigned.ipa`
- **Split UI OTA (`UIBundle`)**: `ui-bundle-0.1.8.0087.tar.gz`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
