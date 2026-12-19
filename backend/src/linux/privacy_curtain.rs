//! Linux Wayland / X11 Real Privacy Curtain (`Issue #48`):
//! - **Layer 1 (Visual Blackout, keeps PipeWire `ScreenCast` & DRM `GETFB2` alive)**:
//!   GNOME/Mutter Wayland `org.gnome.Mutter.DisplayConfig` CRTC gamma LUT blackout
//!   (`GetResources` -> `GetCrtcGamma` -> `SetCrtcGamma` to zero, with one-shot `[1u16; n]`
//!   near-black fallback for NVIDIA drivers that reject flat all-zero LUTs), re-asserted
//!   periodically to counter `gsd-color` Night Light rewrites.
//! - **Layer 2 (Root Helper Backlight Off + `evdev` `EVIOCGRAB` Local Input Lock)**:
//!   Saves & zeros `/sys/class/backlight/*/brightness` + `bl_power = 4` (`FB_BLANK_POWERDOWN`),
//!   and grabs physical HID `/dev/input/event*` devices while strictly excluding KuKu's own
//!   virtual `uinput` devices, other virtual devices, and non-HID nodes.
//! - **5-Layer Safety Failsafe**:
//!   1. Helper `poll()` thread listens for `Ctrl+Alt+Shift+B` or `Ctrl+Alt+Delete` and
//!      unconditionally releases all grabs + restores backlight + sets `emergency_exited`.
//!   2. `helper_ipc.rs` tracks `privacy_owned` independently of `registered_gui` and calls
//!      `on_privacy_client_disconnected()` unconditionally on EOF/error.
//!   3. 10-second Lease TTL renewed every ~1.8s via `OP_PRIVACY_HEARTBEAT`.
//!   4. RAII `Drop` guard (`LinuxPrivacyGuard`) + `SIGTERM`/`SIGINT` cleanup in `linux_service.rs`.
//!   5. `desktop_host::shutdown_for_process_exit()` on Linux + `src-lite` `cleanup_before_quit()`.

#[cfg(target_os = "linux")]
use std::collections::HashSet;
#[cfg(target_os = "linux")]
use std::ffi::{c_int, c_void};
#[cfg(any(target_os = "linux", test))]
use std::fs;
#[cfg(any(target_os = "linux", test))]
use std::path::Path;
#[cfg(target_os = "linux")]
use std::path::PathBuf;
#[cfg(target_os = "linux")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "linux")]
use std::sync::{Arc, Mutex};
#[cfg(target_os = "linux")]
use std::thread::JoinHandle;
#[cfg(target_os = "linux")]
use std::time::{Duration, Instant};

#[cfg(any(target_os = "linux", test))]
use serde::{Deserialize, Serialize};

#[cfg(target_os = "linux")]
use super::helper_ipc::PrivacyBlackoutResp;

pub const PRIVACY_LEASE_TTL_MS: u64 = 10_000;
#[cfg(target_os = "linux")]
pub const PRIVACY_HEARTBEAT_INTERVAL_MS: u64 = 1_800;
#[cfg(target_os = "linux")]
pub const PRIVACY_RESCAN_INTERVAL_MS: u64 = 1_500;
#[cfg(target_os = "linux")]
pub const BACKLIGHT_BACKUP_PATH: &str = "/run/kuku-remote/backlight_backup.json";
#[cfg(target_os = "linux")]
pub const GAMMA_BACKUP_FILENAME: &str = "kuku-remote-gamma-backup.json";

pub const KUKU_UINPUT_VENDOR: u16 = 0x1d6b;
pub const KUKU_UINPUT_PRODUCT_INPUT: u16 = 0x4b55;
pub const KUKU_UINPUT_PRODUCT_ABS_PTR: u16 = 0x4b56;
pub const BUS_VIRTUAL: u16 = 0x06;

#[cfg(target_os = "linux")]
pub const EV_SYN: u16 = 0x00;
#[cfg(target_os = "linux")]
pub const SYN_DROPPED: u16 = 3;
pub const EV_KEY: u16 = 0x01;
pub const EV_REL: u16 = 0x02;
pub const EV_ABS: u16 = 0x03;
#[cfg(test)]
pub const EV_SW: u16 = 0x05;

pub const INPUT_PROP_ACCELEROMETER: usize = 0x06;

pub const KEY_ESC: usize = 1;
pub const KEY_ENTER: usize = 28;
pub const KEY_LEFTCTRL: u16 = 29;
pub const KEY_A: usize = 30;
pub const KEY_Z: usize = 44;
pub const KEY_LEFTSHIFT: u16 = 42;
pub const KEY_B: u16 = 48;
pub const KEY_RIGHTSHIFT: u16 = 54;
pub const KEY_LEFTALT: u16 = 56;
pub const KEY_SPACE: usize = 57;
pub const KEY_KPENTER: usize = 96;
pub const KEY_RIGHTCTRL: u16 = 97;
pub const KEY_RIGHTALT: u16 = 100;
pub const KEY_DELETE: u16 = 111;
#[cfg(test)]
pub const KEY_POWER: usize = 116;
#[cfg(test)]
pub const KEY_SLEEP: usize = 142;

pub const REL_X: usize = 0x00;
pub const REL_Y: usize = 0x01;

pub const ABS_X: usize = 0x00;
pub const ABS_Y: usize = 0x01;
pub const ABS_MT_POSITION_X: usize = 0x35;
pub const ABS_MT_POSITION_Y: usize = 0x36;

pub const BTN_LEFT: usize = 0x110;
pub const BTN_RIGHT: usize = 0x111;
pub const BTN_TOOL_FINGER: usize = 0x145;
pub const BTN_TOUCH: usize = 0x14a;

/// Error prefix returned when Wayland cannot engage any real visual blackout layer.
pub const PRIVACY_BLACKOUT_WAYLAND_UNSUPPORTED_PREFIX: &str = "PRIVACY_BLACKOUT_WAYLAND_UNSUPPORTED";

pub fn format_wayland_unsupported_error(detail: &str) -> String {
    format!("{PRIVACY_BLACKOUT_WAYLAND_UNSUPPORTED_PREFIX}: {detail}")
}

/// Checks bit `code` inside a Linux `EVIOCGBIT` / `EVIOCGPROP` little-endian byte bitset.
pub fn has_bit(bits: &[u8], code: usize) -> bool {
    let byte_idx = code / 8;
    let bit_idx = code % 8;
    bits.get(byte_idx)
        .is_some_and(|&b| (b & (1u8 << bit_idx)) != 0)
}

#[cfg(test)]
pub fn set_bit(bits: &mut [u8], code: usize) {
    let byte_idx = code / 8;
    let bit_idx = code % 8;
    if let Some(slot) = bits.get_mut(byte_idx) {
        *slot |= 1u8 << bit_idx;
    }
}

/// Capabilities queried from an `/dev/input/event*` node via `EVIOCGNAME` / `EVIOCGID` /
/// `EVIOCGBIT` / `EVIOCGPROP`.
#[derive(Debug, Clone, Default)]
pub struct EvdevDeviceCaps {
    pub name: String,
    pub bustype: u16,
    pub vendor: u16,
    pub product: u16,
    pub ev_bits: Vec<u8>,
    pub key_bits: Vec<u8>,
    pub rel_bits: Vec<u8>,
    pub abs_bits: Vec<u8>,
    pub prop_bits: Vec<u8>,
}

/// Determines whether an `evdev` node should be exclusively grabbed via `EVIOCGRAB` during
/// privacy curtain mode.
///
/// Strictly excludes:
/// - KuKu Remote's own virtual `uinput` devices (`"KuKu Remote ..."` prefix OR `0x1d6b:0x4b55`/`0x4b56`).
/// - Other virtual input devices (`bustype == BUS_VIRTUAL (0x06)`, `"ydotool"`, `"libei"`, `"mutter"`, `"KWin"`).
/// - Non-HID nodes (power/sleep buttons, lid switches, audio jacks, video/camera buttons, PC speaker, accelerometers).
pub fn should_grab_evdev_device(caps: &EvdevDeviceCaps) -> bool {
    let name_trimmed = caps.name.trim();
    let lower = name_trimmed.to_ascii_lowercase();

    // 1. Always exclude our own virtual uinput devices.
    if name_trimmed.starts_with("KuKu Remote ") || lower.starts_with("kuku remote ") {
        return false;
    }
    if caps.vendor == KUKU_UINPUT_VENDOR
        && (caps.product == KUKU_UINPUT_PRODUCT_INPUT
            || caps.product == KUKU_UINPUT_PRODUCT_ABS_PTR)
    {
        return false;
    }

    // 2. Exclude other virtual input devices.
    if caps.bustype == BUS_VIRTUAL {
        return false;
    }
    for banned in ["ydotool", "libei", "mutter", "kwin"] {
        if lower.contains(banned) {
            return false;
        }
    }

    // 3. Exclude accelerometers & non-HID system/media switch nodes.
    if has_bit(&caps.prop_bits, INPUT_PROP_ACCELEROMETER) {
        return false;
    }
    for non_hid in [
        "accelerometer",
        "gyro",
        "power button",
        "sleep button",
        "lid switch",
        "video bus",
        "camera button",
        "pc speaker",
        "pcspkr",
        "hdmi/dp",
        "headphone",
        "headset",
        "audio jack",
        "mic mute",
    ] {
        if lower.contains(non_hid) {
            return false;
        }
    }

    let has_ev_key = has_bit(&caps.ev_bits, EV_KEY as usize);
    let has_ev_rel = has_bit(&caps.ev_bits, EV_REL as usize);
    let has_ev_abs = has_bit(&caps.ev_bits, EV_ABS as usize);

    // Physical keyboard or standalone numpad.
    let has_keyboard = if has_ev_key {
        let mut core_keys = 0usize;
        for code in KEY_ESC..=KEY_SPACE {
            if has_bit(&caps.key_bits, code) {
                core_keys += 1;
            }
        }
        let has_alpha_row = has_bit(&caps.key_bits, KEY_A) && has_bit(&caps.key_bits, KEY_Z);
        let has_enter_or_space =
            has_bit(&caps.key_bits, KEY_ENTER) || has_bit(&caps.key_bits, KEY_SPACE);
        (has_alpha_row && has_enter_or_space)
            || core_keys >= 8
            || (has_bit(&caps.key_bits, KEY_KPENTER) && core_keys >= 1)
    } else {
        false
    };

    // Physical mouse / trackball.
    let has_mouse = has_ev_rel
        && has_bit(&caps.rel_bits, REL_X)
        && has_bit(&caps.rel_bits, REL_Y)
        && (has_bit(&caps.key_bits, BTN_LEFT) || has_bit(&caps.key_bits, BTN_RIGHT));

    // Physical touchpad / touchscreen / pen tablet.
    let has_abs_xy = (has_bit(&caps.abs_bits, ABS_X) && has_bit(&caps.abs_bits, ABS_Y))
        || (has_bit(&caps.abs_bits, ABS_MT_POSITION_X)
            && has_bit(&caps.abs_bits, ABS_MT_POSITION_Y));
    let has_touch_or_tablet = has_ev_abs
        && has_abs_xy
        && (has_bit(&caps.key_bits, BTN_TOUCH)
            || has_bit(&caps.key_bits, BTN_LEFT)
            || has_bit(&caps.key_bits, BTN_TOOL_FINGER));

    has_keyboard || has_mouse || has_touch_or_tablet
}

