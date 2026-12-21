//! Cross-platform Boss Key (老板键) engine for Desktop `KuKu Remote` (`Windows`, `macOS`, `Linux`).
//!
//! Capabilities:
//! 1. Registers an OS-level global shortcut (`RegisterHotKey` on Windows, Carbon
//!    `RegisterEventHotKey` on macOS without requiring Accessibility permission, dynamic
//!    `dlopen("libX11.so.6")` `XGrabKey` on Linux X11).
//! 2. Also intercepts the Boss Key directly inside `system_key_hook.rs` (`WH_KEYBOARD_LL` /
//!    `CGEventTap`) while a fullscreen remote stage is capturing system shortcuts, so the Boss
//!    Key always works locally and never leaks to the remote machine.
//! 3. Entering Boss Mode unconditionally releases pointer lock, snapshots and hides all visible
//!    KuKu windows (`main`, `remote-vm-*`, `remote-standalone-*`, `host-guard-banner`), temporarily
//!    mutes remote WebAudio across all stages without overwriting persisted user audio settings,
//!    and optionally hides the system tray icon (stealth mode, recoverable via Boss Key, tray if
//!    visible, macOS Dock reopen, or re-launching the app via `wake.signal`).

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BossKeyStatusView {
    pub enabled: bool,
    pub shortcut: String,
    pub registered: bool,
    pub hidden: bool,
    pub mute_audio: bool,
    pub hide_tray: bool,
    pub error_code: Option<String>,
    pub backend: String,
}

#[cfg(mobile)]
mod platform_imp {
    use super::BossKeyStatusView;
    use tauri::AppHandle;

    pub fn init(_app: &AppHandle, prefs: &crate::UiPreferencesView) {
        let _ = prefs;
    }

    pub fn reconfigure(_app: &AppHandle, prefs: &crate::UiPreferencesView) -> BossKeyStatusView {
        status(prefs)
    }

    pub fn status(prefs: &crate::UiPreferencesView) -> BossKeyStatusView {
        BossKeyStatusView {
            enabled: false,
            shortcut: prefs.boss_key_shortcut.clone(),
            registered: false,
            hidden: false,
            mute_audio: prefs.boss_key_mute_audio,
            hide_tray: prefs.boss_key_hide_tray,
            error_code: Some("mobile_unsupported".to_owned()),
            backend: "none".to_owned(),
        }
    }

    pub fn set_recording(_recording: bool) {}
    pub fn init_host_disconnect_hotkey(_app: AppHandle) {}
    pub fn set_host_disconnect_hotkey_armed(_armed: bool) {}
    pub fn toggle_boss_mode(_app: &AppHandle) -> bool {
        false
    }
    pub fn exit_boss_mode(_app: &AppHandle) {}
    pub fn is_boss_hidden() -> bool {
        false
    }
}

