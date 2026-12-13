# KuKu Remote `v0.1.8.0086` (2026-12-13)

**Fix Windows Rust 1.100 Clippy Zero-Warning Gate**  
*修复 Windows 端 Rust 1.100 Clippy 零警告门禁*

### 🐛 Bug Fixes
- **`windows`**: Replace constant-width chunks_exact(2) with slice::as_chunks::<2>() in the Windows registry UTF-16 proxy reader to satisfy Rust 1.100 clippy -D warnings, and publish the Windows-only build.

### 📋 中文更新说明
- **[修复 · `windows`]** 修复 Windows 系统代理注册表 UTF-16 读取路径在 Rust 1.100 下触发 chunks_exact_to_as_chunks 告警的问题（改用 slice::as_chunks::<2>() 零分配切片解析），并同步补齐 Windows 端 CI 零警告门禁与构建。

### 📦 Official Build Artifacts & Verification

- **Windows x64**: `KuKu-Remote-windows-x64-setup.exe`, `KuKu-Remote-windows-x64.msi`, `kuku-windows-x64.exe`, `kuku-remote-core-win-x64-0.1.8.0086.exe.gz`
- **Verification**: Every binary and Split OTA archive is accompanied by `.sha256`, `SHA256SUMS.txt`, and GitHub Build Provenance Attestation.
