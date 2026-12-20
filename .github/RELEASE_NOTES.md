# KuKu Remote `v0.1.9.025` (2026-12-21)

**KuKu-GFX High-DPI Fast Refresh, Multi-Anchor Drag/Scroll, and Cross-Platform GPU Acceleration & High-Clarity Relay Dynamic Balance, Host-Viewport Adaptive Scaling & Control Center Codec Selector**  
*KuKu-GFX 高分屏极速刷新、多锚点拖窗滚屏与全平台 GPU 加速、中继高清动态平衡、主被控分辨率自适应与控制中心编码切换*

### ✨ Improvements & Architecture
- **`gfx`**: Accelerate KuKu-GFX lossless refresh, window dragging, and sub-window scrolling on high-DPI displays: unify intra-batch dedup and cross-frame history-cache wire accounting with an auto-shrinking transient staging arena and bilateral token reconciliation, paired with resolution-adaptive foveated priority, link-adaptive convergence, and static-text sharpness retention during partial-screen video/animations; upgrade 2D move detection with four-anchor perimeter/interior sampling, shake-reversal probing, static toolbar/taskbar scroll trimming, and two-frame fallback hysteresis; enable macOS instant typing micro-sharpening, Windows DXGI DWM move hints and partial staging mirror readbacks, plus WebGL2 and Direct-2D GPU solid-tile fills and zero-copy stride uploads with graceful CPU fallback.
- **`qos`**: Removed legacy relay bandwidth-saving resolution caps so Dynamic Balance matches host native resolution and controller window physical viewport 1:1 while balancing clarity, frame rate, and bitrate (2K host + 2K window opens directly at native 2K over relay); upgraded dynamic codec balancing across AV1 / H.265 / VP9 / H.264 based on resolution, refresh rate, link headroom, and decode load, and added direct video codec selectors in both the Stage Control Center and Admin Network Profile.

### 📋 中文更新说明
- **[优化 · `gfx`]** 全面优化高分屏混合无损刷新速度、窗口拖拽与子窗口滚屏体验：引入批内去重与历史缓存统一线字节账本、自动收缩瞬态暂存区及双向令牌核销，配合分辨率自适应焦点优先、链路自适应收敛与中面积动态场景静态文字锐度保持；升级四锚点周边+中心窗口平移检测、往返抖动快速匹配、子窗口滚屏静态工具栏/任务栏精确裁剪与双帧回退滞回；支持 macOS 被控端打字即时微锐化、Windows DXGI DWM 位移提示与局部显存镜像回读，以及 WebGL2 与 Windows/移动端 Direct-2D 纯色块 GPU 直填和硬件跨步上传（无 GPU 环境自动无缝回退）。
- **[优化 · `qos`]** 解除中继模式历史省流分辨率限制，支持根据被控端原始分辨率与主控窗口物理视口分辨率 1:1 智能平衡画质、帧率与码率（2K 主控连接 2K 被控中继直出原生 2K 清晰画面）；升级动态编码平衡引擎，自动结合分辨率、帧率、链路带宽与解码负载优选 AV1 / H.265 / VP9 / H.264，并在远控控制中心与管理后台网络策略中新增编码方式快捷切换。

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`
- **macOS Apple Silicon (`arm64`)**: `KuKu-Remote-0.1.9.025-arm64.dmg`, `kuku-darwin-arm64`, `kuku-remote-agent-darwin-arm64`
- **macOS Intel (`x86_64`)**: `KuKu-Remote-0.1.9.025-x64.dmg`, `kuku-darwin-x64`, `kuku-remote-agent-darwin-x64`
- **Linux (`x86_64` & `aarch64`)**: `.deb`, `.AppImage`, static `kuku-remote-agent-*`, `kuku-linux-*`
- **Android (`arm64-v8a`, fixed release keystore SHA-256)**: `full`, `controller`, `agent` APKs
- **iOS / iPadOS 14+ (`arm64`)**: `KuKu-Remote-ios-arm64-unsigned.ipa`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
