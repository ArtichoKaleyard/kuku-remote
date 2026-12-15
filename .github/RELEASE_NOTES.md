# KuKu Remote `v0.1.9.007` (2026-12-16)

**Fix enabling local host control unexpectedly switching duplicated physical Windows monitors to Extend mode & Fix Windows keyhook leak/fullscreen rearm & UDP warning, Kylin Wayland Lite tray reveal & silent exit, and cross-platform Device More-menu Webhook**  
*修复开启本机被控时误将双物理显示器“复制”模式切为“扩展”模式的问题、修复 Windows 华硕 Win 键重挂短路与 UDP 误报、麒麟 Wayland Lite 托盘与退出、及全端设备更多菜单 Webhook 入口*

### 🐛 Bug Fixes
- **`windows`**: Fixed an issue on Windows where display enumeration (maybe_uncollapse_cloned_virtual_display_win32) mistook dual physical monitors in Duplicate mode for a collapsed virtual display whenever an unattached indirect/virtual display adapter existed and forced SetDisplayConfig(SDC_TOPOLOGY_EXTEND) (Issue #23). Auto-extend is now strictly limited to actively attached KuKu-managed virtual displays or headless Basic Display + virtual display collapses, with CCD clone detection scoped by (adapter_id, source_id) and indirect/virtual target technology.
- **`client-and-lite`**: 1. Fix Windows controller WH_KEYBOARD_LL re-arm propagation & telemetry (fb_b3236acd): forward reason="leak" and reason="fullscreen" past cached state checks during leaked DOM keys and 160ms fullscreen settle, add worker-thread foreground executable basename (fg_exe) & swallow-to-steal elapsed telemetry, and suppress the spurious post-drought LAN UDP initial-activation failure warning.
2. Fix Kylin Wayland / XWayland Lite tray reveal and silent exit (fb_0614460c): persist hide-to-tray preference, close/reopen main window with deferred focus ticks in Wayland compositor sessions (including XWayland), prevent windowless self-quit on silent autostart boot, fall back to opening the main window if tray registration keeps failing, and log/continue on single-instance unavailable errors.
3. Expose Power Webhook (Smart Plug) directly inside the Device 'More' menu on desktop/Web and the top-level mobile sheet (fb_5b2c9759) for non-VM devices with live enabled-badge refresh and Android Back support.

### 📋 中文更新说明
- **[修复 · `windows`]** 修复 Windows 桌面枚举（list_monitors / maybe_uncollapse_cloned_virtual_display_win32）在存在未附着虚拟/间接显示适配器时，误将双物理显示器「复制（Duplicate）」拓扑识别为虚拟屏折叠并强制调用 SetDisplayConfig(SDC_TOPOLOGY_EXTEND) 的问题（Issue #23）：严格限定仅在 KuKu 托管虚拟屏已附着或无头 Basic Display + 已附着虚拟屏折叠场景下才自动展开，且 CCD 共享源判定按 (adapter_id, source_id) 配对并校验间接虚拟输出目标。
- **[修复 · `client-and-lite`]** 1. 修复 Windows 控制端系统键重挂透传与遥测（fb_b3236acd）：前端漏键恢复与全屏 160ms 二次稳定均改为透传 reason="leak" / "fullscreen" 并绕过缓存短路以真正重挂 WH_KEYBOARD_LL；为 [input.keyhook] 补充后台线程查询前台进程名（fg_exe）及 Win 键吞并后前台切换耗时，同时修复局域网 UDP 激活后降级 TCP 时误报初始激活失败警告的问题。
2. 修复银河麒麟 Wayland / XWayland 极速版托盘拉起与启动退出缺陷（fb_0614460c）：将“关闭主窗口时最小化到托盘”配置持久化；Wayland 会话（含 XWayland 兼容层）下改用关闭/重建主窗口并附带两帧延迟聚焦重试以适配 ukui-kwin；修复自启静默无窗首帧误退出及单实例锁异常静默退出的问题，并在托盘多次不可用或启动失败时显式兜底拉起窗口与记录诊断日志。
3. 新增全端设备「更多」菜单直达开机 Webhook（智能插座）配置入口（fb_5b2c9759）：在桌面/Web 端设备工作台与设备管理页「更多」菜单及移动端详情页顶层直接展示“开机 Webhook”配置按钮并实时同步已启用状态与安卓返回栈。

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`, `kuku-remote-core-win-x64-0.1.9.007.exe.gz`
- **macOS Apple Silicon (`arm64`)**: `KuKu-Remote-0.1.9.007-arm64.dmg`, `KuKu-Remote-macos-arm64-0.1.9.007.app.tar.gz`, `kuku-darwin-arm64`, `kuku-remote-agent-darwin-arm64`
- **macOS Intel (`x86_64`)**: `KuKu-Remote-0.1.9.007-x64.dmg`, `KuKu-Remote-macos-x64-0.1.9.007.app.tar.gz`, `kuku-darwin-x64`, `kuku-remote-agent-darwin-x64`
- **Linux (`x86_64` & `aarch64`)**: `.deb`, `.AppImage`, `kuku-remote-core-linux-x64-0.1.9.007.gz`, static `kuku-remote-agent-*`, `kuku-linux-*`
- **Split UI OTA (`UIBundle`)**: `ui-bundle-0.1.9.007.tar.gz`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
