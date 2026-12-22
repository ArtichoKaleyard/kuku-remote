# KuKu Remote `v0.1.9.032` (2026-12-22)

**Improve P2P resume & instant multi-tab switching, fix Linux helper startup lockout & quiet 5G WAN downscale, KuKu Remote Lite in-window multi-tab concurrent remote sessions with background hibernation & Deeply optimize dynamic balance quality and frame-rate adaptation (locked resolution)**  
*优化切后台 P2P 恢复与多标签秒切，修复 Linux Helper 启动锁死及 5G 轻载降档、KuKu Remote Lite 支持窗口内多标签同时远控与后台自动休眠与动态平衡画质与帧率自适应算法深度优化（锁定分辨率防闪烁）*

### 🐛 Bug Fixes
- **`linux`**: Fixed a deterministic Linux startup race in helper_ipc.rs where last_fail_ms==0 collided with monotonic_ms()==0 and blocked all Root DRM/uinput Helper IPC calls for the first 800ms (leaving local hosting OFF after relaunch, fb_5afcb60c); suppressed spurious Wayland Portal auto-prompts when kuku-remote.service is installed and added idle 2s wake retries for transient startup recovery.
- **`qos`**: Fixed quiet app-limited 5G WanP2pDirect screens (~40 KB/s) falsely triggering fast_snap and dropping 2560×1440 to 1920×1080 (fb_71172d26 followup); fast_snap is now restricted to narrowband relays and non-app-limited saturated links.
- **`qos`**: Deeply optimized dynamic balance quality and frame-rate adaptation: default Auto mode (when Data Saver is off) locks the session's native resolution and adapts smoothly via bitrate and frame rate with static refinement, eliminating mid-session 1440p/1080p blur and decoder-reconfigure flashes (Data Saver and fixed Balanced/Smooth presets remain unchanged).

### ✨ Improvements & Architecture
- **`net`**: Improved mobile resume reconnect to stay on direct P2P (fb_61e38b0b): added a 10-min same-NIC RECENT_DIRECT_P2P_PEERS endpoint cache (prepended at t=0ms and evicted on relay fallback), fixed cellular connects with saved LAN bookmarks clamping P2P head-start down to 320ms, added adaptive P2P grace when recent P2P/PunchHoleReady is active (preserving <600ms fast relay for unreachable hosts), raised host STUN forced-cache TTL from 2s to 15s, and accelerated first silent P2P upgrade after relay fallback from 25s to 4s.
- **`ui`**: Improved same-window multi-tab remote switching (fb_41c7e9b1): kept zero-traffic background hibernation while adding a bounded 6-entry LRU per-tab frame snapshot cache (WebGL2, Direct-2D, and KuKu-GFX hybrid safe) for instant tab display without the loading card, plus synchronous SubscribeStream resume when WebCodecs capability is already cached.
- **`lite`**: Added in-window multi-tab concurrent remote sessions to KuKu Remote Lite with a top session tab bar, per-tab close, quick new-tab Hub entry, multi-session Device Hub management, and ARM/low-end CPU software-decode performance tips; background tabs hibernate decoding and clipboard polling while retaining their last frame for instant 0ms switch-back, with epoch-serialized RPC/decoder guards and clipboard isolation.

### 📋 中文更新说明
- **[优化 · `net`]** 优化手机切后台重连优先走公网 P2P（fb_61e38b0b）：新增 10 分钟同网卡有效 RECENT_DIRECT_P2P_PEERS 直连端点缓存（t=0ms 前置复用、回落中继自动剔除）；修复蜂窝无局域网网卡时书签内网地址误压低打洞等待窗口的问题；对近期 P2P 主机及已收到 PunchHoleReady 的会话自适应放宽宽限期（保留不可达主机 <600ms 快进中继策略）；主机 STUN 缓存 TTL 由 2s 提升至 15s；近期 P2P 回落中继后首次静默升级探测提前至 4s。
- **[优化 · `ui`]** 优化同窗口多远程标签切换体验（fb_41c7e9b1）：保留后台标签零流量休眠机制，新增 6 槽 LRU 每标签末帧同步快照缓存（兼容 WebGL2 preserveDrawingBuffer:false / Direct-2D / KuKu-GFX 混合编码），切换标签即时显示缓存画面并跳过加载过渡页；已缓存 WebCodecs 解码能力时同步发起 SubscribeStream 加速恢复实时画面。
- **[修复 · `linux`]** 修复麒麟 ARM Lite/Linux 启动前 800ms 因 helper_ipc.rs 中 last_fail_ms==0 哨兵冲突误拒全部 Root DRM/uinput Helper IPC 连接，导致退出重开后本机被控变为 OFF 的必现 bug（fb_5afcb60c）；已安装 kuku-remote.service 时不再误弹 Wayland Portal 授权弹窗，并补充空闲状态 2s 自动唤醒恢复重试。
- **[修复 · `qos`]** 修复 5G 公网 WanP2pDirect 静止/轻载画面（约 40 KB/s）误触发 fast_snap 将目标码率骤降至低吞吐量并导致 2560×1440 跳降至 1920×1080 的问题（fb_71172d26 追评），仅在窄带中继或非 app-limited 真拥塞时启用快降。
- **[优化 · `lite`]** KuKu Remote Lite 新增窗口内多标签页同时远控多台桌面能力（支持顶部标签栏一键切换、单标签关闭、+添加桌面、设备页多会话统一管理与 ARM/低配软解性能提示）；后台标签自动暂停视频流解码与剪贴板抢占，保留最后一帧 0ms 瞬时切换恢复，并消除快速切换下的竞态与剪贴板串传。
- **[修复 · `qos`]** 动态平衡画质与帧率自适应算法深度优化：默认动态平衡（非省流模式）锁定当前原生分辨率，网络波动时仅平滑调节码率与帧率并配合静止精修，彻底消除会话中 1440p ↔ 1080p 反复切换模糊与解码器重建闪烁问题（省流模式及均衡/流畅固定档位保持不变）。

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`, `kuku-remote-core-win-x64-0.1.9.032.exe.gz`
- **macOS Apple Silicon (`arm64`)**: `KuKu-Remote-0.1.9.032-arm64.dmg`, `KuKu-Remote-macos-arm64-0.1.9.032.app.tar.gz`, `kuku-darwin-arm64`, `kuku-remote-agent-darwin-arm64`
- **macOS Intel (`x86_64`)**: `KuKu-Remote-0.1.9.032-x64.dmg`, `KuKu-Remote-macos-x64-0.1.9.032.app.tar.gz`, `kuku-darwin-x64`, `kuku-remote-agent-darwin-x64`
- **Linux (`x86_64` & `aarch64`)**: `.deb`, `.AppImage`, `kuku-remote-core-linux-x64-0.1.9.032.gz`, static `kuku-remote-agent-*`, `kuku-linux-*`
- **Android (`arm64-v8a`, fixed release keystore SHA-256)**: `full`, `controller`, `agent` APKs
- **iOS / iPadOS 14+ (`arm64`)**: `KuKu-Remote-ios-arm64-unsigned.ipa`
- **Split UI OTA (`UIBundle`)**: `ui-bundle-0.1.9.032.tar.gz`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