/// Pure state machine detecting local emergency escape hotkeys on grabbed physical keyboards:
/// - `Ctrl + Alt + Shift + B` (`KEY_B = 48`)
/// - `Ctrl + Alt + Delete` (`KEY_DELETE = 111`)
#[derive(Debug, Default, Clone)]
pub struct EmergencyHotkeyTracker {
    lctrl: bool,
    rctrl: bool,
    lalt: bool,
    ralt: bool,
    lshift: bool,
    rshift: bool,
}

impl EmergencyHotkeyTracker {
    /// Clears all tracked modifier states (used after `EV_SYN / SYN_DROPPED`).
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// Feeds a Linux `EV_KEY` event `(code, value)` (`0` = release, `1` = press, `2` = repeat).
    /// Returns `true` when an emergency escape chord triggers on key-down (`value == 1`).
    pub fn on_key(&mut self, code: u16, value: i32) -> bool {
        let held = value != 0;
        match code {
            KEY_LEFTCTRL => self.lctrl = held,
            KEY_RIGHTCTRL => self.rctrl = held,
            KEY_LEFTALT => self.lalt = held,
            KEY_RIGHTALT => self.ralt = held,
            KEY_LEFTSHIFT => self.lshift = held,
            KEY_RIGHTSHIFT => self.rshift = held,
            _ => {}
        }

        if value != 1 {
            return false;
        }
        let ctrl = self.lctrl || self.rctrl;
        let alt = self.lalt || self.ralt;
        let shift = self.lshift || self.rshift;
        (ctrl && alt && shift && code == KEY_B) || (ctrl && alt && code == KEY_DELETE)
    }
}

/// Lease TTL tracker ensuring the Root Helper unconditionally releases grabs and restores
/// backlight if the GUI hangs or stops sending `OP_PRIVACY_HEARTBEAT`.
#[derive(Debug, Clone)]
pub struct PrivacyLeaseTracker {
    active: bool,
    last_heartbeat_ms: u64,
    ttl_ms: u64,
}

impl Default for PrivacyLeaseTracker {
    fn default() -> Self {
        Self::new(PRIVACY_LEASE_TTL_MS)
    }
}

impl PrivacyLeaseTracker {
    pub const fn new(ttl_ms: u64) -> Self {
        Self {
            active: false,
            last_heartbeat_ms: 0,
            ttl_ms,
        }
    }

    pub fn activate(&mut self, now_ms: u64) {
        self.active = true;
        self.last_heartbeat_ms = now_ms;
    }

    pub fn renew(&mut self, now_ms: u64) -> bool {
        if !self.active {
            return false;
        }
        self.last_heartbeat_ms = now_ms;
        true
    }

    pub fn is_expired(&self, now_ms: u64) -> bool {
        self.active && now_ms.saturating_sub(self.last_heartbeat_ms) >= self.ttl_ms
    }

    pub fn clear(&mut self) {
        self.active = false;
        self.last_heartbeat_ms = 0;
    }

    #[cfg(test)]
    pub fn is_active(&self) -> bool {
        self.active
    }
}

/// Builds a uniform CRTC gamma LUT ramp (`level = 0` for pure black, `level = 1` for NVIDIA
/// near-black fallback when flat all-zero ramps are rejected).
pub fn build_black_gamma_ramp(len: usize, level: u16) -> Vec<u16> {
    vec![level; len]
}

/// Returns `true` when all R/G/B gamma LUT entries are `<= 1` (already flat black / near-black).
#[cfg(any(target_os = "linux", test))]
pub fn is_flat_black_gamma_ramp(red: &[u16], green: &[u16], blue: &[u16]) -> bool {
    !red.is_empty()
        && red.iter().all(|&v| v <= 1)
        && green.iter().all(|&v| v <= 1)
        && blue.iter().all(|&v| v <= 1)
}

/// Synthesizes a linear identity gamma LUT ramp of length `len` (`0 ..= 65535`).
#[cfg(any(target_os = "linux", test))]
pub fn synthesize_identity_gamma_ramp(len: usize) -> Vec<u16> {
    if len == 0 {
        return Vec::new();
    }
    if len == 1 {
        return vec![u16::MAX];
    }
    let denom = (len - 1) as u64;
    (0..len)
        .map(|i| (((i as u64) * 65_535) / denom) as u16)
        .collect()
}

/// Returns safe `(brightness, bl_power)` restore targets so an already-blackened
/// `brightness == "0"` + `bl_power == "4"` state is never persisted as the restore target.
#[cfg(any(target_os = "linux", test))]
pub fn sanitize_backlight_restore_target(
    saved_brightness: Option<String>,
    saved_bl_power: Option<String>,
    max_brightness: Option<u32>,
) -> (Option<String>, Option<String>) {
    let is_zero_br = saved_brightness.as_deref() == Some("0");
    let is_powerdown = saved_bl_power.as_deref() == Some("4");
    if is_zero_br && is_powerdown {
        let fallback_br = max_brightness
            .filter(|&m| m > 0)
            .map(|m| (m / 2).max(1).to_string())
            .or_else(|| Some("1".to_owned()));
        (fallback_br, Some("0".to_owned()))
    } else {
        (saved_brightness, saved_bl_power)
    }
}

#[cfg(target_os = "linux")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedGammaEntry {
    pub crtc_id: u32,
    pub red: Vec<u16>,
    pub green: Vec<u16>,
    pub blue: Vec<u16>,
}

#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedBacklightEntry {
    pub dir: String,
    pub saved_brightness: Option<String>,
    pub saved_bl_power: Option<String>,
}

#[cfg(any(target_os = "linux", test))]
fn write_json_atomic_0600(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create backup dir {}: {e}", parent.display()))?;
    }
    let tmp_name = format!(
        ".{}.tmp.{}",
        path.file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("backup"),
        std::process::id()
    );
    let tmp_path = path.with_file_name(tmp_name);
    fs::write(&tmp_path, bytes)
        .map_err(|e| format!("failed to write temp backup {}: {e}", tmp_path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }
    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to rename backup {}: {e}", path.display()));
    }
    Ok(())
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn save_backlight_backup_if_absent(
    path: &Path,
    entries: &[PersistedBacklightEntry],
) -> Result<bool, String> {
    if entries.is_empty() || path.exists() {
        return Ok(false);
    }
    let bytes = serde_json::to_vec(entries).map_err(|e| e.to_string())?;
    write_json_atomic_0600(path, &bytes)?;
    Ok(true)
}

#[cfg(target_os = "linux")]
pub(crate) fn save_gamma_backup_file(
    path: &Path,
    entries: &[PersistedGammaEntry],
) -> Result<(), String> {
    if entries.is_empty() {
        return Ok(());
    }
    let bytes = serde_json::to_vec(entries).map_err(|e| e.to_string())?;
    write_json_atomic_0600(path, &bytes)
}

// ============================================================================
// Linux Implementation: Root Helper (`evdev` EVIOCGRAB + sysfs backlight)
// ============================================================================

#[cfg(target_os = "linux")]
mod evdev_abi {
    use std::ffi::c_int;
    use std::mem::size_of;

    use super::super::drm_uapi::linux_ioc;

