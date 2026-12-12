# KuKu Remote `v0.1.8.0083` (2026-12-13)

**Unify Open-Source Maintainer and Release Attribution to Mxucc, Speed Up Common Windows Desktop D3D11 Downscales with Pixel-Exact SSE4.1 & Grouped Bilinear Filtering, Add Remote Top Bar Pin, Draggable Pull-Tab, and Lock-Hide Anti-Mistouch Modes & 2 More Updates**  
*统一开源仓库维护者与发版归属为 Mxucc、优化 Windows 被控端 D3D11 像素级对齐 SSE4.1 2:1 与 3:2/4:3 高速降采样、新增远控上边栏图钉固定、可拖拽窄拉手与锁定隐藏防误触模式等 5 项更新*

### 🐛 Bug Fixes
- **`ios`**: Add Universal UIDeviceFamily=[1,2] and deterministic UILaunchScreen metadata to the main iOS app and ReplayKit Broadcast extension, eliminating 320×480 iPhone compatibility-mode letterboxing and unlocking native iPadOS Retina full-screen, Split View, Slide Over, and Stage Manager
- **`ui`**: Eliminate JSX/CSS split-brain when iPads attach a Magic Keyboard or Bluetooth mouse, add multi-column tablet device grids, 320px Split-View toolbar/tab wrapping, iPad file-picker popover anchoring, and accurate iPadOS arm64 system telemetry
- **`net`**: Add /32 subnet-preserving IPv6 redaction to uploaded diagnostic logs and crash breadcrumbs, and integrate Darwin CFNetworkCopySystemProxySettings plus ipsec* tunnel classification for accurate iOS/macOS proxy and VPN detection
- **`input`**: Decoupled and fixed sticky Alt/Option modifiers across 4 layers when controlling macOS from Windows: prevented Windows WH_KEYBOARD_LL mid-hold swallowing and stale GetAsyncKeyState resurrection while draining swallowed releases on disarm; added frontend live-modifier reconciliation and symmetric key-up delivery in App.tsx/hidKeyMap.ts; isolated macOS CGEvent injection onto kCGEventSourceStatePrivate(-1) with lower-16-bit NX_DEVICE modifier mask clearing and authoritative host-side stale modifier reconciliation across macOS, Windows, and Linux.

### ✨ Improvements & Architecture
- **`windows`**: Merged community contributor @ultraypy's pixel-exact Windows D3D11 mapped-frame downscale optimization: fused 16-byte-aligned 2:1 BGRA/RGBA SSE4.1 streaming readback and single-rounded 2x2 averaging (~79% faster on 4K->1080p and 2K->720p), added repeating horizontal phase-group filtering for 3:2 and 4:3 downscales (~41% faster on 4K->2K and 2K->1080p), and bounded reusable row scratch slices to active source width
- **`ui`**: Overhaul remote stage top bar and mobile top-left HUD anti-mistouch controls across all controller and target platforms: replace the full-width 0ms fullscreen top-edge hover strip with four persisted modes—Smart Default, Always Pinned (non-overlapping top row even in fullscreen), 64px Horizontally Draggable Pull-Tab (click or 250ms hover dwell to expand, clamped clear of macOS traffic lights and the Android right dock rail), and Locked Hidden (toggled via global hotkey Ctrl+Alt+Shift+H with automatic inward-expanding side FloatingBall restore)—plus collapsible/draggable side-tab and lock-hide support for mobile top-left HUDs.

### 🔧 Build, Signing & Release Pipeline
- **`release`**: Unified Git commit/tag authorship, Cargo package author metadata, and GitHub Release publisher attribution across all five open-source repositories (kuku-apk, kuku-core, kuku-proto, kuku-remote, kuku-relay) to maintainer Mxucc while preserving strict clean-room path and credential scrubbing

