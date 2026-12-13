# KuKu Remote `v0.1.8.0086` (2026-12-13)

**Fix Windows Fullscreen Cursor Freeze, Tailscale IPv6 LAN Misclassification & Relay RTT Telemetry**  
*修复 Windows 全屏光标冻结、Tailscale IPv6 误占局域网优先级及中继 RTT 延时统计偏差*

### 🐛 Bug Fixes
- **`remote`**: Prevent Windows 10 borderless fullscreen hardware-cursor plane freezes in WebView2 by disabling DirectComposition MPO swapchain promotion by default (keeping hardware WebCodecs decode) and refreshing cursor visibility and window focus across fullscreen transitions; exclude Tailscale ULA IPv6 (fd7a:115c::/32) from Tier-1 physical LAN priority so native global IPv6 and WAN P2P candidates race immediately without cold-start stalls; add a 1100ms timer trigger for host autonomous UDP-to-TCP demotion on static screens while preserving client UDP stall counters across same-target retries; isolate genuine Hello->Welcome roundtrip RTT from relay pairing wait and update live RTT via echoed WebSocket Pong timestamps on direct TCP sessions.

### 📋 中文更新说明
- **[修复 · `remote`]** 修复 Windows 10 无边框全屏下 WebView2 DirectComposition 多平面叠加触发系统硬件光标冻结的问题（默认关闭 DirectComposition MPO 合成并保留硬件视频解码，同步增加全屏切换后光标可见性与窗口焦点刷新兜底）；修复智能选路将 Tailscale ULA IPv6（fd7a:115c::/32）误判为物理局域网第一梯队从而压制原生公网 IPv6 与 WAN P2P 直连并触发 3.5 秒黑洞退回中继的问题（改为归入 wan_direct 平级竞速）；补齐静态桌面下被控端 1100ms UDP 自动退守 TCP 的定时器触发，避免客户端同目标重订阅重置黑洞计数；将握手与中继等待耗时从网络 RTT 统计中剥离，并在直连纯 TCP 会话下通过 WebSocket Pong 时间戳持续刷新实时延时。

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`, `kuku-remote-core-win-x64-0.1.8.0086.exe.gz`
- **macOS Apple Silicon (`arm64`)**: `KuKu-Remote-0.1.8.0086-arm64.dmg`, `KuKu-Remote-macos-arm64-0.1.8.0086.app.tar.gz`, `kuku-darwin-arm64`, `kuku-remote-agent-darwin-arm64`
- **macOS Intel (`x86_64`)**: `KuKu-Remote-0.1.8.0086-x64.dmg`, `KuKu-Remote-macos-x64-0.1.8.0086.app.tar.gz`, `kuku-darwin-x64`, `kuku-remote-agent-darwin-x64`
- **Linux (`x86_64` & `aarch64`)**: `.deb`, `.AppImage`, `kuku-remote-core-linux-x64-0.1.8.0086.gz`, static `kuku-remote-agent-*`, `kuku-linux-*`
- **Android (`arm64-v8a`, fixed release keystore SHA-256)**: `full`, `controller`, `agent` APKs
- **iOS / iPadOS 14+ (`arm64`)**: `KuKu-Remote-ios-arm64-unsigned.ipa`
- **Split UI OTA (`UIBundle`)**: `ui-bundle-0.1.8.0086.tar.gz`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