    const IOC_WRITE: u32 = 1;
    const IOC_READ: u32 = 2;

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    pub struct InputId {
        pub bustype: u16,
        pub vendor: u16,
        pub product: u16,
        pub version: u16,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct InputEvent {
        pub time: libc::timeval,
        pub type_: u16,
        pub code: u16,
        pub value: i32,
    }

    pub const EVIOCGID: u32 = linux_ioc(IOC_READ, b'E', 0x02, size_of::<InputId>());
    pub const EVIOCGRAB: u32 = linux_ioc(IOC_WRITE, b'E', 0x90, size_of::<c_int>());

    pub const fn eviocgname(len: usize) -> u32 {
        linux_ioc(IOC_READ, b'E', 0x06, len)
    }

    pub const fn eviocgprop(len: usize) -> u32 {
        linux_ioc(IOC_READ, b'E', 0x09, len)
    }

    pub const fn eviocgbit(ev: u16, len: usize) -> u32 {
        linux_ioc(IOC_READ, b'E', 0x20 + (ev as u8), len)
    }
}

#[cfg(target_os = "linux")]
struct GrabbedEvdev {
    fd: c_int,
    path: String,
    grabbed: bool,
    tracker: EmergencyHotkeyTracker,
}

#[cfg(target_os = "linux")]
impl GrabbedEvdev {
    fn release(&mut self) {
        if self.fd >= 0 {
            if self.grabbed {
                let _ = unsafe {
                    libc::ioctl(
                        self.fd,
                        evdev_abi::EVIOCGRAB as libc::Ioctl,
                        0 as libc::c_ulong,
                    )
                };
                self.grabbed = false;
            }
            let _ = unsafe { libc::close(self.fd) };
            self.fd = -1;
        }
    }
}

#[cfg(target_os = "linux")]
impl Drop for GrabbedEvdev {
    fn drop(&mut self) {
        self.release();
    }
}

#[cfg(target_os = "linux")]
fn query_evdev_caps(fd: c_int) -> Option<EvdevDeviceCaps> {
    let mut id = evdev_abi::InputId::default();
    if unsafe {
        libc::ioctl(
            fd,
            evdev_abi::EVIOCGID as libc::Ioctl,
            (&raw mut id).cast::<c_void>(),
        )
    } < 0
    {
        return None;
    }

    let mut name_buf = [0u8; 256];
    let n = unsafe {
        libc::ioctl(
            fd,
            evdev_abi::eviocgname(name_buf.len()) as libc::Ioctl,
            name_buf.as_mut_ptr().cast::<c_void>(),
        )
    };
    let name = if n > 0 {
        let len = (n as usize).min(name_buf.len());
        let nul = name_buf[..len].iter().position(|&b| b == 0).unwrap_or(len);
        String::from_utf8_lossy(&name_buf[..nul]).into_owned()
    } else {
        String::new()
    };

    let mut ev_bits = vec![0u8; 4];
    let mut key_bits = vec![0u8; 96];
    let mut rel_bits = vec![0u8; 4];
    let mut abs_bits = vec![0u8; 8];
    let mut prop_bits = vec![0u8; 4];

    unsafe {
        let _ = libc::ioctl(
            fd,
            evdev_abi::eviocgbit(0, ev_bits.len()) as libc::Ioctl,
            ev_bits.as_mut_ptr().cast::<c_void>(),
        );
        let _ = libc::ioctl(
            fd,
            evdev_abi::eviocgbit(EV_KEY, key_bits.len()) as libc::Ioctl,
            key_bits.as_mut_ptr().cast::<c_void>(),
        );
        let _ = libc::ioctl(
            fd,
            evdev_abi::eviocgbit(EV_REL, rel_bits.len()) as libc::Ioctl,
            rel_bits.as_mut_ptr().cast::<c_void>(),
        );
        let _ = libc::ioctl(
            fd,
            evdev_abi::eviocgbit(EV_ABS, abs_bits.len()) as libc::Ioctl,
            abs_bits.as_mut_ptr().cast::<c_void>(),
        );
        let _ = libc::ioctl(
            fd,
            evdev_abi::eviocgprop(prop_bits.len()) as libc::Ioctl,
            prop_bits.as_mut_ptr().cast::<c_void>(),
        );
    }

    Some(EvdevDeviceCaps {
        name,
        bustype: id.bustype,
        vendor: id.vendor,
        product: id.product,
        ev_bits,
        key_bits,
        rel_bits,
        abs_bits,
        prop_bits,
    })
}

#[cfg(target_os = "linux")]
fn scan_and_grab_new_physical_hid(
    grabbed_paths: &mut HashSet<String>,
    grabbed: &mut Vec<GrabbedEvdev>,
) -> usize {
    let Ok(entries) = fs::read_dir("/dev/input") else {
        return 0;
    };
    let mut newly_grabbed = 0usize;
    for entry in entries.flatten() {
        let fname = entry.file_name();
        let Some(fname_str) = fname.to_str() else {
            continue;
        };
        if !fname_str.starts_with("event") {
            continue;
        }
        let path_str = format!("/dev/input/{fname_str}");
        if grabbed_paths.contains(&path_str) {
            continue;
        }
        let Ok(c_path) = std::ffi::CString::new(path_str.as_bytes()) else {
            continue;
        };
        let fd = unsafe {
            libc::open(
                c_path.as_ptr(),
                libc::O_RDONLY | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            continue;
        }
        let Some(caps) = query_evdev_caps(fd) else {
            let _ = unsafe { libc::close(fd) };
            continue;
        };
        if !should_grab_evdev_device(&caps) {
            let _ = unsafe { libc::close(fd) };
            continue;
        }
        let rc = unsafe {
            libc::ioctl(
                fd,
                evdev_abi::EVIOCGRAB as libc::Ioctl,
                1 as libc::c_ulong,
            )
        };
        if rc == 0 {
            tracing::debug!(path = %path_str, name = %caps.name, "evdev EVIOCGRAB engaged");
            grabbed_paths.insert(path_str.clone());
            grabbed.push(GrabbedEvdev {
                fd,
                path: path_str,
                grabbed: true,
                tracker: EmergencyHotkeyTracker::default(),
            });
            newly_grabbed += 1;
        } else {
            tracing::debug!(
                path = %path_str,
                name = %caps.name,
                err = %std::io::Error::last_os_error(),
                "evdev EVIOCGRAB skipped"
            );
            let _ = unsafe { libc::close(fd) };
        }
    }
    newly_grabbed
}

#[cfg(target_os = "linux")]
#[derive(Debug, Clone)]
struct BacklightBackup {
    dir: PathBuf,
    saved_brightness: Option<String>,
    saved_bl_power: Option<String>,
}

#[cfg(target_os = "linux")]
fn read_trimmed_file(path: &Path) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

#[cfg(target_os = "linux")]
fn to_persisted_backlight_entries(saved: &[BacklightBackup]) -> Vec<PersistedBacklightEntry> {
    saved
        .iter()
        .map(|b| PersistedBacklightEntry {
            dir: b.dir.to_string_lossy().into_owned(),
            saved_brightness: b.saved_brightness.clone(),
            saved_bl_power: b.saved_bl_power.clone(),
        })
        .collect()
}

#[cfg(target_os = "linux")]
fn dim_all_sysfs_backlights(saved: &mut Vec<BacklightBackup>) -> bool {
    let base = Path::new("/sys/class/backlight");
    let Ok(entries) = fs::read_dir(base) else {
        return false;
    };
    let mut added_any = false;
    let mut pending_dirs = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let brightness_path = dir.join("brightness");
        let bl_power_path = dir.join("bl_power");

        let existing_idx = saved.iter().position(|b| b.dir == dir);
        let idx = match existing_idx {
            Some(i) => i,
            None => {
                let raw_brightness = read_trimmed_file(&brightness_path);
                let raw_bl_power = read_trimmed_file(&bl_power_path);
                let max_brightness =
                    read_trimmed_file(&dir.join("max_brightness")).and_then(|s| s.parse::<u32>().ok());
                let (saved_brightness, saved_bl_power) =
                    sanitize_backlight_restore_target(raw_brightness, raw_bl_power, max_brightness);
                saved.push(BacklightBackup {
                    dir: dir.clone(),
                    saved_brightness,
                    saved_bl_power,
                });
                added_any = true;
                saved.len() - 1
            }
        };
        pending_dirs.push(idx);
    }

    // Persist pre-blackout backlight state before writing 0 (only if not already present on disk).
    if added_any {
        let persisted = to_persisted_backlight_entries(saved);
        if let Err(e) = save_backlight_backup_if_absent(Path::new(BACKLIGHT_BACKUP_PATH), &persisted)
        {
            tracing::warn!(error = %e, "failed to persist backlight backup");
        }
    }

    let mut any_dimmed = false;
    for idx in pending_dirs {
        let dir = &saved[idx].dir;
        let brightness_path = dir.join("brightness");
        let bl_power_path = dir.join("bl_power");
        let actual_brightness_path = dir.join("actual_brightness");

        let brightness_dimmed = saved[idx].saved_brightness.is_some()
            && fs::write(&brightness_path, b"0\n").is_ok();
        if !brightness_dimmed {
            continue;
        }
        any_dimmed = true;

        // Only write FB_BLANK_POWERDOWN (4) if actual_brightness stays > 0 after brightness = 0.
        if saved[idx].saved_bl_power.is_some() {
            let actual_still_on = read_trimmed_file(&actual_brightness_path)
                .and_then(|s| s.parse::<u32>().ok())
                .is_some_and(|v| v > 0);
            if actual_still_on {
                let _ = fs::write(&bl_power_path, b"4\n");
            }
        }
    }
    any_dimmed
}

#[cfg(target_os = "linux")]
fn reassert_saved_sysfs_backlights(saved: &[BacklightBackup]) {
    for item in saved {
        if item.saved_brightness.is_some() {
            let path = item.dir.join("brightness");
            let _ = fs::write(&path, b"0\n");
        }
    }
}

#[cfg(target_os = "linux")]
fn restore_all_sysfs_backlights(saved: &mut Vec<BacklightBackup>) -> bool {
    if saved.is_empty() {
        return true;
    }
    let mut all_ok = true;
    for item in saved.drain(..) {
        if let Some(ref pwr) = item.saved_bl_power {
            let path = item.dir.join("bl_power");
            if let Err(e) = fs::write(&path, format!("{pwr}\n")) {
                all_ok = false;
                tracing::warn!(path = %path.display(), error = %e, "failed to restore bl_power");
            }
        }
        if let Some(ref br) = item.saved_brightness {
            let path = item.dir.join("brightness");
            if let Err(e) = fs::write(&path, format!("{br}\n")) {
                all_ok = false;
                tracing::warn!(path = %path.display(), error = %e, "failed to restore brightness");
            }
        }
    }
    if all_ok {
        let backup_path = Path::new(BACKLIGHT_BACKUP_PATH);
        if backup_path.exists() {
            let _ = fs::remove_file(backup_path);
        }
    }
    all_ok
}

/// Restores orphaned sysfs backlight values left behind by a previous crashed `kuku-remote.service`.
#[cfg(target_os = "linux")]
pub fn recover_orphaned_backlight_on_startup() {
    let backup_path = Path::new(BACKLIGHT_BACKUP_PATH);
    let Ok(bytes) = fs::read(backup_path) else {
        return;
    };
    let entries: Vec<PersistedBacklightEntry> = match serde_json::from_slice(&bytes) {
        Ok(e) => e,
        Err(err) => {
            tracing::warn!(
                path = %backup_path.display(),
                error = %err,
                "corrupt backlight backup JSON; removing"
            );
            let _ = fs::remove_file(backup_path);
            return;
        }
    };
    if entries.is_empty() {
        let _ = fs::remove_file(backup_path);
        return;
    }
    let mut backups: Vec<BacklightBackup> = entries
        .into_iter()
        .map(|e| {
            let dir = PathBuf::from(e.dir);
            let max_brightness =
                read_trimmed_file(&dir.join("max_brightness")).and_then(|s| s.parse::<u32>().ok());
            let (saved_brightness, saved_bl_power) = sanitize_backlight_restore_target(
                e.saved_brightness,
                e.saved_bl_power,
                max_brightness,
            );
            BacklightBackup {
                dir,
                saved_brightness,
                saved_bl_power,
            }
        })
        .collect();
    tracing::warn!(
        count = backups.len(),
        "recovering orphaned sysfs backlight state from previous crash"
    );
    let _ = restore_all_sysfs_backlights(&mut backups);
}

#[cfg(target_os = "linux")]
struct PrivacyGuardInner {
    stop_flag: AtomicBool,
    shutting_down: AtomicBool,
    emergency_exited: AtomicBool,
    input_locked: AtomicBool,
    backlight_dimmed: AtomicBool,
    lease: Mutex<PrivacyLeaseTracker>,
    backlight_backups: Mutex<Vec<BacklightBackup>>,
    epoch: Instant,
}

#[cfg(target_os = "linux")]
impl PrivacyGuardInner {
    fn now_ms(&self) -> u64 {
        self.epoch.elapsed().as_millis() as u64
    }