### 📋 中文更新说明
- **[构建 · `release`]** 将五大开源仓库（kuku-apk / kuku-core / kuku-proto / kuku-remote / kuku-relay）的导出脚本、Cargo 包作者元数据及 GitHub Release 发版归属统一规范为维护者 Mxucc，同时保持本地路径与敏感信息脱敏门禁
- **[优化 · `windows`]** 合入社区贡献者 @ultraypy 的 Windows 被控端 D3D11 映射帧像素级对齐降采样加速：在 x86_64 SSE4.1 下融合 16 字节对齐 BGRA/RGBA 2:1（如 4K→1080p、2K→720p）流式读取与 2×2 单次舍入均值计算（中位耗时下降约 79%），为 3:2（4K→2K）与 4:3（2K→1080p）水平重采样引入固定周期相位插值（耗时下降约 41%），并收敛复用行缓存至当前有效源宽度
- **[优化 · `ui`]** 重构全端远控顶部工具栏与左上角状态栏防误触交互：移除桌面/Web 全屏顶边 100% 全宽 0ms 悬停触发带，新增「智能默认 / 图钉始终固定（全屏独立顶行零遮挡远端网页标签与 macOS 菜单栏） / 64px 可左右拖拽窄胶囊拉手（点击即时展开或鼠标驻留 250ms 展开，自动避让 macOS 红黄绿灯与 Android 右侧边栏） / 锁定彻底隐藏（支持 Ctrl+Alt+Shift+H 全局热键一键切换，并自动联动左/右侧向内展开的吸附悬浮球一键恢复）」四档模式；同步支持移动端与小窗左上角状态栏一键收起为侧边可上下拖动角标或锁定隐藏，彻底消除关闭网页标签与应用顶部按钮时的误触。
- **[修复 · `ios`]** 补齐 iOS 主包与 ReplayKit 录屏扩展 UIDeviceFamily=[1,2] 及原生 UILaunchScreen 声明，解除 iPadOS 320×480 手机兼容模式黑边小窗，完整支持 iPad 原生视网膜全屏、分屏浏览（Split View）、侧拉（Slide Over）与台前调度（Stage Manager）
- **[修复 · `ui`]** 修复 iPad 全屏外接妙控键盘/鼠标（hover:hover）时的导航栏与远控 HUD 样式分裂问题，新增平板宽屏自适应多列设备网格、320px 窄分屏工具栏与弹窗标签防截断、文件选择气泡锚点及 iPadOS 桌面级 UA 系统架构识别
- **[修复 · `net`]** 补齐上传诊断日志与崩溃面包屑的 IPv6 /32 前缀保留脱敏，并接入 Darwin CFNetworkCopySystemProxySettings 与 ipsec* 隧道探测以准确识别 iOS/macOS 代理及系统 VPN 环境
- **[修复 · `input`]** 从 Windows 低级键盘钩子、前端修饰键状态机与 macOS/Windows/Linux 被控端注入四层彻底解耦修复 Alt 松开后仍触发 Alt+F 等组合键的问题：禁止 WH_KEYBOARD_LL 半途吞键污染 GetAsyncKeyState 并在解钩时补发挂起释放、前端按实时修饰键状态自动回收残留修饰键并修复焦点切入输入框丢失 keyup、macOS 被控端改用私有 CGEventSource(-1) 清除低 16 位 NX_DEVICE 修饰位并按报文权威修饰位自动纠偏释放粘滞 Option/Cmd/Ctrl/Shift。

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`, `kuku-remote-core-win-x64-0.1.8.0083.exe.gz`
- **macOS Apple Silicon (`arm64`)**: `KuKu-Remote-0.1.8.0083-arm64.dmg`, `KuKu-Remote-macos-arm64-0.1.8.0083.app.tar.gz`, `kuku-darwin-arm64`, `kuku-remote-agent-darwin-arm64`
- **macOS Intel (`x86_64`)**: `KuKu-Remote-0.1.8.0083-x64.dmg`, `KuKu-Remote-macos-x64-0.1.8.0083.app.tar.gz`, `kuku-darwin-x64`, `kuku-remote-agent-darwin-x64`
- **Linux (`x86_64` & `aarch64`)**: `.deb`, `.AppImage`, `kuku-remote-core-linux-x64-0.1.8.0083.gz`, static `kuku-remote-agent-*`, `kuku-linux-*`
- **iOS / iPadOS 14+ (`arm64`)**: `KuKu-Remote-ios-arm64-unsigned.ipa`
- **Split UI OTA (`UIBundle`)**: `ui-bundle-0.1.8.0083.tar.gz`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
