# KuKu Remote `v0.1.9.003` (2026-12-15)

**Custom Power Webhook, USB Portable/PIV Sync, Tiered Direct Encryption & Stability Fixes**  
*新增自定义开机 Webhook、便携版/PIV 硬件密钥同步、直连分级加密，并修复键盘闪退、3K 花屏与多网卡卡顿*

### 🐛 Bug Fixes
- **`terminal`**: Fixed remote terminal text selection, copy, and paste (Issue #18, thanks @jtao1395): enable cross-platform -webkit-user-select: text on the terminal grid, defer macOS WKWebView primary mouse click reporting to preserve drag selection, keep split-pane focus from clearing selection, add window-level Copy/Paste shortcut fallbacks when drag-selection blurs the hidden textarea, and add a selection-preserving Copy button next to Paste.
- **`mobile`**: Fix React #310 crash when opening mobile virtual keyboard; fix virtual mouse edge jump and non-linear drag feel; fix Android clipboard file paste 0% hang with live chunk progress and direct Download/KuKuRemote save.
- **`ui`**: Fix Add-Device modal closing on LAN tab switch and mobile narrow-screen overflow; add missing Wake-on-LAN actions to mobile device rows and detail sheet.
- **`windows`**: Fix Windows 3120x2080 periodic GOP lower-half mosaic and decode oscillation via resolution-aware MFT VBV/multi-slice coalescing and WebCodecs software fallback; fix high-RTT/multi-NIC LAN UDP IDR deadlock, adaptive RTO, TCP head-start, and DirectP2p UDP-to-TCP demotion.
- **`lite`**: Fix Kylin ARM64 / Wayland KuKu Remote Lite theme & language persistence, tray reveal, Sogou IME input (XWayland-first + pure-Wayland reopen fallback while preserving host Wayland capture), and UI/remote mouse wheel scroll speed.
- **`auth-session`**: Fix security and split-brain defects where kicking a Web or peer controller failed to sever active remote control sessions and left Web appearing logged in with 0 devices across refreshes: track AuthenticateSession sockets on cloud signaling for RemoteAccountSignOut and broadcasts, immediately tear down active built-in/pending/HTTP relays and cut off standalone edge relays on the next usage slice, broadcast PeerDeviceRevoked to hosts to evict only the kicked controller's KRP session while revoking local trusted-controller keys and stale offline leases, bind and revoke refresh_tokens per device_id, clear Web auth and disconnect all worker sessions on HTTP 401/403 or signal unauthorized/signout, and add auth_expired polling to Lite.

### ✨ Improvements & Architecture
- **`remote`**: Merged community PR #17 (Thanks @Sunakier): distinguish same-subnet LAN P2P, routed LAN P2P, and WAN P2P in controller HUD & connection details using real socket endpoints and interface masks, prevent HTTP proxy false LAN positives, refresh live on route changes, and support Desktop, Mobile, Lite, and HarmonyOS.
- **`remote`**: Enable zero-copy prefix Light Encryption by default on LAN & Direct P2P bulk media/256KiB file chunks (WS 0x7D 256B + IoSlice / KRP-UDP KW 64B) with optional LAN-only Unencrypted mode (Scheme B floors WAN P2P at Light unless explicitly enabled), add host minimum direct encryption floor toggle and live Stage HUD cipher badges, preserve 0x7F/KU Full ChaCha20-Poly1305 AEAD permanently on handshake/auth/input/PTY/port-mapping, and enforce 3-layer relay isolation including an O(1) edge wire firewall (4403 e2ee_full_required_on_relay) across all official/contributed/self-hosted relays for zero-leak weak-network failover
- **`portable-piv`**: Implement USB Portable Edition (sibling ./kuku-data/ zero-host-trace storage, read-only USB RAM fallback, host/autostart disabled by default for Lite and Tauri --portable), NIST SP 800-73-4 Hardware PIV authentication & on-card bootstrap (9A/9D/9C/0x5FC109 with corporate 82/83 fallback and <300ms removal lock/zeroize), and Two-Plane Account Sync (Plane A LWW preferences + Plane B multi-keyslot ChaCha20-Poly1305 zero-knowledge E2EE vault defaulting to piv_or_passphrase with forward-secrecy SyncDEK rotation and Admin Center management).
- **`remote`**: Add per-device client-side Custom Power-On Webhook across desktop and mobile for smart plugs or IoT gateways + BIOS AC power-on when no LAN helper peer is online: supports HTTP/HTTPS URLs, POST/GET/PUT, custom headers, optional body, parallel WoL+Webhook or Webhook-only dispatch, and inline Test Trigger, stored strictly locally and dispatched natively via Tauri without touching KuKu Cloud

### 📋 中文更新说明
- **[优化 · `remote`]** 合并社区 PR #17（感谢 @Sunakier）：在主控端状态栏与连接详情中按真实 Socket 与网卡子网掩码区分同子网局域网 P2P、跨子网局域网 P2P 与公网 P2P，规避 HTTP 代理误判，支持路径切换实时刷新，并同步适配桌面端、移动端、Lite 与鸿蒙端。
- **[修复 · `terminal`]** 修复远程终端无法选中复制及粘贴失效问题（Issue #18，感谢 @jtao1395 补丁）：为终端网格启用跨平台 -webkit-user-select: text，macOS WKWebView 下延迟左键鼠标上报以保留拖拽选区，分屏切焦不再清空选区，新增窗口级快捷键兜底（拖拽选区导致隐藏输入框失焦后 Cmd+C/Cmd+V、Ctrl+Shift+C/V、Shift+Insert 仍可用），并在底部工具栏粘贴旁新增不丢失选区的「复制」按钮。
- **[修复 · `mobile`]** 修复移动端打开虚拟键盘触发 React #310 闪退；修正手机虚拟鼠标靠边突变与非线性拖拽手感；修复安卓粘贴远端文件卡在 0%，支持实时分块进度并直存系统「Download/KuKuRemote」目录。
- **[修复 · `ui`]** 修复首页「添加设备 → 局域网」切换标签时误关闭弹窗与手机窄屏溢出；为移动端设备列表与详情页补齐「远程开机（WoL）」快捷入口。
- **[修复 · `windows`]** 修复 Windows 3120×2080 等高分屏周期关键帧下半屏马赛克及解码震荡（新增分辨率感知码率缓冲、多 Slice 拼接与 WebCodecs 软解兜底）；修复多网卡/高 RTT UDP 局域网丢关键帧停流死锁与误重传，并补全直连持续劣化自动降级 TCP。
- **[修复 · `lite`]** 修复麒麟 V10 ARM64 / Linux Wayland 下 KuKu Remote Lite 深浅主题与语言未持久化、托盘「显示主界面」无响应、搜狗麒麟 Next 中文输入法无法唤起（优先 XWayland + 纯 Wayland 重开窗口兜底并保留宿主录屏环境）及界面/远控滚轮过慢问题。
- **[修复 · `auth-session`]** 修复同时登录多端时，踢出/远程退出网页端或其他控制端设备后正在进行的远控会话未立即切断、且网页端刷新后仍显示已登录但设备列表为空的安全与状态割裂问题：云端信令将网页端 AuthenticateSession 纳入可踢出与广播追踪，踢出设备时同步切断内置中继/待配对/HTTP 隧道、向边缘中继下发切片熔断并向同账号及被控主机推送 PeerDeviceRevoked 立即中断对应 KRP 会话并吊销本地信任与旧离线租约；绑定并按设备吊销 refresh_token 防止跨设备刷新；网页端修复 401/403 与信令 unauthorized 吞错导致残留登录态并主动断开 Worker 会话；Lite 版补齐远程踢出轮询。
- **[优化 · `remote`]** 局域网与 P2P 直连音视频及 256KiB 文件分片默认启用零拷贝前缀弱加密（WS 0x7D 256B + IoSlice / KRP-UDP KW 64B）并可选局域网不加密（方案 B 默认跨公网 P2P 保底弱加密，可显式放开），新增被控端「禁止无加密连入本机」安全底线开关与舞台顶栏实时加密等级徽标；握手鉴权、控制信令、键鼠输入、远程终端与端口映射永久锁定 0x7F/KU 全加密 AEAD，且官方/贡献/自建全系中继边缘挂载 O(1) 全加密帧防火墙（拦截弱加密或明文帧返回 4403），确保弱网直连与中继切换零泄漏无缝衔接
- **[优化 · `portable-piv`]** 实现 KuKu 远程绿色便携模式（同目录 ./kuku-data/ 零宿主落盘、只读 U 盘内存态回退、默认关闭被控与开机自启，覆盖 Lite 与 Tauri --portable）、NIST SP 800-73-4 硬件安全密钥 PIV 鉴权与片上引导存储（9A/9D/9C/0x5FC109 及企业卡 82/83 自动回退、拔卡 <300ms 锁屏零化内存），以及双平面账号配置同步（Plane A 明文 LWW 偏好 + Plane B 多 Keyslot ChaCha20-Poly1305 零知识加密保险库，默认 piv_or_passphrase，支持硬件密钥吊销后 SyncDEK 前向安全轮换与控制台管理）。
- **[优化 · `remote`]** 面向纯外网且无在线局域网辅助设备的场景（如智能插座 + BIOS 通电自启），桌面端与移动端为每台桌面设备新增「自定义开机 Webhook」：支持 HTTP/HTTPS URL、Method（POST/GET/PUT）、自定义 Headers、JSON/文本 Body、WoL+Webhook/仅 Webhook 策略与一键「测试触发」，配置与凭据仅保存在本地客户端不上传云端，并通过 Tauri 原生 HTTP 命令直接派发

### 🙏 Community Contributors & Acknowledgements / 社区贡献致谢

- **[@Sunakier](https://github.com/Sunakier)** ([#17](https://github.com/kukuvm/kuku-remote/pull/17)): PR #17: Contributed same-subnet LAN / routed LAN / WAN P2P connection indicator across clients · PR #17：贡献同子网局域网 / 跨子网局域网 / 公网 P2P 连接标识与多端适配
- **[@jtao1395](https://github.com/jtao1395)** ([ref](https://github.com/kukuvm/kuku-remote/issues/18)): Issue #18: Contributed macOS remote terminal drag-selection patch and cross-platform copy/paste fix · Issue #18：贡献 macOS 远程终端拖拽选区补丁并推动跨平台复制粘贴修复

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`, `kuku-remote-core-win-x64-0.1.9.003.exe.gz`
- **macOS Apple Silicon (`arm64`)**: `KuKu-Remote-0.1.9.003-arm64.dmg`, `KuKu-Remote-macos-arm64-0.1.9.003.app.tar.gz`, `kuku-darwin-arm64`, `kuku-remote-agent-darwin-arm64`
- **macOS Intel (`x86_64`)**: `KuKu-Remote-0.1.9.003-x64.dmg`, `KuKu-Remote-macos-x64-0.1.9.003.app.tar.gz`, `kuku-darwin-x64`, `kuku-remote-agent-darwin-x64`
- **Linux (`x86_64` & `aarch64`)**: `.deb`, `.AppImage`, `kuku-remote-core-linux-x64-0.1.9.003.gz`, static `kuku-remote-agent-*`, `kuku-linux-*`
- **Android (`arm64-v8a`, fixed release keystore SHA-256)**: `full`, `controller`, `agent` APKs
- **iOS / iPadOS 14+ (`arm64`)**: `KuKu-Remote-ios-arm64-unsigned.ipa`
- **Split UI OTA (`UIBundle`)**: `ui-bundle-0.1.9.003.tar.gz`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