    fn restore_backlight(&self) {
        if let Ok(mut backups) = self.backlight_backups.lock() {
            let _ = restore_all_sysfs_backlights(&mut backups);
        }
        self.backlight_dimmed.store(false, Ordering::Release);
    }
}

#[cfg(target_os = "linux")]
/// RAII guard owned by the Root Helper (`kuku-remote.service`). Guarantees every grabbed
/// `evdev` FD is ungrabbed and closed and every modified backlight is restored on disable,
/// emergency escape hotkey, client disconnect, 10s lease expiry, SIGTERM/SIGINT, or `Drop`.
pub struct LinuxPrivacyGuard {
    inner: Arc<PrivacyGuardInner>,
    worker: Option<JoinHandle<()>>,
}

#[cfg(target_os = "linux")]
impl Default for LinuxPrivacyGuard {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(target_os = "linux")]
impl LinuxPrivacyGuard {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(PrivacyGuardInner {
                stop_flag: AtomicBool::new(false),
                shutting_down: AtomicBool::new(false),
                emergency_exited: AtomicBool::new(false),
                input_locked: AtomicBool::new(false),
                backlight_dimmed: AtomicBool::new(false),
                lease: Mutex::new(PrivacyLeaseTracker::new(PRIVACY_LEASE_TTL_MS)),
                backlight_backups: Mutex::new(Vec::new()),
                epoch: Instant::now(),
            }),
            worker: None,
        }
    }

    /// Marks the guard as shutting down so in-flight `enable()` calls can never re-dim backlight,
    /// then immediately releases all grabs and restores backlight.
    pub fn begin_shutdown(&mut self) {
        self.inner.shutting_down.store(true, Ordering::Release);
        self.release_now();
    }

    pub fn enable(&mut self, grab_input: bool, dim_backlight: bool) -> PrivacyBlackoutResp {
        if self.inner.shutting_down.load(Ordering::Acquire) {
            return PrivacyBlackoutResp {
                ok: false,
                input_locked: false,
                backlight_dimmed: false,
                emergency_exited: false,
                message: Some("service_shutting_down".to_owned()),
            };
        }

        // Release any previous active guard first (idempotent re-enable without leaking grabs).
        self.release_now();
        if self.inner.shutting_down.load(Ordering::Acquire) {
            return PrivacyBlackoutResp {
                ok: false,
                input_locked: false,
                backlight_dimmed: false,
                emergency_exited: false,
                message: Some("service_shutting_down".to_owned()),
            };
        }
        self.inner.stop_flag.store(false, Ordering::Release);
        self.inner.emergency_exited.store(false, Ordering::Release);

        let now_ms = self.inner.now_ms();
        if let Ok(mut lease) = self.inner.lease.lock() {
            lease.activate(now_ms);
        }

        let backlight_dimmed = if dim_backlight {
            if let Ok(mut backups) = self.inner.backlight_backups.lock() {
                if self.inner.shutting_down.load(Ordering::Acquire) {
                    false
                } else {
                    dim_all_sysfs_backlights(&mut backups)
                }
            } else {
                false
            }
        } else {
            false
        };
        if self.inner.shutting_down.load(Ordering::Acquire) {
            self.inner.restore_backlight();
            if let Ok(mut lease) = self.inner.lease.lock() {
                lease.clear();
            }
            return PrivacyBlackoutResp {
                ok: false,
                input_locked: false,
                backlight_dimmed: false,
                emergency_exited: false,
                message: Some("service_shutting_down".to_owned()),
            };
        }
        self.inner
            .backlight_dimmed
            .store(backlight_dimmed, Ordering::Release);

        let mut grabbed_paths = HashSet::new();
        let mut grabbed = Vec::new();
        if grab_input {
            let _ = scan_and_grab_new_physical_hid(&mut grabbed_paths, &mut grabbed);
        }
        let input_locked = !grabbed.is_empty();
        self.inner.input_locked.store(input_locked, Ordering::Release);

        if !input_locked && !backlight_dimmed {
            if let Ok(mut lease) = self.inner.lease.lock() {
                lease.clear();
            }
            return PrivacyBlackoutResp {
                ok: false,
                input_locked: false,
                backlight_dimmed: false,
                emergency_exited: false,
                message: Some(
                    "no physical HID devices grabbed and no /sys/class/backlight found".to_owned(),
                ),
            };
        }

        // Spawn poll() watcher for emergency hotkey escape, HID hotplug rescan,
        // backlight WMI Fn+BrightnessUp re-assert, and 10s lease TTL watchdog.
        let inner = Arc::clone(&self.inner);
        let handle = std::thread::Builder::new()
            .name("kuku-privacy-evdev-guard".into())
            .spawn(move || {
                let mut pollfds: Vec<libc::pollfd> = Vec::with_capacity(grabbed.len());
                let mut ev_buf = [unsafe { std::mem::zeroed::<evdev_abi::InputEvent>() }; 16];
                let mut last_rescan = Instant::now();

                while !inner.stop_flag.load(Ordering::Acquire)
                    && !inner.shutting_down.load(Ordering::Acquire)
                {
                    let cur_ms = inner.now_ms();
                    let expired = inner
                        .lease
                        .lock()
                        .map(|l| l.is_expired(cur_ms))
                        .unwrap_or(true);
                    if expired {
                        tracing::warn!(
                            ttl_ms = PRIVACY_LEASE_TTL_MS,
                            "Privacy curtain lease expired; auto-releasing grabs and restoring backlight"
                        );
                        break;
                    }

                    // Periodic ~1.5s hotplug HID rescan + backlight zero re-assert (without touching backup).
                    if last_rescan.elapsed() >= Duration::from_millis(PRIVACY_RESCAN_INTERVAL_MS) {
                        last_rescan = Instant::now();
                        if !inner.stop_flag.load(Ordering::Acquire)
                            && !inner.shutting_down.load(Ordering::Acquire)
                        {
                            if grab_input {
                                let added = scan_and_grab_new_physical_hid(
                                    &mut grabbed_paths,
                                    &mut grabbed,
                                );
                                if added > 0 {
                                    inner.input_locked.store(true, Ordering::Release);
                                }
                            }
                            if dim_backlight
                                && inner.backlight_dimmed.load(Ordering::Acquire)
                                && let Ok(backups) = inner.backlight_backups.lock()
                            {
                                reassert_saved_sysfs_backlights(&backups);
                            }
                        }
                    }

                    if grabbed.is_empty() {
                        std::thread::sleep(Duration::from_millis(200));
                        continue;
                    }

                    pollfds.clear();
                    for dev in &grabbed {
                        pollfds.push(libc::pollfd {
                            fd: dev.fd,
                            events: libc::POLLIN,
                            revents: 0,
                        });
                    }
                    let rc = unsafe {
                        libc::poll(pollfds.as_mut_ptr(), pollfds.len() as libc::nfds_t, 200)
                    };
                    if rc < 0 {
                        let err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
                        if err == libc::EINTR {
                            continue;
                        }
                        break;
                    }
                    if rc == 0 {
                        continue;
                    }

                    let mut triggered_escape = false;
                    let mut remove_indices = Vec::new();
                    let byte_cap = ev_buf.len() * std::mem::size_of::<evdev_abi::InputEvent>();
                    for (idx, pfd) in pollfds.iter().enumerate() {
                        if (pfd.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL)) != 0 {
                            remove_indices.push(idx);
                            continue;
                        }
                        if (pfd.revents & libc::POLLIN) == 0 {
                            continue;
                        }
                        // Cap reads at 16 events per device per poll iteration to avoid starving the lease watchdog.
                        let n = unsafe {
                            libc::read(
                                pfd.fd,
                                ev_buf.as_mut_ptr().cast::<c_void>(),
                                byte_cap,
                            )
                        };
                        if n <= 0 {
                            continue;
                        }
                        let count = (n as usize) / std::mem::size_of::<evdev_abi::InputEvent>();
                        let tracker = &mut grabbed[idx].tracker;
                        for ev in &ev_buf[..count] {
                            if ev.type_ == EV_SYN && ev.code == SYN_DROPPED {
                                tracker.reset();
                            } else if ev.type_ == EV_KEY && tracker.on_key(ev.code, ev.value) {
                                triggered_escape = true;
                                break;
                            }
                        }
                        if triggered_escape {
                            break;
                        }
                    }

                    if triggered_escape {
                        tracing::warn!(
                            "Emergency escape hotkey pressed; releasing privacy curtain grabs and restoring backlight"
                        );
                        inner.emergency_exited.store(true, Ordering::Release);
                        break;
                    }

                    for idx in remove_indices.into_iter().rev() {
                        let dev = grabbed.swap_remove(idx);
                        grabbed_paths.remove(&dev.path);
                        tracing::debug!(path = %dev.path, "grabbed evdev device disconnected");
                        drop(dev);
                    }
                    if grabbed.is_empty() {
                        inner.input_locked.store(false, Ordering::Release);
                    }
                }

                // Always release every grab and restore backlight before exiting worker thread.
                for dev in &mut grabbed {
                    dev.release();
                }
                grabbed.clear();
                grabbed_paths.clear();
                inner.input_locked.store(false, Ordering::Release);
                inner.restore_backlight();
                if let Ok(mut lease) = inner.lease.lock() {
                    lease.clear();
                }
            });

        match handle {
            Ok(jh) => {
                self.worker = Some(jh);
                PrivacyBlackoutResp {
                    ok: true,
                    input_locked,
                    backlight_dimmed,
                    emergency_exited: false,
                    message: None,
                }
            }
            Err(e) => {
                // On spawn failure, the closure (and every `GrabbedEvdev` inside `grabbed`) has
                // already been dropped, releasing each `EVIOCGRAB` and closing its FD via RAII.
                self.inner.input_locked.store(false, Ordering::Release);
                self.inner.restore_backlight();
                if let Ok(mut lease) = self.inner.lease.lock() {
                    lease.clear();
                }
                PrivacyBlackoutResp {
                    ok: false,
                    input_locked: false,
                    backlight_dimmed: false,
                    emergency_exited: false,
                    message: Some(format!("failed to spawn evdev guard thread: {e}")),
                }
            }
        }
    }

    pub fn heartbeat(&self) -> PrivacyBlackoutResp {
        let emergency = self.inner.emergency_exited.load(Ordering::Acquire);
        if emergency {
            return PrivacyBlackoutResp {
                ok: false,
                input_locked: false,
                backlight_dimmed: false,
                emergency_exited: true,
                message: Some("emergency_escape_triggered".to_owned()),
            };
        }
        let now_ms = self.inner.now_ms();
        let renewed = self
            .inner
            .lease
            .lock()
            .map(|mut l| l.renew(now_ms))
            .unwrap_or(false);
        PrivacyBlackoutResp {
            ok: renewed,
            input_locked: self.inner.input_locked.load(Ordering::Acquire),
            backlight_dimmed: self.inner.backlight_dimmed.load(Ordering::Acquire),
            emergency_exited: false,
            message: if renewed {
                None
            } else {
                Some("privacy_lease_not_active".to_owned())
            },
        }
    }

    pub fn disable(&mut self) -> PrivacyBlackoutResp {
        let emergency = self.inner.emergency_exited.swap(false, Ordering::AcqRel);
        self.release_now();
        PrivacyBlackoutResp {
            ok: true,
            input_locked: false,
            backlight_dimmed: false,
            emergency_exited: emergency,
            message: None,
        }
    }

    pub fn release_now(&mut self) {
        self.inner.stop_flag.store(true, Ordering::Release);
        if let Some(jh) = self.worker.take() {
            let _ = jh.join();
        }
        // Defensive belt-and-suspenders restore even if no worker thread was active.
        self.inner.restore_backlight();
        self.inner.input_locked.store(false, Ordering::Release);
        if let Ok(mut lease) = self.inner.lease.lock() {
            lease.clear();
        }
    }
}

