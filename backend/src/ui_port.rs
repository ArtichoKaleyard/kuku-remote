use std::path::Path;

/// UI-shell abstraction implemented by both `kuku-remote-app` (Tauri) and `kuku-remote-lite` (`cpui`).
pub trait UiPort: Send + Sync + 'static {
    /// Emit a structured JSON event to the active UI frontend (or wake UI pollers).
    fn emit_json(&self, event: &str, payload: serde_json::Value);

    /// Request clean application termination with the given exit code.
    fn request_exit(&self, code: i32);

    /// Mark the UI shell as intentionally quitting before closing windows / stopping services.
    fn mark_quitting(&self) {}

    /// Trigger tray menu / host-guard badge refresh.
    fn refresh_tray_and_guard(&self) {}

    /// Focus or reveal the main application window, optionally navigating to a section.
    fn show_main_window(&self, _section: Option<&str>) {}

    /// Check whether a named UI window currently exists.
    fn has_window(&self, label: &str) -> bool {
        label == "main"
    }

    /// Check whether a named UI window is currently visible.
    fn is_window_visible(&self, label: &str) -> bool {
        self.has_window(label)
    }

    /// Close or destroy all GUI windows before an in-place Windows update/restart.
    fn close_or_destroy_all_windows(&self) {}

    /// Optional hook invoked once `RemoteAppState` initializes `data_dir` (used by `src-tauri` MCP sync).
    fn on_data_dir_ready(&self, _data_dir: &Path) {}

    /// Spawn background polling task for Control-Center SSO approval.
    fn spawn_app_sso_poller(
        &self,
        _ticket_id: String,
        _shutdown_rx: tokio::sync::watch::Receiver<bool>,
        _expires_at_ms: u64,
    ) {
    }

    /// Disconnect or fully stop active controlled-host sessions via `RemoteAppState`.
    fn stop_agent_sessions(&self, _stop_all: bool, _reason: &str) {}

    /// Remotely force sign-out of `RemoteAppState` when requested by an authorized mobile controller.
    fn force_sign_out_state(&self, _reason: &str) -> bool {
        false
    }

    /// Broadcast an OTA reconnect handoff notice to connected controllers (returns true if notified).
    fn broadcast_ota_handoff(&self, _new_version: &str, _estimated_ms: u32) -> bool {
        false
    }

    /// Stop active LAN/cloud host handles right before in-place executable replacement / installer launch.
    fn stop_host_network_handles(&self) {}

    /// Returns `true` when running inside `kuku-remote-lite` (`cpui` shell).
    fn is_lite_shell(&self) -> bool {
        false
    }

    #[cfg(target_os = "android")]
    fn android_agent_call(
        &self,
        _method: &str,
        _payload: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        Err("Android agent plugin bridge is not registered in this shell".to_owned())
    }

    #[cfg(target_os = "android")]
    fn android_install_apk(&self, _apk_path: &str) -> Result<(), String> {
        Err("Android APK installer bridge is not registered in this shell".to_owned())
    }

    #[cfg(target_os = "android")]
    fn android_open_external_url(&self, _url: &str) -> Result<(), String> {
        Err("无法调用安卓系统浏览器组件".to_owned())
    }
}

/// Default no-op `UiPort` for headless workers, CLI tools, unit tests, and initial bootstrap.
#[derive(Debug, Default)]
pub struct NoopUiPort;

impl UiPort for NoopUiPort {
    fn emit_json(&self, _event: &str, _payload: serde_json::Value) {}

    fn request_exit(&self, _code: i32) {}
}