#[cfg(not(mobile))]
mod platform_imp {
    use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU16, AtomicU32, Ordering};
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Emitter, Manager};

    use super::BossKeyStatusView;

    const MOD_CTRL_BIT: u8 = 1 << 0;
    const MOD_ALT_BIT: u8 = 1 << 1;
    const MOD_SHIFT_BIT: u8 = 1 << 2;
    const MOD_META_BIT: u8 = 1 << 3;

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub(crate) struct ParsedBossShortcut {
        pub normalized: String,
        pub mods_mask: u8,
        pub win_vk: u32,
        pub win_mods: u32,
        pub mac_keycode: u16,
        pub mac_carbon_mods: u32,
        pub x11_keysym: u32,
        pub x11_mods: u32,
    }

    #[derive(Default)]
    struct BossWindowSnapshot {
        visible_windows: Vec<(String, bool)>,
        focused_label: Option<String>,
        hid_tray: bool,
    }

    #[derive(Default)]
    struct BossRuntimeMeta {
        registered: bool,
        error_code: Option<String>,
        mute_audio: bool,
        hide_tray: bool,
        shortcut: String,
    }

    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static BOSS_ENABLED: AtomicBool = AtomicBool::new(false);
    static BOSS_RECORDING: AtomicBool = AtomicBool::new(false);
    static BOSS_HIDDEN: AtomicBool = AtomicBool::new(false);
    static HOST_DISCONNECT_ARMED: AtomicBool = AtomicBool::new(false);
    static BOSS_MODS_MASK: AtomicU8 = AtomicU8::new(0);
    static BOSS_WIN_VK: AtomicU32 = AtomicU32::new(0);
    #[cfg(target_os = "windows")]
    static BOSS_SWALLOWED_WIN_VK: AtomicU32 = AtomicU32::new(0);
    static BOSS_MAC_KEYCODE: AtomicU16 = AtomicU16::new(0);
    #[cfg(target_os = "macos")]
    static BOSS_SWALLOWED_MAC_KC: AtomicU16 = AtomicU16::new(u16::MAX);
    static SNAPSHOT: OnceLock<Mutex<BossWindowSnapshot>> = OnceLock::new();
    static RUNTIME_META: OnceLock<Mutex<BossRuntimeMeta>> = OnceLock::new();

    fn snapshot_lock() -> &'static Mutex<BossWindowSnapshot> {
        SNAPSHOT.get_or_init(|| Mutex::new(BossWindowSnapshot::default()))
    }

    fn meta_lock() -> &'static Mutex<BossRuntimeMeta> {
        RUNTIME_META.get_or_init(|| Mutex::new(BossRuntimeMeta::default()))
    }

    #[derive(Clone, Copy)]
    struct KeyMapping {
        canonical: &'static str,
        win_vk: u32,
        mac_kc: u16,
        x11_sym: u32,
    }

    fn lookup_key_mapping(token: &str) -> Option<KeyMapping> {
        let up = token.trim().to_ascii_uppercase();
        let stripped = up
            .strip_prefix("KEY")
            .or_else(|| up.strip_prefix("DIGIT"))
            .unwrap_or(up.as_str());
        if stripped.len() == 1 {
            let ch = stripped.as_bytes()[0];
            if ch.is_ascii_uppercase() {
                let (canonical, mac_kc) = match ch {
                    b'A' => ("A", 0x00),
                    b'B' => ("B", 0x0B),
                    b'C' => ("C", 0x08),
                    b'D' => ("D", 0x02),
                    b'E' => ("E", 0x0E),
                    b'F' => ("F", 0x03),
                    b'G' => ("G", 0x05),
                    b'H' => ("H", 0x04),
                    b'I' => ("I", 0x22),
                    b'J' => ("J", 0x26),
                    b'K' => ("K", 0x28),
                    b'L' => ("L", 0x25),
                    b'M' => ("M", 0x2E),
                    b'N' => ("N", 0x2D),
                    b'O' => ("O", 0x1F),
                    b'P' => ("P", 0x23),
                    b'Q' => ("Q", 0x0C),
                    b'R' => ("R", 0x0F),
                    b'S' => ("S", 0x01),
                    b'T' => ("T", 0x11),
                    b'U' => ("U", 0x20),
                    b'V' => ("V", 0x09),
                    b'W' => ("W", 0x0D),
                    b'X' => ("X", 0x07),
                    b'Y' => ("Y", 0x10),
                    b'Z' => ("Z", 0x06),
                    _ => unreachable!(),
                };
                return Some(KeyMapping {
                    canonical,
                    win_vk: u32::from(ch),
                    mac_kc,
                    x11_sym: u32::from(ch.to_ascii_lowercase()),
                });
            }
            if ch.is_ascii_digit() {
                let (canonical, mac_kc) = match ch {
                    b'0' => ("0", 0x1D),
                    b'1' => ("1", 0x12),
                    b'2' => ("2", 0x13),
                    b'3' => ("3", 0x14),
                    b'4' => ("4", 0x15),
                    b'5' => ("5", 0x17),
                    b'6' => ("6", 0x16),
                    b'7' => ("7", 0x1A),
                    b'8' => ("8", 0x1C),
                    b'9' => ("9", 0x19),
                    _ => unreachable!(),
                };
                return Some(KeyMapping {
                    canonical,
                    win_vk: u32::from(ch),
                    mac_kc,
                    x11_sym: u32::from(ch),
                });
            }
        }
        match up.as_str() {
            "F1" => Some(KeyMapping { canonical: "F1", win_vk: 0x70, mac_kc: 0x7A, x11_sym: 0xFFBE }),
            "F2" => Some(KeyMapping { canonical: "F2", win_vk: 0x71, mac_kc: 0x78, x11_sym: 0xFFBF }),
            "F3" => Some(KeyMapping { canonical: "F3", win_vk: 0x72, mac_kc: 0x63, x11_sym: 0xFFC0 }),
            "F4" => Some(KeyMapping { canonical: "F4", win_vk: 0x73, mac_kc: 0x76, x11_sym: 0xFFC1 }),
            "F5" => Some(KeyMapping { canonical: "F5", win_vk: 0x74, mac_kc: 0x60, x11_sym: 0xFFC2 }),
            "F6" => Some(KeyMapping { canonical: "F6", win_vk: 0x75, mac_kc: 0x61, x11_sym: 0xFFC3 }),
            "F7" => Some(KeyMapping { canonical: "F7", win_vk: 0x76, mac_kc: 0x62, x11_sym: 0xFFC4 }),
            "F8" => Some(KeyMapping { canonical: "F8", win_vk: 0x77, mac_kc: 0x64, x11_sym: 0xFFC5 }),
            "F9" => Some(KeyMapping { canonical: "F9", win_vk: 0x78, mac_kc: 0x65, x11_sym: 0xFFC6 }),
            "F10" => Some(KeyMapping { canonical: "F10", win_vk: 0x79, mac_kc: 0x6D, x11_sym: 0xFFC7 }),
            "F11" => Some(KeyMapping { canonical: "F11", win_vk: 0x7A, mac_kc: 0x67, x11_sym: 0xFFC8 }),
            "F12" => Some(KeyMapping { canonical: "F12", win_vk: 0x7B, mac_kc: 0x6F, x11_sym: 0xFFC9 }),
            "SPACE" => Some(KeyMapping { canonical: "Space", win_vk: 0x20, mac_kc: 0x31, x11_sym: 0x0020 }),
            "TAB" => Some(KeyMapping { canonical: "Tab", win_vk: 0x09, mac_kc: 0x30, x11_sym: 0xFF09 }),
            "ESCAPE" | "ESC" => Some(KeyMapping { canonical: "Escape", win_vk: 0x1B, mac_kc: 0x35, x11_sym: 0xFF1B }),
            "BACKQUOTE" | "`" | "GRAVE" => Some(KeyMapping { canonical: "Backquote", win_vk: 0xC0, mac_kc: 0x32, x11_sym: 0x0060 }),
            "MINUS" | "-" => Some(KeyMapping { canonical: "Minus", win_vk: 0xBD, mac_kc: 0x1B, x11_sym: 0x002D }),
            "EQUAL" | "=" => Some(KeyMapping { canonical: "Equal", win_vk: 0xBB, mac_kc: 0x18, x11_sym: 0x003D }),
            "BRACKETLEFT" | "[" => Some(KeyMapping { canonical: "BracketLeft", win_vk: 0xDB, mac_kc: 0x21, x11_sym: 0x005B }),
            "BRACKETRIGHT" | "]" => Some(KeyMapping { canonical: "BracketRight", win_vk: 0xDD, mac_kc: 0x1E, x11_sym: 0x005D }),
            "BACKSLASH" | "\\" => Some(KeyMapping { canonical: "Backslash", win_vk: 0xDC, mac_kc: 0x2A, x11_sym: 0x005C }),
            "SEMICOLON" | ";" => Some(KeyMapping { canonical: "Semicolon", win_vk: 0xBA, mac_kc: 0x29, x11_sym: 0x003B }),
            "QUOTE" | "'" => Some(KeyMapping { canonical: "Quote", win_vk: 0xDE, mac_kc: 0x27, x11_sym: 0x0027 }),
            "COMMA" | "," => Some(KeyMapping { canonical: "Comma", win_vk: 0xBC, mac_kc: 0x2B, x11_sym: 0x002C }),
            "PERIOD" | "." => Some(KeyMapping { canonical: "Period", win_vk: 0xBE, mac_kc: 0x2F, x11_sym: 0x002E }),
            "SLASH" | "/" => Some(KeyMapping { canonical: "Slash", win_vk: 0xBF, mac_kc: 0x2C, x11_sym: 0x002F }),
            _ => None,
        }
    }

    pub(crate) fn parse_boss_shortcut(raw: &str) -> Result<ParsedBossShortcut, &'static str> {
        let mut mods_mask = 0u8;
        let mut key: Option<KeyMapping> = None;

        for part in raw.split('+').map(str::trim).filter(|s| !s.is_empty()) {
            match part.to_ascii_lowercase().as_str() {
                "ctrl" | "control" => mods_mask |= MOD_CTRL_BIT,
                "alt" | "option" | "opt" => mods_mask |= MOD_ALT_BIT,
                "shift" => mods_mask |= MOD_SHIFT_BIT,
                "cmd" | "command" | "meta" | "super" | "win" => mods_mask |= MOD_META_BIT,
                _ => {
                    if key.is_some() {
                        return Err("invalid_shortcut_multiple_keys");
                    }
                    key = Some(lookup_key_mapping(part).ok_or("unsupported_shortcut_key")?);
                }
            }
        }
        let key_map = key.ok_or("missing_shortcut_key")?;
        if mods_mask == 0 {
            return Err("shortcut_requires_modifier");
        }

        let mut parts = Vec::with_capacity(5);
        let mut win_mods = 0x4000u32; // MOD_NOREPEAT
        let mut mac_carbon_mods = 0u32;
        let mut x11_mods = 0u32;

        if (mods_mask & MOD_CTRL_BIT) != 0 {
            parts.push("Ctrl");
            win_mods |= 0x0002; // MOD_CONTROL
            mac_carbon_mods |= 1 << 12; // controlKey
            x11_mods |= 1 << 2; // ControlMask
        }
        if (mods_mask & MOD_ALT_BIT) != 0 {
            parts.push("Alt");
            win_mods |= 0x0001; // MOD_ALT
            mac_carbon_mods |= 1 << 11; // optionKey
            x11_mods |= 1 << 3; // Mod1Mask
        }
        if (mods_mask & MOD_SHIFT_BIT) != 0 {
            parts.push("Shift");
            win_mods |= 0x0004; // MOD_SHIFT
            mac_carbon_mods |= 1 << 9; // shiftKey
            x11_mods |= 1 << 0; // ShiftMask
        }
        if (mods_mask & MOD_META_BIT) != 0 {
            parts.push("Cmd");
            win_mods |= 0x0008; // MOD_WIN
            mac_carbon_mods |= 1 << 8; // cmdKey
            x11_mods |= 1 << 6; // Mod4Mask
        }
        parts.push(key_map.canonical);

        Ok(ParsedBossShortcut {
            normalized: parts.join("+"),
            mods_mask,
            win_vk: key_map.win_vk,
            win_mods,
            mac_keycode: key_map.mac_kc,
            mac_carbon_mods,
            x11_keysym: key_map.x11_sym,
            x11_mods,
        })
    }

    pub fn is_boss_hidden() -> bool {
        BOSS_HIDDEN.load(Ordering::Acquire)
    }

    pub fn set_recording(recording: bool) {
        BOSS_RECORDING.store(recording, Ordering::Release);
    }

    static BOSS_TOGGLE_EPOCH: OnceLock<std::time::Instant> = OnceLock::new();
    static LAST_BOSS_TOGGLE_MS: std::sync::atomic::AtomicU64 =
        std::sync::atomic::AtomicU64::new(0);
    static LAST_HOST_DISCONNECT_MS: std::sync::atomic::AtomicU64 =
        std::sync::atomic::AtomicU64::new(0);

    fn trigger_host_disconnect_global() {
        if !HOST_DISCONNECT_ARMED.load(Ordering::Acquire) {
            return;
        }
        let now_ms = BOSS_TOGGLE_EPOCH
            .get_or_init(std::time::Instant::now)
            .elapsed()
            .as_millis() as u64
            + 1;
        let prev_ms = LAST_HOST_DISCONNECT_MS.load(Ordering::Acquire);
        if prev_ms > 0 && now_ms.saturating_sub(prev_ms) < 250 {
            return;
        }
        LAST_HOST_DISCONNECT_MS.store(now_ms, Ordering::Release);
        let Some(app) = APP_HANDLE.get().cloned() else {
            return;
        };
        if let Some(st) = app.try_state::<crate::RemoteAppState>() {
            let _ = kuku_remote_backend::ops::disconnect_active_agent_sessions_inner(
                &st,
                "host_guard_hotkey",
            );
        }
        let _ = app.emit("agent-host-guard-updated", ());
        crate::desktop_tray::refresh_desktop_tray_and_guard(&app);
    }

    fn trigger_toggle_global() {
        if BOSS_RECORDING.load(Ordering::Acquire) {
            return;
        }
        let now_ms = BOSS_TOGGLE_EPOCH
            .get_or_init(std::time::Instant::now)
            .elapsed()
            .as_millis() as u64
            + 1;
        let prev_ms = LAST_BOSS_TOGGLE_MS.load(Ordering::Acquire);
        if prev_ms > 0 && now_ms.saturating_sub(prev_ms) < 250 {
            return;
        }
        LAST_BOSS_TOGGLE_MS.store(now_ms, Ordering::Release);
        let Some(app) = APP_HANDLE.get().cloned() else {
            return;
        };
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = toggle_boss_mode(&app_for_main);
        });
    }

    #[cfg(target_os = "windows")]
    pub fn check_win_vk_boss_key(vk_code: u32, mods_mask: u8, is_down: bool) -> bool {
        if !BOSS_ENABLED.load(Ordering::Acquire) || BOSS_RECORDING.load(Ordering::Acquire) {
            return false;
        }
        let target_vk = BOSS_WIN_VK.load(Ordering::Acquire);
        if target_vk == 0 || vk_code != target_vk {
            return false;
        }
        if !is_down {
            if BOSS_SWALLOWED_WIN_VK.swap(0, Ordering::AcqRel) == vk_code {
                return true;
            }
            return false;
        }
        if (mods_mask & 0x0F) == BOSS_MODS_MASK.load(Ordering::Acquire) {
            // Swallow OS key-auto-repeat WM_KEYDOWN events while the same boss key is held down.
            if BOSS_SWALLOWED_WIN_VK.swap(vk_code, Ordering::AcqRel) == vk_code {
                return true;
            }
            std::thread::Builder::new()
                .name("kuku-boss-toggle".into())
                .spawn(trigger_toggle_global)
                .ok();
            return true;
        }
        false
    }

    #[cfg(target_os = "macos")]
    pub fn check_mac_keycode_boss_key(
        keycode: u16,
        cg_modifier_flags: u64,
        is_down: bool,
    ) -> bool {
        if !BOSS_ENABLED.load(Ordering::Acquire) || BOSS_RECORDING.load(Ordering::Acquire) {
            return false;
        }
        let target_kc = BOSS_MAC_KEYCODE.load(Ordering::Acquire);
        if keycode != target_kc {
            return false;
        }
        if !is_down {
            if BOSS_SWALLOWED_MAC_KC.load(Ordering::Acquire) == keycode {
                BOSS_SWALLOWED_MAC_KC.store(u16::MAX, Ordering::Release);
                return true;
            }
            return false;
        }
        let mut mods_mask = 0u8;
        if (cg_modifier_flags & 0x0004_0000) != 0 {
            mods_mask |= MOD_CTRL_BIT;
        }
        if (cg_modifier_flags & 0x0008_0000) != 0 {
            mods_mask |= MOD_ALT_BIT;
        }
        if (cg_modifier_flags & 0x0002_0000) != 0 {
            mods_mask |= MOD_SHIFT_BIT;
        }
        if (cg_modifier_flags & 0x0010_0000) != 0 {
            mods_mask |= MOD_META_BIT;
        }
        if mods_mask == BOSS_MODS_MASK.load(Ordering::Acquire) {
            BOSS_SWALLOWED_MAC_KC.store(keycode, Ordering::Release);
            std::thread::Builder::new()
                .name("kuku-boss-toggle".into())
                .spawn(trigger_toggle_global)
                .ok();
            return true;
        }
        false
    }

    #[cfg(target_os = "windows")]
    mod os_hotkey {
        use std::ffi::c_void;
        use std::ptr;
        use std::sync::{OnceLock, mpsc};

        use super::ParsedBossShortcut;
        use crate::desktop_host::platform::WINMSG;

        const HOTKEY_ID: i32 = 0x4B4B;
        const DISCONNECT_HOTKEY_ID: i32 = 2;
        const WM_HOTKEY: u32 = 0x0312;
        const WM_APP_RECONFIGURE: u32 = 0x8051;
        const WM_APP_SET_DISCONNECT: u32 = 0x8052;
        const PM_NOREMOVE: u32 = 0x0000;
        const MOD_ALT: u32 = 0x0001;
        const MOD_CONTROL: u32 = 0x0002;
        const MOD_SHIFT: u32 = 0x0004;
        const MOD_NOREPEAT: u32 = 0x4000;
        const VK_D: u32 = 0x44;

        #[link(name = "user32")]
        unsafe extern "system" {
            fn RegisterHotKey(hwnd: *mut c_void, id: i32, fs_modifiers: u32, vk: u32) -> i32;
            fn UnregisterHotKey(hwnd: *mut c_void, id: i32) -> i32;
            fn GetMessageW(
                lp_msg: *mut WINMSG,
                h_wnd: *mut c_void,
                w_msg_filter_min: u32,
                w_msg_filter_max: u32,
            ) -> i32;
            fn PeekMessageW(
                lp_msg: *mut WINMSG,
                h_wnd: *mut c_void,
                w_msg_filter_min: u32,
                w_msg_filter_max: u32,
                w_remove_msg: u32,
            ) -> i32;
            fn PostThreadMessageW(
                id_thread: u32,
                msg: u32,
                w_param: usize,
                l_param: isize,
            ) -> i32;
        }

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetCurrentThreadId() -> u32;
        }

        struct WorkerRequest {
            target: Option<(u32, u32)>,
            ack_tx: mpsc::SyncSender<Result<bool, &'static str>>,
        }

        static WORKER_HANDLE: OnceLock<(u32, mpsc::Sender<WorkerRequest>)> = OnceLock::new();

        fn ensure_worker() -> Option<&'static (u32, mpsc::Sender<WorkerRequest>)> {
            let entry = WORKER_HANDLE.get_or_init(|| {
                let (tid_tx, tid_rx) = mpsc::sync_channel::<u32>(1);
                let (req_tx, req_rx) = mpsc::channel::<WorkerRequest>();
                let _ = std::thread::Builder::new()
                    .name("kuku-boss-hotkey".into())
                    .spawn(move || unsafe {
                        let mut init = WINMSG::default();
                        let _ = PeekMessageW(&mut init, ptr::null_mut(), 0, 0, PM_NOREMOVE);
                        let _ = tid_tx.send(GetCurrentThreadId());

                        let mut active_registered = false;
                        let mut disconnect_registered = false;
                        let mut msg = WINMSG::default();
                        while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {
                            if msg.message == WM_HOTKEY {
                                if msg.w_param == HOTKEY_ID as usize {
                                    super::trigger_toggle_global();
                                } else if msg.w_param == DISCONNECT_HOTKEY_ID as usize {
                                    std::thread::Builder::new()
                                        .name("kuku-host-disconnect".into())
                                        .spawn(super::trigger_host_disconnect_global)
                                        .ok();
                                }
                                continue;
                            }
                            if msg.message == WM_APP_SET_DISCONNECT {
                                let want = msg.w_param != 0;
                                if want && !disconnect_registered {
                                    if RegisterHotKey(
                                        ptr::null_mut(),
                                        DISCONNECT_HOTKEY_ID,
                                        MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT,
                                        VK_D,
                                    ) != 0
                                    {
                                        disconnect_registered = true;
                                    }
                                } else if !want && disconnect_registered {
                                    let _ = UnregisterHotKey(ptr::null_mut(), DISCONNECT_HOTKEY_ID);
                                    disconnect_registered = false;
                                }
                                continue;
                            }
                            if msg.message == WM_APP_RECONFIGURE {
                                while let Ok(req) = req_rx.try_recv() {
                                    if active_registered {
                                        let _ = UnregisterHotKey(ptr::null_mut(), HOTKEY_ID);
                                        active_registered = false;
                                    }
                                    let res = match req.target {
                                        Some((mods, vk)) => {
                                            if RegisterHotKey(ptr::null_mut(), HOTKEY_ID, mods, vk)
                                                != 0
                                            {
                                                active_registered = true;
                                                Ok(true)
                                            } else {
                                                Err("hotkey_conflict")
                                            }
                                        }
                                        None => Ok(false),
                                    };
                                    let _ = req.ack_tx.send(res);
                                }
                            }
                        }
                        if active_registered {
                            let _ = UnregisterHotKey(ptr::null_mut(), HOTKEY_ID);
                        }
                        if disconnect_registered {
                            let _ = UnregisterHotKey(ptr::null_mut(), DISCONNECT_HOTKEY_ID);
                        }
                    });
                let tid = tid_rx.recv().unwrap_or(0);
                (tid, req_tx)
            });
            (entry.0 != 0).then_some(entry)
        }

        pub(crate) fn backend_name() -> &'static str {
            "win32_register_hotkey"
        }

        pub(crate) fn apply(parsed: Option<&ParsedBossShortcut>) -> (bool, Option<String>) {
            let Some((tid, req_tx)) = ensure_worker() else {
                return (false, Some("hotkey_backend_unavailable".to_owned()));
            };
            let (ack_tx, ack_rx) = mpsc::sync_channel(1);
            if req_tx
                .send(WorkerRequest {
                    target: parsed.map(|p| (p.win_mods, p.win_vk)),
                    ack_tx,
                })
                .is_err()
            {
                return (false, Some("hotkey_backend_unavailable".to_owned()));
            }
            unsafe {
                let _ = PostThreadMessageW(*tid, WM_APP_RECONFIGURE, 0, 0);
            }
            match ack_rx.recv_timeout(std::time::Duration::from_millis(800)) {
                Ok(Ok(reg)) => (reg, None),
                Ok(Err(code)) => (false, Some(code.to_owned())),
                Err(_) => (false, Some("hotkey_backend_timeout".to_owned())),
            }
        }

        pub(crate) fn set_disconnect_armed(armed: bool) {
            let entry = if armed {
                ensure_worker()
            } else {
                WORKER_HANDLE.get().filter(|(tid, _)| *tid != 0)
            };
            if let Some((tid, _)) = entry {
                unsafe {
                    let _ = PostThreadMessageW(*tid, WM_APP_SET_DISCONNECT, usize::from(armed), 0);
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    mod os_hotkey {
        use std::sync::Once;

        use super::ParsedBossShortcut;

        type KukuMacBossKeyCallback = extern "C" fn();

        unsafe extern "C" {
            fn kuku_macos_set_boss_key_callback(cb: KukuMacBossKeyCallback);
            fn kuku_macos_register_boss_hotkey(keycode: u32, carbon_mods: u32) -> i32;
            fn kuku_macos_unregister_boss_hotkey();
        }

        extern "C" fn on_carbon_boss_hotkey() {
            super::trigger_toggle_global();
        }

        // Carbon virtual key code & modifier masks (`HIToolbox/Events.h`):
        // kVK_ANSI_D = 0x02, cmdKey = 0x0100, shiftKey = 0x0200,
        // optionKey = 0x0800, controlKey = 0x1000 => controlKey | optionKey | shiftKey = 0x1A00.
        const MAC_KVK_ANSI_D: u32 = 0x02;
        const MAC_SHIFT_KEY: u32 = 0x0200;
        const MAC_OPTION_KEY: u32 = 0x0800;
        const MAC_CONTROL_KEY: u32 = 0x1000;

        extern "C" fn on_carbon_disconnect_hotkey() {
            std::thread::Builder::new()
                .name("kuku-host-disconnect".into())
                .spawn(super::trigger_host_disconnect_global)
                .ok();
        }

        pub(crate) fn backend_name() -> &'static str {
            "macos_carbon_hotkey"
        }

        pub(crate) fn set_disconnect_armed(armed: bool) {
            if armed {
                let _ = kuku_remote_backend::desktop_host::register_macos_disconnect_hotkey(
                    MAC_KVK_ANSI_D,
                    MAC_CONTROL_KEY | MAC_OPTION_KEY | MAC_SHIFT_KEY,
                    on_carbon_disconnect_hotkey,
                );
            } else {
                kuku_remote_backend::desktop_host::unregister_macos_disconnect_hotkey();
            }
        }

        pub(crate) fn apply(parsed: Option<&ParsedBossShortcut>) -> (bool, Option<String>) {
            static INIT: Once = Once::new();
            INIT.call_once(|| unsafe {
                kuku_macos_set_boss_key_callback(on_carbon_boss_hotkey);
            });
            match parsed {
                Some(p) => {
                    let st = unsafe {
                        kuku_macos_register_boss_hotkey(u32::from(p.mac_keycode), p.mac_carbon_mods)
                    };
                    if st == 0 {
                        (true, None)
                    } else {
                        (false, Some("hotkey_conflict".to_owned()))
                    }
                }
                None => {
                    unsafe { kuku_macos_unregister_boss_hotkey() };
                    (false, None)
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    mod os_hotkey {
        use std::ffi::{CStr, c_char, c_int, c_uint, c_ulong, c_void};
        use std::ptr;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::{OnceLock, mpsc};

        use super::ParsedBossShortcut;

        const RTLD_LAZY: c_int = 0x0001;
        const KEY_PRESS: c_int = 2;
        const GRAB_MODE_ASYNC: c_int = 1;
        const LOCK_MASK: c_uint = 1 << 1;
        const MOD2_MASK: c_uint = 1 << 4;
        const XK_D: c_ulong = 0x0064;
        const X11_SHIFT_MASK: c_uint = 1 << 0;
        const X11_CONTROL_MASK: c_uint = 1 << 2;
        const X11_MOD1_MASK: c_uint = 1 << 3;

        #[repr(C)]
        #[derive(Clone, Copy)]
        struct XKeyEvent {
            _type: c_int,
            _serial: c_ulong,
            _send_event: c_int,
            _display: *mut c_void,
            _window: c_ulong,
            _root: c_ulong,
            _subwindow: c_ulong,
            _time: c_ulong,
            _x: c_int,
            _y: c_int,
            _x_root: c_int,
            _y_root: c_int,
            state: c_uint,
            keycode: c_uint,
            _same_screen: c_int,
        }

        #[repr(C)]
        union XEvent {
            type_: c_int,
            xkey: XKeyEvent,
            _pad: [CLongPad; 24],
        }
        #[cfg(target_pointer_width = "64")]
        type CLongPad = i64;
        #[cfg(target_pointer_width = "32")]
        type CLongPad = i32;

        #[repr(C)]
        struct PollFd {
            fd: c_int,
            events: i16,
            revents: i16,
        }

        #[link(name = "dl")]
        unsafe extern "C" {
            fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
            fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        }

        unsafe extern "C" {
            fn pipe(fds: *mut c_int) -> c_int;
            fn read(fd: c_int, buf: *mut c_void, count: usize) -> isize;
            fn write(fd: c_int, buf: *const c_void, count: usize) -> isize;
            fn close(fd: c_int) -> c_int;
            fn poll(fds: *mut PollFd, nfds: c_ulong, timeout: c_int) -> c_int;
        }

        type XOpenDisplayFn = unsafe extern "C" fn(*const c_char) -> *mut c_void;
        type XCloseDisplayFn = unsafe extern "C" fn(*mut c_void) -> c_int;
        type XDefaultRootWindowFn = unsafe extern "C" fn(*mut c_void) -> c_ulong;
        type XConnectionNumberFn = unsafe extern "C" fn(*mut c_void) -> c_int;
        type XPendingFn = unsafe extern "C" fn(*mut c_void) -> c_int;
        type XNextEventFn = unsafe extern "C" fn(*mut c_void, *mut XEvent) -> c_int;
        type XKeysymToKeycodeFn = unsafe extern "C" fn(*mut c_void, c_ulong) -> c_uint;
        type XGrabKeyFn = unsafe extern "C" fn(
            *mut c_void,
            c_int,
            c_uint,
            c_ulong,
            c_int,
            c_int,
            c_int,
        ) -> c_int;
        type XUngrabKeyFn =
            unsafe extern "C" fn(*mut c_void, c_int, c_uint, c_ulong) -> c_int;
        type XSyncFn = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
        type XErrCb = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
        type XSetErrorHandlerFn = unsafe extern "C" fn(Option<XErrCb>) -> Option<XErrCb>;

        static X11_GRAB_ERROR: AtomicBool = AtomicBool::new(false);

        unsafe extern "C" fn x11_error_handler(_dpy: *mut c_void, _err: *mut c_void) -> c_int {
            X11_GRAB_ERROR.store(true, Ordering::Release);
            0
        }

        enum LinuxReq {
            SetBoss {
                target: Option<(u32, u32)>,
                ack_tx: mpsc::SyncSender<Result<bool, &'static str>>,
            },
            SetDisconnect(bool),
        }

        static LINUX_WORKER: OnceLock<Option<(c_int, mpsc::Sender<LinuxReq>)>> = OnceLock::new();

        fn ensure_linux_worker() -> Option<&'static (c_int, mpsc::Sender<LinuxReq>)> {
            LINUX_WORKER
                .get_or_init(|| {
                    let (ready_tx, ready_rx) = mpsc::sync_channel::<c_int>(1);
                    let (req_tx, req_rx) = mpsc::channel::<LinuxReq>();
                    let _ = std::thread::Builder::new()
                        .name("kuku-boss-x11".into())
                        .spawn(move || unsafe {
                            let lib = dlopen(c"libX11.so.6".as_ptr(), RTLD_LAZY);
                            if lib.is_null() {
                                let _ = ready_tx.send(-1);
                                return;
                            }
                            macro_rules! load_sym {
                                ($name:literal, $ty:ty) => {{
                                    let p = dlsym(lib, ($name as &CStr).as_ptr());
                                    if p.is_null() {
                                        let _ = ready_tx.send(-1);
                                        return;
                                    }
                                    std::mem::transmute::<*mut c_void, $ty>(p)
                                }};
                            }
                            let x_open: XOpenDisplayFn = load_sym!(c"XOpenDisplay", XOpenDisplayFn);
                            let x_close: XCloseDisplayFn =
                                load_sym!(c"XCloseDisplay", XCloseDisplayFn);
                            let x_root: XDefaultRootWindowFn =
                                load_sym!(c"XDefaultRootWindow", XDefaultRootWindowFn);
                            let x_conn: XConnectionNumberFn =
                                load_sym!(c"XConnectionNumber", XConnectionNumberFn);
                            let x_pending: XPendingFn = load_sym!(c"XPending", XPendingFn);
                            let x_next: XNextEventFn = load_sym!(c"XNextEvent", XNextEventFn);
                            let x_sym2kc: XKeysymToKeycodeFn =
                                load_sym!(c"XKeysymToKeycode", XKeysymToKeycodeFn);
                            let x_grab: XGrabKeyFn = load_sym!(c"XGrabKey", XGrabKeyFn);
                            let x_ungrab: XUngrabKeyFn = load_sym!(c"XUngrabKey", XUngrabKeyFn);
                            let x_sync: XSyncFn = load_sym!(c"XSync", XSyncFn);
                            let x_err: XSetErrorHandlerFn =
                                load_sym!(c"XSetErrorHandler", XSetErrorHandlerFn);

                            let dpy = x_open(ptr::null());
                            if dpy.is_null() {
                                let _ = ready_tx.send(-2);
                                return;
                            }
                            let mut fds = [0 as c_int; 2];
                            if pipe(fds.as_mut_ptr()) != 0 {
                                let _ = x_close(dpy);
                                let _ = ready_tx.send(-1);
                                return;
                            }
                            let wake_r = fds[0];
                            let wake_w = fds[1];
                            let _ = ready_tx.send(wake_w);

                            let root = x_root(dpy);
                            let xfd = x_conn(dpy);
                            let mut active_grab: Option<(c_int, c_uint)> = None;
                            let mut disconnect_grab: Option<(c_int, c_uint)> = None;

                            loop {
                                while x_pending(dpy) > 0 {
                                    let mut ev = std::mem::zeroed::<XEvent>();
                                    let _ = x_next(dpy, &mut ev);
                                    if ev.type_ == KEY_PRESS {
                                        let clean_state = ev.xkey.state & !(LOCK_MASK | MOD2_MASK);
                                        if let Some((kc, mods)) = active_grab
                                            && ev.xkey.keycode == kc as c_uint
                                            && clean_state == mods
                                        {
                                            super::trigger_toggle_global();
                                        }
                                        if let Some((kc, mods)) = disconnect_grab
                                            && ev.xkey.keycode == kc as c_uint
                                            && clean_state == mods
                                        {
                                            std::thread::Builder::new()
                                                .name("kuku-host-disconnect".into())
                                                .spawn(super::trigger_host_disconnect_global)
                                                .ok();
                                        }
                                    }
                                }

                                while let Ok(req) = req_rx.try_recv() {
                                    match req {
                                        LinuxReq::SetBoss { target, ack_tx } => {
                                            if let Some((old_kc, old_mods)) = active_grab.take() {
                                                for extra in
                                                    [0, LOCK_MASK, MOD2_MASK, LOCK_MASK | MOD2_MASK]
                                                {
                                                    let _ = x_ungrab(dpy, old_kc, old_mods | extra, root);
                                                }
                                                let _ = x_sync(dpy, 0);
                                            }
                                            let res = match target {
                                                Some((keysym, mods)) => {
                                                    let kc = x_sym2kc(dpy, keysym as c_ulong) as c_int;
                                                    if kc == 0 {
                                                        Err("unsupported_shortcut_key")
                                                    } else {
                                                        X11_GRAB_ERROR.store(false, Ordering::Release);
                                                        let prev_err = x_err(Some(x11_error_handler));
                                                        for extra in
                                                            [0, LOCK_MASK, MOD2_MASK, LOCK_MASK | MOD2_MASK]
                                                        {
                                                            let _ = x_grab(
                                                                dpy,
                                                                kc,
                                                                mods | extra,
                                                                root,
                                                                0,
                                                                GRAB_MODE_ASYNC,
                                                                GRAB_MODE_ASYNC,
                                                            );
                                                        }
                                                        let _ = x_sync(dpy, 0);
                                                        let _ = x_err(prev_err);
                                                        if X11_GRAB_ERROR.load(Ordering::Acquire) {
                                                            for extra in [
                                                                0,
                                                                LOCK_MASK,
                                                                MOD2_MASK,
                                                                LOCK_MASK | MOD2_MASK,
                                                            ] {
                                                                let _ =
                                                                    x_ungrab(dpy, kc, mods | extra, root);
                                                            }
                                                            let _ = x_sync(dpy, 0);
                                                            Err("hotkey_conflict")
                                                        } else {
                                                            active_grab = Some((kc, mods));
                                                            Ok(true)
                                                        }
                                                    }
                                                }
                                                None => Ok(false),
                                            };
                                            let _ = ack_tx.send(res);
                                        }
                                        LinuxReq::SetDisconnect(want) => {
                                            if let Some((old_kc, old_mods)) = disconnect_grab.take() {
                                                for extra in
                                                    [0, LOCK_MASK, MOD2_MASK, LOCK_MASK | MOD2_MASK]
                                                {
                                                    let _ = x_ungrab(dpy, old_kc, old_mods | extra, root);
                                                }
                                                let _ = x_sync(dpy, 0);
                                            }
                                            if want {
                                                let kc = x_sym2kc(dpy, XK_D) as c_int;
                                                let mods = X11_CONTROL_MASK
                                                    | X11_MOD1_MASK
                                                    | X11_SHIFT_MASK;
                                                if kc != 0 {
                                                    X11_GRAB_ERROR.store(false, Ordering::Release);
                                                    let prev_err = x_err(Some(x11_error_handler));
                                                    for extra in
                                                        [0, LOCK_MASK, MOD2_MASK, LOCK_MASK | MOD2_MASK]
                                                    {
                                                        let _ = x_grab(
                                                            dpy,
                                                            kc,
                                                            mods | extra,
                                                            root,
                                                            0,
                                                            GRAB_MODE_ASYNC,
                                                            GRAB_MODE_ASYNC,
                                                        );
                                                    }
                                                    let _ = x_sync(dpy, 0);
                                                    let _ = x_err(prev_err);
                                                    if X11_GRAB_ERROR.load(Ordering::Acquire) {
                                                        for extra in [
                                                            0,
                                                            LOCK_MASK,
                                                            MOD2_MASK,
                                                            LOCK_MASK | MOD2_MASK,
                                                        ] {
                                                            let _ =
                                                                x_ungrab(dpy, kc, mods | extra, root);
                                                        }
                                                        let _ = x_sync(dpy, 0);
                                                    } else {
                                                        disconnect_grab = Some((kc, mods));
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }

                                let mut pfds = [
                                    PollFd { fd: xfd, events: 0x0001, revents: 0 },
                                    PollFd { fd: wake_r, events: 0x0001, revents: 0 },
                                ];
                                let poll_ret = poll(pfds.as_mut_ptr(), 2, -1);
                                if poll_ret < 0 {
                                    let err = std::io::Error::last_os_error();
                                    if err.kind() == std::io::ErrorKind::Interrupted {
                                        continue;
                                    }
                                    break;
                                }
                                // POLLERR(0x0008) | POLLHUP(0x0010) | POLLNVAL(0x0020)
                                if (pfds[0].revents & 0x0038) != 0 {
                                    break;
                                }
                                if (pfds[1].revents & 0x0001) != 0 {
                                    let mut drain = [0u8; 32];
                                    let _ = read(wake_r, drain.as_mut_ptr().cast(), drain.len());
                                }
                            }
                            if let Some((old_kc, old_mods)) = disconnect_grab.take() {
                                for extra in [0, LOCK_MASK, MOD2_MASK, LOCK_MASK | MOD2_MASK] {
                                    let _ = x_ungrab(dpy, old_kc, old_mods | extra, root);
                                }
                                let _ = x_sync(dpy, 0);
                            }
                            let _ = close(wake_r);
                            let _ = x_close(dpy);
                        });
                    let wfd = ready_rx.recv().unwrap_or(-1);
                    (wfd >= 0).then_some((wfd, req_tx))
                })
                .as_ref()
        }

        pub(crate) fn backend_name() -> &'static str {
            "linux_x11_grab_key"
        }

        pub(crate) fn apply(parsed: Option<&ParsedBossShortcut>) -> (bool, Option<String>) {
            let Some((wfd, req_tx)) = ensure_linux_worker() else {
                let err = if parsed.is_some() {
                    Some("wayland_unsupported".to_owned())
                } else {
                    None
                };
                return (false, err);
            };
            let (ack_tx, ack_rx) = mpsc::sync_channel(1);
            if req_tx
                .send(LinuxReq::SetBoss {
                    target: parsed.map(|p| (p.x11_keysym, p.x11_mods)),
                    ack_tx,
                })
                .is_err()
            {
                return (false, Some("hotkey_backend_unavailable".to_owned()));
            }
            let b = [1u8; 1];
            unsafe {
                let _ = write(*wfd, b.as_ptr().cast(), 1);
            }
            match ack_rx.recv_timeout(std::time::Duration::from_millis(800)) {
                Ok(Ok(reg)) => (reg, None),
                Ok(Err(code)) => (false, Some(code.to_owned())),
                Err(_) => (false, Some("hotkey_backend_timeout".to_owned())),
            }
        }

        pub(crate) fn set_disconnect_armed(armed: bool) {
            let worker = if armed {
                ensure_linux_worker()
            } else {
                LINUX_WORKER.get().and_then(|opt| opt.as_ref())
            };
            let Some((wfd, req_tx)) = worker else {
                return;
            };
            if req_tx.send(LinuxReq::SetDisconnect(armed)).is_ok() {
                let b = [1u8; 1];
                unsafe {
                    let _ = write(*wfd, b.as_ptr().cast(), 1);
                }
            }
        }
    }

    pub fn init(app: &AppHandle, prefs: &crate::UiPreferencesView) {
        let _ = APP_HANDLE.set(app.clone());
        let _ = reconfigure(app, prefs);
    }

    pub fn init_host_disconnect_hotkey(app: AppHandle) {
        let _ = APP_HANDLE.set(app);
    }

    pub fn set_host_disconnect_hotkey_armed(armed: bool) {
        if HOST_DISCONNECT_ARMED.swap(armed, Ordering::AcqRel) == armed {
            return;
        }
        os_hotkey::set_disconnect_armed(armed);
    }

    pub fn reconfigure(app: &AppHandle, prefs: &crate::UiPreferencesView) -> BossKeyStatusView {
        let enabled = prefs.boss_key_enabled;
        let shortcut_raw = prefs.boss_key_shortcut.trim();
        let parsed_res = if enabled {
            Some(parse_boss_shortcut(shortcut_raw))
        } else {
            None
        };

        let (registered, error_code, canonical_shortcut) = match parsed_res {
            None => {
                BOSS_ENABLED.store(false, Ordering::Release);
                BOSS_WIN_VK.store(0, Ordering::Release);
                BOSS_MAC_KEYCODE.store(u16::MAX, Ordering::Release);
                BOSS_MODS_MASK.store(0, Ordering::Release);
                let _ = os_hotkey::apply(None);
                (false, None, shortcut_raw.to_owned())
            }
            Some(Err(err_code)) => {
                BOSS_ENABLED.store(false, Ordering::Release);
                BOSS_WIN_VK.store(0, Ordering::Release);
                BOSS_MAC_KEYCODE.store(u16::MAX, Ordering::Release);
                BOSS_MODS_MASK.store(0, Ordering::Release);
                let _ = os_hotkey::apply(None);
                (false, Some(err_code.to_owned()), shortcut_raw.to_owned())
            }
            Some(Ok(parsed)) => {
                BOSS_MODS_MASK.store(parsed.mods_mask, Ordering::Release);
                BOSS_WIN_VK.store(parsed.win_vk, Ordering::Release);
                BOSS_MAC_KEYCODE.store(parsed.mac_keycode, Ordering::Release);
                BOSS_ENABLED.store(true, Ordering::Release);
                let (reg, err) = os_hotkey::apply(Some(&parsed));
                (reg, err, parsed.normalized)
            }
        };

        if let Ok(mut g) = meta_lock().lock() {
            g.registered = registered;
            g.error_code = error_code.clone();
            g.mute_audio = prefs.boss_key_mute_audio;
            g.hide_tray = prefs.boss_key_hide_tray;
            g.shortcut = canonical_shortcut.clone();
        }
        if !registered && is_boss_hidden() {
            exit_boss_mode(app);
        }
        status(prefs)
    }

    pub fn status(prefs: &crate::UiPreferencesView) -> BossKeyStatusView {
        let meta = meta_lock().lock().ok();
        let (registered, error_code, shortcut) = match meta {
            Some(g) => (
                g.registered,
                g.error_code.clone(),
                if g.shortcut.is_empty() {
                    prefs.boss_key_shortcut.clone()
                } else {
                    g.shortcut.clone()
                },
            ),
            None => (false, None, prefs.boss_key_shortcut.clone()),
        };
        BossKeyStatusView {
            enabled: prefs.boss_key_enabled,
            shortcut,
            registered,
            hidden: is_boss_hidden(),
            mute_audio: prefs.boss_key_mute_audio,
            hide_tray: prefs.boss_key_hide_tray,
            error_code,
            backend: os_hotkey::backend_name().to_owned(),
        }
    }

    pub fn enter_boss_mode(app: &AppHandle) {
        if BOSS_HIDDEN.swap(true, Ordering::AcqRel) {
            return;
        }
        let (mute_audio, hide_tray) = meta_lock()
            .lock()
            .map(|g| (g.mute_audio, g.hide_tray))
            .unwrap_or((true, false));

        crate::pointer_lock::restore_pointer_lock_unconditional();
        let _ = app.emit(
            "kuku-boss-key-state",
            serde_json::json!({
                "hidden": true,
                "muteAudio": mute_audio,
            }),
        );

        let mut visible_windows = Vec::new();
        let mut focused_label = None;
        for (label, win) in app.webview_windows() {
            if label == "crash-dialog" {
                continue;
            }
            if win.is_visible().unwrap_or(false) {
                if focused_label.is_none() && win.is_focused().unwrap_or(false) {
                    focused_label = Some(label.clone());
                }
                let was_minimized = win.is_minimized().unwrap_or(false);
                visible_windows.push((label, was_minimized));
            }
        }
        if let Ok(mut g) = snapshot_lock().lock() {
            g.visible_windows = visible_windows.clone();
            g.focused_label = focused_label;
            g.hid_tray = hide_tray;
        }

        #[cfg(target_os = "macos")]
        {
            for (label, _) in &visible_windows {
                if label == crate::desktop_tray::HOST_GUARD_WINDOW_LABEL
                    && let Some(win) = app.get_webview_window(label)
                {
                    let _ = win.hide();
                }
            }
            let _ = app.hide();
        }
        #[cfg(not(target_os = "macos"))]
        {
            for (label, _) in &visible_windows {
                if let Some(win) = app.get_webview_window(label) {
                    let _ = win.hide();
                }
            }
        }

        if hide_tray
            && let Some(tray) = app.tray_by_id(crate::desktop_tray::MAIN_TRAY_ID)
        {
            let _ = tray.set_visible(false);
        }
        crate::desktop_tray::refresh_desktop_tray_and_guard(app);
    }

    pub fn exit_boss_mode(app: &AppHandle) {
        if !BOSS_HIDDEN.swap(false, Ordering::AcqRel) {
            return;
        }
        let snap = snapshot_lock()
            .lock()
            .map(|mut g| std::mem::take(&mut *g))
            .unwrap_or_default();

        if snap.hid_tray
            && let Some(tray) = app.tray_by_id(crate::desktop_tray::MAIN_TRAY_ID)
        {
            let _ = tray.set_visible(true);
        }

        #[cfg(target_os = "macos")]
        {
            crate::ensure_macos_regular_and_activate(app);
        }

        let mut restored_any = false;
        for (label, was_minimized) in &snap.visible_windows {
            if label == crate::desktop_tray::HOST_GUARD_WINDOW_LABEL {
                continue;
            }
            if let Some(win) = app.get_webview_window(label) {
                let _ = win.show();
                if !was_minimized {
                    let _ = win.unminimize();
                }
                restored_any = true;
            }
        }
        if let Some(focus_lbl) = snap.focused_label.as_deref()
            && focus_lbl != crate::desktop_tray::HOST_GUARD_WINDOW_LABEL
            && let Some(win) = app.get_webview_window(focus_lbl)
        {
            let _ = win.set_focus();
        } else if !restored_any {
            crate::desktop_tray::show_main_window(app, None);
        }

        let _ = app.emit(
            "kuku-boss-key-state",
            serde_json::json!({
                "hidden": false,
                "muteAudio": false,
            }),
        );
        crate::desktop_tray::refresh_desktop_tray_and_guard(app);
    }

    pub fn toggle_boss_mode(app: &AppHandle) -> bool {
        if is_boss_hidden() {
            exit_boss_mode(app);
            false
        } else {
            enter_boss_mode(app);
            true
        }
    }
}

pub use platform_imp::{
    exit_boss_mode, init, init_host_disconnect_hotkey, is_boss_hidden, reconfigure,
    set_host_disconnect_hotkey_armed, set_recording, status, toggle_boss_mode,
};

#[cfg(target_os = "windows")]
pub use platform_imp::check_win_vk_boss_key;

#[cfg(target_os = "macos")]
pub use platform_imp::check_mac_keycode_boss_key;

#[cfg(all(test, not(mobile)))]
mod tests {
    use super::platform_imp::parse_boss_shortcut;

    #[test]
    fn boss_shortcut_parser_canonicalizes_and_requires_modifier() {
        assert!(parse_boss_shortcut("Q").is_err());
        assert!(parse_boss_shortcut("Ctrl+Alt").is_err());

        let win = parse_boss_shortcut("alt + ctrl + keyq").expect("valid shortcut");
        assert_eq!(win.normalized, "Ctrl+Alt+Q");
        assert_ne!(win.mods_mask, 0);
        assert_eq!(win.win_vk, u32::from(b'Q'));
        assert_ne!(win.win_mods, 0);
        assert_eq!(win.mac_keycode, 0x0C);
        assert_ne!(win.mac_carbon_mods, 0);
        assert_eq!(win.x11_keysym, u32::from(b'q'));
        assert_ne!(win.x11_mods, 0);

        let fn_key = parse_boss_shortcut("Cmd+Shift+F9").expect("valid fn shortcut");
        assert_eq!(fn_key.normalized, "Shift+Cmd+F9");
        assert_eq!(fn_key.win_vk, 0x78);
        assert_eq!(fn_key.mac_keycode, 0x65);
        assert_eq!(fn_key.x11_keysym, 0xFFC6);
    }
}