#[cfg(target_os = "linux")]
impl Drop for LinuxPrivacyGuard {
    fn drop(&mut self) {
        self.release_now();
    }
}

// ============================================================================
// Linux Implementation: GUI Layer 1 (GNOME/Mutter DisplayConfig CRTC Gamma)
// ============================================================================

#[cfg(target_os = "linux")]
pub(crate) mod mutter_gamma {
    use std::collections::HashMap;
    use std::fs;
    use std::path::PathBuf;
    use std::time::Duration;

    use zbus::zvariant::OwnedValue;

    use super::super::portal_dbus::block_on_portal_safe;
    use super::{
        GAMMA_BACKUP_FILENAME, PersistedGammaEntry, build_black_gamma_ramp,
        is_flat_black_gamma_ramp, save_gamma_backup_file, synthesize_identity_gamma_ramp,
    };

    const MUTTER_BUS_NAME: &str = "org.gnome.Mutter.DisplayConfig";
    const MUTTER_OBJECT_PATH: &str = "/org/gnome/Mutter/DisplayConfig";
    const MUTTER_IFACE: &str = "org.gnome.Mutter.DisplayConfig";

    pub(super) type MutterCrtc = (
        u32,
        i64,
        i32,
        i32,
        i32,
        i32,
        i32,
        u32,
        Vec<u32>,
        HashMap<String, OwnedValue>,
    );

    pub(super) type MutterOutput = (
        u32,
        i64,
        i32,
        Vec<u32>,
        String,
        Vec<u32>,
        Vec<u32>,
        HashMap<String, OwnedValue>,
    );

    pub(super) type MutterMode = (u32, i64, u32, u32, f64, u32);

    pub(super) type MutterResources = (
        u32,
        Vec<MutterCrtc>,
        Vec<MutterOutput>,
        Vec<MutterMode>,
        i32,
        i32,
    );

    #[derive(Debug, Clone)]
    struct SavedCrtcGamma {
        crtc_id: u32,
        red: Vec<u16>,
        green: Vec<u16>,
        blue: Vec<u16>,
    }

    #[derive(Default)]
    pub struct MutterGammaGuard {
        conn: Option<zbus::Connection>,
        saved: Vec<SavedCrtcGamma>,
        last_serial: u32,
        use_near_black: bool,
    }

    fn gamma_backup_path() -> Option<PathBuf> {
        let dir = std::env::var_os("XDG_RUNTIME_DIR")?;
        if dir.is_empty() {
            return None;
        }
        Some(PathBuf::from(dir).join(GAMMA_BACKUP_FILENAME))
    }

    fn persist_saved_gamma(saved: &[SavedCrtcGamma]) {
        let Some(path) = gamma_backup_path() else {
            return;
        };
        let entries: Vec<PersistedGammaEntry> = saved
            .iter()
            .map(|s| PersistedGammaEntry {
                crtc_id: s.crtc_id,
                red: s.red.clone(),
                green: s.green.clone(),
                blue: s.blue.clone(),
            })
            .collect();
        if let Err(e) = save_gamma_backup_file(&path, &entries) {
            tracing::warn!(path = %path.display(), error = %e, "failed to persist gamma backup");
        }
    }

    fn unlink_gamma_backup() {
        if let Some(path) = gamma_backup_path()
            && path.exists()
        {
            let _ = fs::remove_file(path);
        }
    }

    async fn ensure_session_conn(
        conn_slot: &mut Option<zbus::Connection>,
        timeout_ms: u64,
    ) -> Result<zbus::Connection, String> {
        if let Some(existing) = conn_slot.clone() {
            return Ok(existing);
        }
        let conn = tokio::time::timeout(
            Duration::from_millis(timeout_ms),
            zbus::Connection::session(),
        )
        .await
        .map_err(|_| "session D-Bus connect timed out".to_owned())?
        .map_err(|e| format!("session D-Bus unavailable: {e}"))?;
        *conn_slot = Some(conn.clone());
        Ok(conn)
    }

