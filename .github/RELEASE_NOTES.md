# KuKu Remote `v0.1.9.019` (2026-12-20)

**Fix mobile two-finger scroll on macOS hosts by emitting native trackpad scroll phases, Fix Windows/Linux pre-login unlock handover closing the remote stage window or dropping offline & Add Experimental KuKu-GFX Hybrid Lossless Desktop Encoding & Open-Source kuku-gfx Tile Codec**  
*修复 iPhone / 移动端双指滚动控 Mac 无响应问题、修复 Windows/Linux 预登录解锁进桌面时误关闭远控窗口及短暂失联问题与新增实验性 KuKu-GFX 混合无损桌面编码与 kuku-gfx 开源编解码引擎*

### 🐛 Bug Fixes
- **`mobile-input`**: Fix mobile two-finger scroll showing scrolling feedback on iPhone with no response on macOS hosts by emitting KRP WheelScroll Began/Changed/Ended/Cancelled phases for trackpad-capable hosts (native continuous macOS CoreGraphics trackpad scroll) and bypassing iOS WKWebView multi-touch getCoalescedEvents batching mismatches.
- **`prelogin`**: Fix Windows/Linux pre-login handover calling emergency_stop('user_session_takeover'), which emitted KICKED_BY_HOST_USER and forced controllers to close the remote stage window instead of auto-reconnecting: add graceful yield_for_session_takeover without advancing session_kick_epoch or setting shield_paused, extend Windows post-login autostart takeover ceiling from 25s to 60s, and clean up yield_flag after worker exit.

### ✨ Improvements & Architecture
- **`gfx`**: Added experimental KuKu-GFX hybrid lossless text sharpening engine (disabled by default with zero overhead when off) powered by the standalone open-source kuku-gfx v1 lossless screen tile codec (7-mode adaptive palette/QOI+LZ4, 4-phase rotating dirty diff, AVX2/NEON/WASM SIMD acceleration, foveated idle convergence, row-strip upload coalescing, Lite PureTile mode, and zero-black-screen circuit-breaker fallback)

### 📋 中文更新说明
- **[修复 · `mobile-input`]** 修复 iPhone 等移动端双指滚动控制 macOS 时提示“滚动”但 Mac 无响应的问题：在 MobileMouseGestures 中为双指滚动补齐完整的 Began / Changed / Ended / Cancelled 触控板阶段标记（匹配 macOS 原生连续滚动事件协议，不再落入非连续像素回退分支），并在 iOS 多指手势期间规避 WKWebView getCoalescedEvents 多指合并异常。
- **[修复 · `prelogin`]** 修复 Windows/Linux 预登录服务在用户解锁进入桌面交接给桌面端时调用 emergency_stop 误发 KICKED_BY_HOST_USER 导致主控端远控窗口被强制关闭且停止自动重连的问题：新增无踢人、不置位 shield_paused 的优雅交接方法 yield_for_session_takeover，使主控端保持窗口打开并无缝自动重连至桌面会话；同步将 Windows 登录后等待桌面端自启动接管的兜底超时从 25 秒放宽至 60 秒并补齐标志文件清理，减少慢启动场景下的失联。
- **[优化 · `gfx`]** 新增实验性 KuKu-GFX 混合无损文字增强引擎（默认关闭、关闭态零开销）与独立开源无损屏幕图块编解码库 kuku-gfx v1（7 模式自适应调色板/QOI+LZ4、4 相位旋转脏区差分、AVX2/NEON/WASM SIMD 加速、焦点优先静止收敛、行条带合批上传、Lite PureTile 直通及异常自动零黑屏熔断回退）

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`
- **macOS Apple Silicon (`arm64`)**: `KuKu-Remote-0.1.9.019-arm64.dmg`, `kuku-darwin-arm64`, `kuku-remote-agent-darwin-arm64`
- **macOS Intel (`x86_64`)**: `KuKu-Remote-0.1.9.019-x64.dmg`, `kuku-darwin-x64`, `kuku-remote-agent-darwin-x64`
- **Linux (`x86_64` & `aarch64`)**: `.deb`, `.AppImage`, static `kuku-remote-agent-*`, `kuku-linux-*`
- **Android (`arm64-v8a`, fixed release keystore SHA-256)**: `full`, `controller`, `agent` APKs
- **iOS / iPadOS 14+ (`arm64`)**: `KuKu-Remote-ios-arm64-unsigned.ipa`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