    async fn build_mutter_proxy(conn: &zbus::Connection) -> Result<zbus::Proxy<'_>, String> {
        zbus::proxy::Builder::<zbus::Proxy<'_>>::new(conn)
            .destination(MUTTER_BUS_NAME)
            .map_err(|e| format!("mutter proxy destination error: {e}"))?
            .path(MUTTER_OBJECT_PATH)
            .map_err(|e| format!("mutter proxy path error: {e}"))?
            .interface(MUTTER_IFACE)
            .map_err(|e| format!("mutter proxy interface error: {e}"))?
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await
            .map_err(|e| format!("mutter DisplayConfig unavailable: {e}"))
    }

    async fn call_get_resources(
        proxy: &zbus::Proxy<'_>,
        timeout_ms: u64,
    ) -> Result<(u32, Vec<u32>), String> {
        let msg = tokio::time::timeout(
            Duration::from_millis(timeout_ms),
            proxy.call_method("GetResources", &()),
        )
        .await
        .map_err(|_| "mutter GetResources timed out".to_owned())?
        .map_err(|e| format!("mutter GetResources failed: {e}"))?;

        let (serial, crtcs, _outputs, _modes, _max_w, _max_h): MutterResources = msg
            .body()
            .deserialize()
            .map_err(|e| format!("mutter GetResources decode failed: {e}"))?;

        let active_crtcs = crtcs
            .into_iter()
            .filter(|c| c.4 > 0 && c.5 > 0 && c.6 >= 0)
            .map(|c| c.0)
            .collect();
        Ok((serial, active_crtcs))
    }

    async fn call_get_crtc_gamma(
        proxy: &zbus::Proxy<'_>,
        serial: u32,
        crtc_id: u32,
        timeout_ms: u64,
    ) -> Result<(Vec<u16>, Vec<u16>, Vec<u16>), String> {
        let msg = tokio::time::timeout(
            Duration::from_millis(timeout_ms),
            proxy.call_method("GetCrtcGamma", &(serial, crtc_id)),
        )
        .await
        .map_err(|_| format!("mutter GetCrtcGamma({crtc_id}) timed out"))?
        .map_err(|e| format!("mutter GetCrtcGamma({crtc_id}) failed: {e}"))?;

        msg.body()
            .deserialize()
            .map_err(|e| format!("mutter GetCrtcGamma({crtc_id}) decode failed: {e}"))
    }

    async fn call_set_crtc_gamma(
        proxy: &zbus::Proxy<'_>,
        serial: u32,
        crtc_id: u32,
        red: &[u16],
        green: &[u16],
        blue: &[u16],
        timeout_ms: u64,
    ) -> Result<(), String> {
        tokio::time::timeout(
            Duration::from_millis(timeout_ms),
            proxy.call_method("SetCrtcGamma", &(serial, crtc_id, red, green, blue)),
        )
        .await
        .map_err(|_| format!("mutter SetCrtcGamma({crtc_id}) timed out"))?
        .map_err(|e| format!("mutter SetCrtcGamma({crtc_id}) failed: {e}"))?;
        Ok(())
    }

    fn safe_saved_gamma_entry(
        crtc_id: u32,
        r: Vec<u16>,
        g: Vec<u16>,
        b: Vec<u16>,
    ) -> SavedCrtcGamma {
        if is_flat_black_gamma_ramp(&r, &g, &b) {
            let ident = synthesize_identity_gamma_ramp(r.len());
            SavedCrtcGamma {
                crtc_id,
                red: ident.clone(),
                green: ident.clone(),
                blue: ident,
            }
        } else {
            SavedCrtcGamma {
                crtc_id,
                red: r,
                green: g,
                blue: b,
            }
        }
    }

    impl MutterGammaGuard {
        pub fn has_saved(&self) -> bool {
            !self.saved.is_empty()
        }

        fn apply_blackout_inner(&mut self, is_reassert: bool) -> Result<usize, String> {
            let timeout_ms = if is_reassert { 600 } else { 1200 };
            let mut conn_slot = self.conn.take();
            let mut saved = std::mem::take(&mut self.saved);
            let mut last_serial = self.last_serial;
            let mut use_near_black = self.use_near_black;
            let pre_existing_len = saved.len();

            let res = block_on_portal_safe(async {
                let conn = ensure_session_conn(&mut conn_slot, timeout_ms.min(1000)).await?;
                let proxy = match build_mutter_proxy(&conn).await {
                    Ok(p) => p,
                    Err(e) => {
                        conn_slot = None;
                        return Err(e);
                    }
                };
                let (serial, active_crtcs) = match call_get_resources(&proxy, timeout_ms).await {
                    Ok(v) => v,
                    Err(e) => {
                        conn_slot = None;
                        return Err(e);
                    }
                };
                if active_crtcs.is_empty() {
                    return Err("no active Mutter CRTCs reported".to_owned());
                }
                last_serial = serial;

                let mut applied = 0usize;
                let mut newly_added_ids: Vec<u32> = Vec::new();
                let mut failed_new_ids: Vec<u32> = Vec::new();
                let mut last_err: Option<String> = None;

                for crtc_id in active_crtcs {
                    let existing = saved.iter().find(|s| s.crtc_id == crtc_id);
                    let (ramp_len, is_new) = if let Some(s) = existing {
                        (s.red.len(), false)
                    } else {
                        match call_get_crtc_gamma(&proxy, serial, crtc_id, timeout_ms).await {
                            Ok((r, g, b))
                                if !r.is_empty() && r.len() == g.len() && r.len() == b.len() =>
                            {
                                let len = r.len();
                                saved.push(safe_saved_gamma_entry(crtc_id, r, g, b));
                                newly_added_ids.push(crtc_id);
                                // Persist pre-blackout ramp before applying blackout.
                                persist_saved_gamma(&saved);
                                (len, true)
                            }
                            Ok(_) => {
                                last_err = Some(format!(
                                    "empty or mismatched gamma ramp for CRTC {crtc_id}"
                                ));
                                continue;
                            }
                            Err(e) => {
                                last_err = Some(e);
                                continue;
                            }
                        }
                    };

                    let level = if use_near_black { 1u16 } else { 0u16 };
                    let black = build_black_gamma_ramp(ramp_len, level);
                    match call_set_crtc_gamma(
                        &proxy, serial, crtc_id, &black, &black, &black, timeout_ms,
                    )
                    .await
                    {
                        Ok(()) => {
                            applied += 1;
                        }
                        Err(first_err) if !use_near_black => {
                            // NVIDIA fallback: retry once with near-black [1u16; n].
                            let near_black = build_black_gamma_ramp(ramp_len, 1);
                            match call_set_crtc_gamma(
                                &proxy,
                                serial,
                                crtc_id,
                                &near_black,
                                &near_black,
                                &near_black,
                                timeout_ms,
                            )
                            .await
                            {
                                Ok(()) => {
                                    use_near_black = true;
                                    applied += 1;
                                }
                                Err(fallback_err) => {
                                    if is_new {
                                        failed_new_ids.push(crtc_id);
                                    }
                                    last_err = Some(format!(
                                        "{first_err}; near-black fallback failed: {fallback_err}"
                                    ));
                                }
                            }
                        }
                        Err(e) => {
                            if is_new {
                                failed_new_ids.push(crtc_id);
                            }
                            last_err = Some(e);
                        }
                    }
                }

                if is_reassert {
                    // Never drop pre-existing saved ramps on transient re-assert failures.
                    if !failed_new_ids.is_empty() {
                        saved.retain(|s| !failed_new_ids.contains(&s.crtc_id));
                    }
                    if applied == 0 {
                        conn_slot = None;
                        return Err(last_err.unwrap_or_else(|| {
                            "Mutter SetCrtcGamma reassert failed for all active CRTCs".to_owned()
                        }));
                    }
                    return Ok(applied);
                }

                // Initial save_and_blackout: if zero CRTCs were dimmed, roll back only newly added entries.
                if applied == 0 {
                    let newly_added: Vec<SavedCrtcGamma> =
                        if saved.len() > pre_existing_len {
                            saved.drain(pre_existing_len..).collect()
                        } else {
                            Vec::new()
                        };
                    for item in newly_added {
                        let _ = call_set_crtc_gamma(
                            &proxy,
                            serial,
                            item.crtc_id,
                            &item.red,
                            &item.green,
                            &item.blue,
                            timeout_ms,
                        )
                        .await;
                    }
                    if saved.is_empty() {
                        unlink_gamma_backup();
                    }
                    conn_slot = None;
                    return Err(last_err.unwrap_or_else(|| {
                        "Mutter SetCrtcGamma failed for all active CRTCs".to_owned()
                    }));
                }

                if !failed_new_ids.is_empty() {
                    saved.retain(|s| !failed_new_ids.contains(&s.crtc_id));
                }
                Ok(applied)
            });

            self.conn = conn_slot;
            self.saved = saved;
            self.last_serial = last_serial;
            self.use_near_black = use_near_black;
            res
        }

        /// Initial save & blackout (rolls back newly-added entries if zero CRTCs succeed).
        pub fn save_and_blackout(&mut self) -> Result<usize, String> {
            self.apply_blackout_inner(false)
        }

        /// Periodic re-assert against `gsd-color` Night Light rewrites.
        /// Never drains or clears pre-existing `self.saved` ramps on transient D-Bus failures.
        pub fn reassert_blackout(&mut self) -> Result<usize, String> {
            self.apply_blackout_inner(true)
        }

        /// Restores saved CRTC gamma ramps with up to 3 retry attempts (`100ms`/`200ms` backoff).
        /// Keeps the backup file on disk if any CRTC fails all retries so startup recovery can heal it.
        pub fn restore(&mut self) {
            if self.saved.is_empty() {
                return;
            }
            let pending = std::mem::take(&mut self.saved);
            let mut conn_slot = self.conn.take();
            let fallback_serial = self.last_serial;

            let all_restored = restore_saved_gamma_entries(&mut conn_slot, pending, fallback_serial);
            self.conn = conn_slot;
            if all_restored {
                unlink_gamma_backup();
            }
        }
    }

    impl Drop for MutterGammaGuard {
        fn drop(&mut self) {
            self.restore();
        }
    }

    fn restore_saved_gamma_entries(
        conn_slot: &mut Option<zbus::Connection>,
        mut pending: Vec<SavedCrtcGamma>,
        fallback_serial: u32,
    ) -> bool {
        const RETRY_BACKOFF_MS: [u64; 3] = [0, 100, 200];

        for (attempt_idx, &delay_ms) in RETRY_BACKOFF_MS.iter().enumerate() {
            if pending.is_empty() {
                return true;
            }
            if delay_ms > 0 {
                std::thread::sleep(Duration::from_millis(delay_ms));
            }
            let mut conn_local = conn_slot.take();
            let batch = std::mem::take(&mut pending);
            let remaining = block_on_portal_safe(async {
                let conn = match ensure_session_conn(&mut conn_local, 1000).await {
                    Ok(c) => c,
                    Err(e) => {
                        tracing::warn!(attempt = attempt_idx + 1, error = %e, "gamma restore D-Bus connect failed");
                        return batch;
                    }
                };
                let proxy = match build_mutter_proxy(&conn).await {
                    Ok(p) => p,
                    Err(e) => {
                        tracing::warn!(attempt = attempt_idx + 1, error = %e, "gamma restore proxy failed");
                        conn_local = None;
                        return batch;
                    }
                };
                let (serial, active_crtcs) = match call_get_resources(&proxy, 1200).await {
                    Ok((s, crtcs)) => (s, Some(crtcs)),
                    Err(_) => (fallback_serial, None),
                };

                let mut failed = Vec::new();
                for item in batch {
                    if let Some(ref active) = active_crtcs
                        && !active.contains(&item.crtc_id)
                    {
                        tracing::debug!(
                            crtc_id = item.crtc_id,
                            "skipping gamma restore for disconnected CRTC"
                        );
                        continue;
                    }
                    if let Err(e) = call_set_crtc_gamma(
                        &proxy,
                        serial,
                        item.crtc_id,
                        &item.red,
                        &item.green,
                        &item.blue,
                        1200,
                    )
                    .await
                    {
                        tracing::warn!(
                            attempt = attempt_idx + 1,
                            crtc_id = item.crtc_id,
                            error = %e,
                            "failed to restore Mutter CRTC gamma ramp"
                        );
                        failed.push(item);
                    }
                }
                if !failed.is_empty() {
                    conn_local = None;
                }
                failed
            });
            *conn_slot = conn_local;
            pending = remaining;
            if pending.is_empty() {
                return true;
            }
        }
        false
    }

    /// Restores any orphaned Mutter CRTC gamma ramps left in `$XDG_RUNTIME_DIR/kuku-remote-gamma-backup.json`
    /// after a crash or `SIGKILL`. No-op (zero D-Bus calls) when no backup file exists.
    pub fn recover_orphaned_mutter_gamma_on_startup() {
        let Some(path) = gamma_backup_path() else {
            return;
        };
        let Ok(bytes) = fs::read(&path) else {
            return;
        };
        let entries: Vec<PersistedGammaEntry> = match serde_json::from_slice(&bytes) {
            Ok(e) => e,
            Err(err) => {
                tracing::warn!(
                    path = %path.display(),
                    error = %err,
                    "corrupt gamma backup JSON; removing"
                );
                let _ = fs::remove_file(&path);
                return;
            }
        };
        if entries.is_empty() {
            let _ = fs::remove_file(&path);
            return;
        }
        let pending: Vec<SavedCrtcGamma> = entries
            .into_iter()
            .map(|e| safe_saved_gamma_entry(e.crtc_id, e.red, e.green, e.blue))
            .collect();
        tracing::warn!(
            count = pending.len(),
            "recovering orphaned Mutter CRTC gamma ramps from previous crash"
        );
        let mut conn_slot = None;
        if restore_saved_gamma_entries(&mut conn_slot, pending, 0) {
            unlink_gamma_backup();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_caps(
        name: &str,
        id: (u16, u16, u16),
        ev: &[u16],
        keys: &[usize],
        rels: &[usize],
        abs: &[usize],
        props: &[usize],
    ) -> EvdevDeviceCaps {
        let (bustype, vendor, product) = id;
        let mut ev_bits = vec![0u8; 4];
        let mut key_bits = vec![0u8; 96];
        let mut rel_bits = vec![0u8; 4];
        let mut abs_bits = vec![0u8; 8];
        let mut prop_bits = vec![0u8; 4];
        for &e in ev {
            set_bit(&mut ev_bits, e as usize);
        }
        for &k in keys {
            set_bit(&mut key_bits, k);
        }
        for &r in rels {
            set_bit(&mut rel_bits, r);
        }
        for &a in abs {
            set_bit(&mut abs_bits, a);
        }
        for &p in props {
            set_bit(&mut prop_bits, p);
        }
        EvdevDeviceCaps {
            name: name.to_owned(),
            bustype,
            vendor,
            product,
            ev_bits,
            key_bits,
            rel_bits,
            abs_bits,
            prop_bits,
        }
    }

    #[test]
    fn evdev_filter_strictly_excludes_kuku_uinput_virtual_and_non_hid_devices() {
        let kbd_keys: Vec<usize> = (KEY_ESC..=KEY_SPACE).collect();

        // KuKu own virtual input device (both name and 0x1d6b:0x4b55 match).
        let kuku_kbd = make_caps(
            "KuKu Remote Virtual Input",
            (0x03, 0x1d6b, 0x4b55),
            &[EV_KEY, EV_REL],
            &[kbd_keys.as_slice(), &[BTN_LEFT, BTN_RIGHT]].concat(),
            &[REL_X, REL_Y],
            &[],
            &[],
        );
        assert!(!should_grab_evdev_device(&kuku_kbd));

        // Even if renamed, VID:PID 0x1d6b:0x4b55 must be excluded.
        let kuku_kbd_vidpid = make_caps(
            "Generic Renamed Device",
            (0x03, 0x1d6b, 0x4b55),
            &[EV_KEY],
            &kbd_keys,
            &[],
            &[],
            &[],
        );
        assert!(!should_grab_evdev_device(&kuku_kbd_vidpid));

        // KuKu own virtual absolute pointer (both name and 0x1d6b:0x4b56 match).
        let kuku_abs = make_caps(
            "KuKu Remote Absolute Pointer",
            (0x03, 0x1d6b, 0x4b56),
            &[EV_KEY, EV_ABS],
            &[BTN_LEFT, BTN_RIGHT],
            &[],
            &[ABS_X, ABS_Y],
            &[],
        );
        assert!(!should_grab_evdev_device(&kuku_abs));

        // Even if renamed, VID:PID 0x1d6b:0x4b56 must be excluded.
        let kuku_abs_vidpid = make_caps(
            "Other Pointer",
            (0x03, 0x1d6b, 0x4b56),
            &[EV_KEY, EV_ABS],
            &[BTN_LEFT],
            &[],
            &[ABS_X, ABS_Y],
            &[],
        );
        assert!(!should_grab_evdev_device(&kuku_abs_vidpid));

        // Other virtual devices: BUS_VIRTUAL, ydotool, libei, mutter, KWin.
        assert!(!should_grab_evdev_device(&make_caps(
            "Some Virtual Kbd",
            (BUS_VIRTUAL, 0x0001, 0x0001),
            &[EV_KEY],
            &kbd_keys,
            &[],
            &[],
            &[],
        )));
        for vname in [
            "ydotool virtual device",
            "libei input device",
            "mutter virtual keyboard",
            "KWin Virtual Pointer",
        ] {
            assert!(
                !should_grab_evdev_device(&make_caps(
                    vname,
                    (0x03, 0x1234, 0x5678),
                    &[EV_KEY, EV_REL],
                    &[kbd_keys.as_slice(), &[BTN_LEFT]].concat(),
                    &[REL_X, REL_Y],
                    &[],
                    &[],
                )),
                "{vname} must be excluded"
            );
        }

        // Non-HID nodes: power button, sleep button, lid switch, audio jack, video bus, pcspkr, accelerometer.
        assert!(!should_grab_evdev_device(&make_caps(
            "Power Button",
            (0x19, 0, 1),
            &[EV_KEY],
            &[KEY_POWER],
            &[],
            &[],
            &[],
        )));
        assert!(!should_grab_evdev_device(&make_caps(
            "Sleep Button",
            (0x19, 0, 3),
            &[EV_KEY],
            &[KEY_SLEEP],
            &[],
            &[],
            &[],
        )));
        assert!(!should_grab_evdev_device(&make_caps(
            "Lid Switch",
            (0x19, 0, 5),
            &[EV_SW],
            &[],
            &[],
            &[],
            &[],
        )));
        assert!(!should_grab_evdev_device(&make_caps(
            "HDA Intel PCH Headphone",
            (0x00, 0, 0),
            &[EV_SW],
            &[],
            &[],
            &[],
            &[],
        )));
        assert!(!should_grab_evdev_device(&make_caps(
            "Video Bus",
            (0x19, 0, 6),
            &[EV_KEY],
            &[224, 225],
            &[],
            &[],
            &[],
        )));
        assert!(!should_grab_evdev_device(&make_caps(
            "PC Speaker",
            (0x10, 0x1f, 1),
            &[],
            &[],
            &[],
            &[],
            &[],
        )));
        assert!(!should_grab_evdev_device(&make_caps(
            "LIS3LV02DL Accelerometer",
            (0x19, 0, 0),
            &[EV_ABS],
            &[],
            &[],
            &[ABS_X, ABS_Y],
            &[INPUT_PROP_ACCELEROMETER],
        )));
    }

    #[test]
    fn evdev_filter_includes_physical_keyboard_mouse_touchpad_and_touchscreen() {
        let kbd_keys: Vec<usize> = (KEY_ESC..=KEY_SPACE).collect();
        let phys_kbd = make_caps(
            "AT Translated Set 2 keyboard",
            (0x11, 0x0001, 0x0001),
            &[EV_KEY],
            &kbd_keys,
            &[],
            &[],
            &[],
        );
        assert!(should_grab_evdev_device(&phys_kbd));

        let phys_mouse = make_caps(
            "Logitech USB Optical Mouse",
            (0x03, 0x046d, 0xc077),
            &[EV_KEY, EV_REL],
            &[BTN_LEFT, BTN_RIGHT],
            &[REL_X, REL_Y],
            &[],
            &[],
        );
        assert!(should_grab_evdev_device(&phys_mouse));

        let touchpad = make_caps(
            "SYNA32B9:00 06CB:CE78 Touchpad",
            (0x18, 0x06cb, 0xce78),
            &[EV_KEY, EV_ABS],
            &[BTN_LEFT, BTN_TOOL_FINGER],
            &[],
            &[ABS_X, ABS_Y, ABS_MT_POSITION_X, ABS_MT_POSITION_Y],
            &[],
        );
        assert!(should_grab_evdev_device(&touchpad));

        let touchscreen = make_caps(
            "ELAN Touchscreen",
            (0x03, 0x04f3, 0x2a1c),
            &[EV_KEY, EV_ABS],
            &[BTN_TOUCH],
            &[],
            &[ABS_MT_POSITION_X, ABS_MT_POSITION_Y],
            &[],
        );
        assert!(should_grab_evdev_device(&touchscreen));
    }

    #[test]
    fn emergency_hotkey_state_machine_triggers_on_both_chords_only_when_complete() {
        let mut t = EmergencyHotkeyTracker::default();

        // Ctrl+Alt+B without Shift must NOT trigger.
        assert!(!t.on_key(KEY_LEFTCTRL, 1));
        assert!(!t.on_key(KEY_LEFTALT, 1));
        assert!(!t.on_key(KEY_B, 1));
        assert!(!t.on_key(KEY_B, 0));

        // Adding Shift and pressing B triggers Ctrl+Alt+Shift+B.
        assert!(!t.on_key(KEY_RIGHTSHIFT, 1));
        assert!(t.on_key(KEY_B, 1));
        // Autorepeat does not re-trigger.
        assert!(!t.on_key(KEY_B, 2));
        assert!(!t.on_key(KEY_B, 0));
        assert!(!t.on_key(KEY_RIGHTSHIFT, 0));

        // Ctrl+Alt+Delete triggers with right-side modifiers too (release left Alt first).
        assert!(!t.on_key(KEY_LEFTCTRL, 0));
        assert!(!t.on_key(KEY_RIGHTCTRL, 1));
        assert!(!t.on_key(KEY_RIGHTALT, 1));
        assert!(t.on_key(KEY_DELETE, 1));

        // Releasing only Right Alt while Left Alt is still held keeps Alt active.
        assert!(!t.on_key(KEY_DELETE, 0));
        assert!(!t.on_key(KEY_RIGHTALT, 0));
        assert!(t.on_key(KEY_DELETE, 1));

        // Releasing Left Alt as well prevents subsequent Delete from triggering.
        assert!(!t.on_key(KEY_DELETE, 0));
        assert!(!t.on_key(KEY_LEFTALT, 0));
        assert!(!t.on_key(KEY_DELETE, 1));
    }

    #[test]
    fn privacy_lease_tracker_expires_after_ttl_and_renews_cleanly() {
        let mut lease = PrivacyLeaseTracker::new(PRIVACY_LEASE_TTL_MS);
        assert!(!lease.is_active());
        assert!(!lease.is_expired(50_000));
        assert!(!lease.renew(1_000));

        lease.activate(1_000);
        assert!(lease.is_active());
        assert!(!lease.is_expired(10_999));
        assert!(lease.is_expired(11_000));

        assert!(lease.renew(8_000));
        assert!(!lease.is_expired(17_999));
        assert!(lease.is_expired(18_000));

        lease.clear();
        assert!(!lease.is_active());
        assert!(!lease.is_expired(99_999));
    }

    #[test]
    fn black_gamma_ramp_builds_zero_and_nvidia_near_black_fallback() {
        assert!(build_black_gamma_ramp(0, 0).is_empty());
        assert_eq!(build_black_gamma_ramp(4, 0), vec![0, 0, 0, 0]);
        assert_eq!(build_black_gamma_ramp(256, 1), vec![1u16; 256]);
        let err = format_wayland_unsupported_error("non-GNOME compositor");
        assert!(err.starts_with("PRIVACY_BLACKOUT_WAYLAND_UNSUPPORTED:"));
    }

    #[test]
    fn identity_gamma_synthesis_and_flat_black_detection() {
        assert!(!is_flat_black_gamma_ramp(&[], &[], &[]));
        assert!(is_flat_black_gamma_ramp(&[0, 0], &[0, 1], &[1, 1]));
        assert!(!is_flat_black_gamma_ramp(&[0, 2], &[0, 0], &[0, 0]));

        assert!(synthesize_identity_gamma_ramp(0).is_empty());
        assert_eq!(synthesize_identity_gamma_ramp(1), vec![65_535]);
        let ramp3 = synthesize_identity_gamma_ramp(3);
        assert_eq!(ramp3, vec![0, 32_767, 65_535]);
        let ramp256 = synthesize_identity_gamma_ramp(256);
        assert_eq!(ramp256.len(), 256);
        assert_eq!(ramp256[0], 0);
        assert_eq!(ramp256[255], 65_535);
    }

    #[test]
    fn emergency_hotkey_reset_clears_stuck_modifiers_after_syn_dropped() {
        let mut t = EmergencyHotkeyTracker::default();
        assert!(!t.on_key(KEY_LEFTCTRL, 1));
        assert!(!t.on_key(KEY_LEFTALT, 1));
        t.reset();
        assert!(!t.on_key(KEY_DELETE, 1));
        // Fresh chord still triggers after reset.
        assert!(!t.on_key(KEY_LEFTCTRL, 1));
        assert!(!t.on_key(KEY_LEFTALT, 1));
        assert!(t.on_key(KEY_DELETE, 1));
    }

    #[test]
    fn sanitize_and_persist_backlight_backup_only_when_absent() {
        let (br, pwr) = sanitize_backlight_restore_target(
            Some("0".to_owned()),
            Some("4".to_owned()),
            Some(1000),
        );
        assert_eq!(br.as_deref(), Some("500"));
        assert_eq!(pwr.as_deref(), Some("0"));

        let (br_keep, pwr_keep) = sanitize_backlight_restore_target(
            Some("320".to_owned()),
            Some("0".to_owned()),
            Some(1000),
        );
        assert_eq!(br_keep.as_deref(), Some("320"));
        assert_eq!(pwr_keep.as_deref(), Some("0"));

        let tmp = std::env::temp_dir().join(format!(
            "kuku-bl-backup-test-{}-{}.json",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let first = vec![PersistedBacklightEntry {
            dir: "/sys/class/backlight/intel_backlight".to_owned(),
            saved_brightness: Some("750".to_owned()),
            saved_bl_power: Some("0".to_owned()),
        }];
        let second = vec![PersistedBacklightEntry {
            dir: "/sys/class/backlight/intel_backlight".to_owned(),
            saved_brightness: Some("0".to_owned()),
            saved_bl_power: Some("4".to_owned()),
        }];
        assert!(save_backlight_backup_if_absent(&tmp, &first).unwrap());
        // Must NOT overwrite existing backup file.
        assert!(!save_backlight_backup_if_absent(&tmp, &second).unwrap());
        let loaded: Vec<PersistedBacklightEntry> =
            serde_json::from_slice(&fs::read(&tmp).unwrap()).unwrap();
        assert_eq!(loaded, first);
        let _ = fs::remove_file(&tmp);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn mutter_get_resources_zvariant_roundtrip_matches_wire_signature() {
        use std::collections::HashMap;
        use zbus::zvariant::serialized::Context;
        use zbus::zvariant::{Endian, OwnedValue, Type, Value, to_bytes};

        assert_eq!(
            mutter_gamma::MutterResources::SIGNATURE,
            "(ua(uxiiiiiuaua{sv})a(uxiausauaua{sv})a(uxuudu)ii)"
        );

        let mut crtc_props = HashMap::new();
        crtc_props.insert("is-underscanning".to_owned(), OwnedValue::from(false));
        let mut out_props = HashMap::new();
        out_props.insert(
            "display-name".to_owned(),
            OwnedValue::try_from(Value::from("Built-in display")).unwrap(),
        );
        let sample: mutter_gamma::MutterResources = (
            7u32,
            vec![(
                1u32,
                100i64,
                0i32,
                0i32,
                1920i32,
                1080i32,
                0i32,
                0u32,
                vec![0u32],
                crtc_props,
            )],
            vec![(
                2u32,
                200i64,
                0i32,
                vec![0u32],
                "eDP-1".to_owned(),
                vec![1u32],
                vec![],
                out_props,
            )],
            vec![(1u32, 300i64, 1920u32, 1080u32, 60.0f64, 0u32)],
            8192i32,
            8192i32,
        );

        let ctxt = Context::new_dbus(Endian::Little, 0);
        let encoded = to_bytes(ctxt, &sample).expect("encode MutterResources");
        let (decoded, _consumed): (mutter_gamma::MutterResources, usize) =
            encoded.deserialize().expect("decode MutterResources");
        assert_eq!(decoded.0, 7);
        assert_eq!(decoded.1.len(), 1);
        assert_eq!(decoded.1[0].4, 1920);
        assert_eq!(decoded.2[0].4, "eDP-1");
        assert_eq!(decoded.3[0].2, 1920);
        assert_eq!(decoded.4, 8192);
        assert_eq!(decoded.5, 8192);
    }
}
