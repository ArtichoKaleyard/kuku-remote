//! Cross-platform background keep-awake / anti-sleep manager for `KuKu Remote`.
//!
//! - **macOS**: spawns `/usr/bin/caffeinate -i -s -w <pid>` (auto-exits if the app crashes) +
//!   sets `KEEP_AWAKE_FORCED` for `IOPMAssertion` / App Nap keep-awake. Optional session-only
//!   closed-lid mode elevates once via `osascript` to run `pmset -a disablesleep 1` alongside a
//!   detached watchdog that automatically restores `pmset -a disablesleep 0` within 2s after
//!   sentinel deletion or process exit. `prevent_lid_sleep` is NEVER persisted across restarts.
//! - **Windows**: sets `KEEP_AWAKE_FORCED` and reapplies `SetThreadExecutionState` /
//!   `PowerSetRequest` (`ES_SYSTEM_REQUIRED`) on the immortal `kuku-win-power` worker thread.
//! - **Linux**: spawns `systemd-inhibit --what=idle:sleep:handle-lid-switch` (with automatic
//!   fallback to `--what=idle:sleep` if the session denies lid-switch inhibition).

use std::fs;
use std::path::{Path, PathBuf};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::sync::atomic::AtomicU64;
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

pub const KEEP_AWAKE_CONFIG_FILE: &str = "keep_awake.json";
pub const KEEP_AWAKE_LID_SENTINEL_FILE: &str = "keep_awake_lid.active";

static KEEP_AWAKE_FORCED: AtomicBool = AtomicBool::new(false);
static KEEP_AWAKE_ENABLED: AtomicBool = AtomicBool::new(false);
static KEEP_AWAKE_LID_ACTIVE: AtomicBool = AtomicBool::new(false);
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux", test))]
static KEEP_AWAKE_TEMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
static KEEP_AWAKE_TRANSITION_LOCK: Mutex<()> = Mutex::new(());
#[cfg(target_os = "macos")]
static KEEP_AWAKE_LID_AUTH_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
#[cfg(any(target_os = "macos", target_os = "windows"))]
static LAST_HOST_POWER_ARGS: AtomicU64 = AtomicU64::new(0);

#[cfg(any(target_os = "macos", target_os = "linux"))]
static KEEP_AWAKE_CHILD: Mutex<Option<std::process::Child>> = Mutex::new(None);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeepAwakeStatus {
    pub supported: bool,
    pub enabled: bool,
    pub active: bool,
    pub prevent_lid_sleep: bool,
    pub lid_sleep_supported: bool,
    pub platform: String,
    pub method: String,
    pub detail: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct KeepAwakeConfig {
    #[serde(default)]
    enabled: bool,
}

/// Returns `true` when the user has explicitly enabled background keep-awake.
pub fn is_keep_awake_forced() -> bool {
    KEEP_AWAKE_FORCED.load(Ordering::Acquire)
}

/// Records the most recent `(listening, active_controllers)` host power assertion arguments so
/// toggling keep-awake reapplies the exact effective state without dropping active host assertions.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn record_host_power_args(listening: bool, active_controllers: usize) {
    let packed =
        ((u64::from(listening)) << 32) | ((active_controllers.min(u32::MAX as usize)) as u64);
    LAST_HOST_POWER_ARGS.store(packed, Ordering::Release);
}

fn config_path(data_dir: &Path) -> PathBuf {
    data_dir.join(KEEP_AWAKE_CONFIG_FILE)
}

fn sentinel_path(data_dir: &Path) -> PathBuf {
    data_dir.join(KEEP_AWAKE_LID_SENTINEL_FILE)
}

fn load_config(data_dir: &Path) -> KeepAwakeConfig {
    let path = config_path(data_dir);
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<KeepAwakeConfig>(&raw).ok())
        .unwrap_or_default()
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux", test))]
fn save_config(data_dir: &Path, cfg: &KeepAwakeConfig) -> Result<(), String> {
    if kuku_remote::portable::is_read_only_portable() {
        return Ok(());
    }
    fs::create_dir_all(data_dir)
        .map_err(|e| format!("failed to create data directory {}: {e}", data_dir.display()))?;
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("failed to serialize keep-awake config: {e}"))?;
    let target = config_path(data_dir);
    let seq = KEEP_AWAKE_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = data_dir.join(format!(
        "{KEEP_AWAKE_CONFIG_FILE}.tmp.{}.{seq}",
        std::process::id()
    ));
    fs::write(&tmp, json)
        .map_err(|e| format!("failed to write temp keep-awake config {}: {e}", tmp.display()))?;
    if let Err(e) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "failed to replace keep-awake config {}: {e}",
            target.display()
        ));
    }
    Ok(())
}

/// Parses read-only `pmset -g` output and returns `true` when `SleepDisabled` is `1`.
pub fn parse_pmset_sleep_disabled(output: &str) -> bool {
    for line in output.lines() {
        let mut parts = line.split_whitespace();
        if let Some(key) = parts.next()
            && key.eq_ignore_ascii_case("SleepDisabled")
        {
            return parts.next() == Some("1");
        }
    }
    false
}

#[cfg(any(target_os = "macos", test))]
fn shell_single_quote(raw: &str) -> String {
    format!("'{}'", raw.replace('\'', "'\\''"))
}

#[cfg(any(target_os = "macos", test))]
fn build_macos_lid_sleep_shell_cmd(pid: u32, sentinel: &Path, token: &str) -> String {
    let q_sentinel = shell_single_quote(&sentinel.to_string_lossy());
    let q_token = shell_single_quote(token);
    let inner = format!(
        "while /bin/kill -0 {pid} 2>/dev/null && [ -f {q_sentinel} ] && [ \"$(/bin/cat {q_sentinel} 2>/dev/null)\" = {q_token} ]; do /bin/sleep 2; done; if [ ! -f {q_sentinel} ] || [ \"$(/bin/cat {q_sentinel} 2>/dev/null)\" = {q_token} ]; then /usr/bin/pmset -a disablesleep 0; fi"
    );
    let q_inner = shell_single_quote(&inner);
    format!(
        "/usr/bin/pmset -a disablesleep 1 && ( /bin/sh -c {q_inner} </dev/null >/dev/null 2>&1 & )"
    )
}

#[cfg(target_os = "macos")]
fn run_macos_admin_shell(shell_cmd: &str) -> Result<(), String> {
    let escaped = shell_cmd.replace('\\', "\\\\").replace('"', "\\\"");
    let script = format!("do shell script \"{escaped}\" with administrator privileges");
    let out = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", &script])
        .output()
        .map_err(|e| format!("无法调用 macOS 管理员授权组件: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_owned();
        if stderr.contains("-128") || stderr.to_ascii_lowercase().contains("canceled") {
            Err("已取消管理员密码授权".to_owned())
        } else if stderr.is_empty() {
            Err("管理员权限执行失败".to_owned())
        } else {
            Err(format!("管理员权限执行失败: {stderr}"))
        }
    }
}

#[cfg(target_os = "macos")]
fn read_pmset_sleep_disabled_live() -> bool {
    if cfg!(test) {
        return false;
    }
    std::process::Command::new("/usr/bin/pmset")
        .arg("-g")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| parse_pmset_sleep_disabled(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or(false)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn is_child_alive() -> bool {
    let Ok(mut guard) = KEEP_AWAKE_CHILD.lock() else {
        return false;
    };
    if let Some(child) = guard.as_mut() {
        match child.try_wait() {
            Ok(None) => true,
            Ok(Some(_)) | Err(_) => {
                *guard = None;
                false
            }
        }
    } else {
        false
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn stop_child() {
    let child_opt = KEEP_AWAKE_CHILD.lock().ok().and_then(|mut g| g.take());
    if let Some(mut child) = child_opt {
        #[cfg(target_os = "linux")]
        {
            let pid = child.id() as libc::pid_t;
            if pid > 0 {
                unsafe {
                    libc::kill(pid, libc::SIGTERM);
                }
            }
            for _ in 0..15 {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => std::thread::sleep(std::time::Duration::from_millis(10)),
                    Err(_) => break,
                }
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(target_os = "macos")]
fn start_macos_caffeinate() -> Result<(), String> {
    if cfg!(test) || is_child_alive() {
        return Ok(());
    }
    let pid = std::process::id().to_string();
    let child = std::process::Command::new("/usr/bin/caffeinate")
        .args(["-i", "-s", "-w", &pid])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("failed to spawn /usr/bin/caffeinate: {e}"))?;
    if let Ok(mut guard) = KEEP_AWAKE_CHILD.lock()
        && let Some(mut prev) = guard.replace(child)
    {
        let _ = prev.kill();
        let _ = prev.wait();
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn enable_macos_lid_sleep(data_dir: &Path) -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    if KEEP_AWAKE_LID_AUTH_IN_FLIGHT
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("正在等待上一项合盖保活管理员授权，请稍候".to_owned());
    }
    struct AuthFlagReset;
    impl Drop for AuthFlagReset {
        fn drop(&mut self) {
            KEEP_AWAKE_LID_AUTH_IN_FLIGHT.store(false, Ordering::Release);
        }
    }
    let _auth_guard = AuthFlagReset;

    fs::create_dir_all(data_dir)
        .map_err(|e| format!("failed to create data directory {}: {e}", data_dir.display()))?;
    let sentinel = sentinel_path(data_dir);
    let pid = std::process::id();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = KEEP_AWAKE_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let token = format!("pid={pid};ts={nanos};seq={seq}");
    fs::write(&sentinel, &token)
        .map_err(|e| format!("failed to write lid-sleep sentinel {}: {e}", sentinel.display()))?;
    let shell_cmd = build_macos_lid_sleep_shell_cmd(pid, &sentinel, &token);
    if let Err(err) = run_macos_admin_shell(&shell_cmd) {
        let cur = fs::read_to_string(&sentinel).ok();
        if cur.as_deref() == Some(token.as_str()) {
            let _ = fs::remove_file(&sentinel);
            KEEP_AWAKE_LID_ACTIVE.store(false, Ordering::Release);
        }
        return Err(err);
    }
    KEEP_AWAKE_LID_ACTIVE.store(true, Ordering::Release);
    Ok(())
}

#[cfg(target_os = "macos")]
fn disable_macos_lid_sleep(data_dir: &Path) {
    let _ = fs::remove_file(sentinel_path(data_dir));
    KEEP_AWAKE_LID_ACTIVE.store(false, Ordering::Release);
}

#[cfg(target_os = "linux")]
fn spawn_linux_inhibit_mode(what: &str) -> Result<std::process::Child, String> {
    let mut child = std::process::Command::new("systemd-inhibit")
        .args([
            &format!("--what={what}"),
            "--who=KuKu Remote",
            "--why=KuKu Remote background keep-awake",
            "--mode=block",
            "sleep",
            "infinity",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("failed to spawn systemd-inhibit ({what}): {e}"))?;
    std::thread::sleep(std::time::Duration::from_millis(50));
    match child.try_wait() {
        Ok(None) => Ok(child),
        Ok(Some(status)) => Err(format!("systemd-inhibit ({what}) exited immediately: {status}")),
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(format!("failed to probe systemd-inhibit ({what}): {e}"))
        }
    }
}

#[cfg(target_os = "linux")]
fn start_linux_inhibit(allow_lid_switch: bool) -> Result<bool, String> {
    if cfg!(test) {
        return Ok(allow_lid_switch);
    }
    if is_child_alive() {
        let already_lid = KEEP_AWAKE_LID_ACTIVE.load(Ordering::Acquire);
        if already_lid == allow_lid_switch {
            return Ok(already_lid);
        }
        stop_child();
    }
    let (child, lid_active) = if allow_lid_switch {
        match spawn_linux_inhibit_mode("idle:sleep:handle-lid-switch") {
            Ok(c) => (c, true),
            Err(_) => {
                let c = spawn_linux_inhibit_mode("idle:sleep")?;
                (c, false)
            }
        }
    } else {
        let c = spawn_linux_inhibit_mode("idle:sleep")?;
        (c, false)
    };
    if let Ok(mut guard) = KEEP_AWAKE_CHILD.lock()
        && let Some(mut prev) = guard.replace(child)
    {
        let _ = prev.kill();
        let _ = prev.wait();
    }
    KEEP_AWAKE_LID_ACTIVE.store(lid_active, Ordering::Release);
    Ok(lid_active)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn reapply_platform_power_assertion() {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let packed = LAST_HOST_POWER_ARGS.load(Ordering::Acquire);
        let listening = (packed >> 32) != 0;
        let active = (packed & 0xFFFF_FFFF) as usize;
        crate::desktop_host::sync_host_power_keepawake(listening, active);
    }
}

fn current_platform_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        std::env::consts::OS
    }
}

/// Returns the current live keep-awake status.
pub fn get_status(data_dir: &Path) -> KeepAwakeStatus {
    #[cfg_attr(
        not(any(target_os = "macos", target_os = "windows", target_os = "linux")),
        allow(unused_variables)
    )]
    let enabled = if kuku_remote::portable::is_read_only_portable() {
        KEEP_AWAKE_ENABLED.load(Ordering::Acquire)
    } else {
        load_config(data_dir).enabled
    };
    let platform = current_platform_name().to_owned();

    #[cfg(target_os = "macos")]
    {
        let child_alive = is_child_alive();
        let forced = is_keep_awake_forced();
        let sentinel_present = sentinel_path(data_dir).is_file();
        let prevent_lid_sleep = sentinel_present && read_pmset_sleep_disabled_live();
        let active = child_alive || forced || prevent_lid_sleep;
        let method = if prevent_lid_sleep {
            "caffeinate+pmset_disablesleep"
        } else if child_alive || forced {
            "caffeinate"
        } else {
            "idle"
        };
        let detail = if prevent_lid_sleep {
            "caffeinate active with session closed-lid sleep disabled".to_owned()
        } else if child_alive {
            "caffeinate preventing idle and system sleep".to_owned()
        } else if forced {
            "IOPMAssertion keep-awake active".to_owned()
        } else if sentinel_present {
            "closed-lid sleep sentinel present; awaiting pmset state".to_owned()
        } else {
            String::new()
        };
        KeepAwakeStatus {
            supported: true,
            enabled,
            active,
            prevent_lid_sleep,
            lid_sleep_supported: true,
            platform,
            method: method.to_owned(),
            detail,
        }
    }

    #[cfg(target_os = "windows")]
    {
        let active = is_keep_awake_forced();
        let method = if active {
            "win32_power_request"
        } else {
            "idle"
        };
        let detail = if active {
            "SetThreadExecutionState / PowerSetRequest (ES_SYSTEM_REQUIRED) active".to_owned()
        } else {
            String::new()
        };
        KeepAwakeStatus {
            supported: true,
            enabled,
            active,
            prevent_lid_sleep: false,
            lid_sleep_supported: false,
            platform,
            method: method.to_owned(),
            detail,
        }
    }

    #[cfg(target_os = "linux")]
    {
        let child_alive = is_child_alive();
        let lid_active = child_alive && KEEP_AWAKE_LID_ACTIVE.load(Ordering::Acquire);
        let method = if child_alive {
            "systemd_inhibit"
        } else {
            "idle"
        };
        let detail = if lid_active {
            "systemd-inhibit blocking idle, sleep, and lid switch".to_owned()
        } else if child_alive {
            "systemd-inhibit blocking idle and sleep".to_owned()
        } else {
            String::new()
        };
        KeepAwakeStatus {
            supported: true,
            enabled,
            active: child_alive,
            prevent_lid_sleep: lid_active,
            lid_sleep_supported: true,
            platform,
            method: method.to_owned(),
            detail,
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        KeepAwakeStatus {
            supported: false,
            enabled: false,
            active: false,
            prevent_lid_sleep: false,
            lid_sleep_supported: false,
            platform,
            method: "idle".to_owned(),
            detail: "unsupported platform".to_owned(),
        }
    }
}

/// Restores persisted standard keep-awake preference on desktop startup and removes any stale
/// `keep_awake_lid.active` sentinel left over from an abnormal exit.
pub fn restore_from_disk(data_dir: &Path) {
    let _ = fs::remove_file(sentinel_path(data_dir));
    KEEP_AWAKE_LID_ACTIVE.store(false, Ordering::Release);
    let cfg = load_config(data_dir);
    KEEP_AWAKE_ENABLED.store(cfg.enabled, Ordering::Release);

    if cfg.enabled {
        KEEP_AWAKE_FORCED.store(true, Ordering::Release);
        #[cfg(target_os = "macos")]
        {
            if let Err(err) = start_macos_caffeinate() {
                kuku_proto::record_diag(
                    kuku_proto::DiagLevel::Warn,
                    "power.keep_awake",
                    &format!("failed to restore macOS caffeinate: {err}"),
                );
            }
            reapply_platform_power_assertion();
        }
        #[cfg(target_os = "windows")]
        {
            reapply_platform_power_assertion();
        }
        #[cfg(target_os = "linux")]
        {
            if let Err(err) = start_linux_inhibit(true) {
                kuku_proto::record_diag(
                    kuku_proto::DiagLevel::Warn,
                    "power.keep_awake",
                    &format!("failed to restore Linux systemd-inhibit: {err}"),
                );
            }
        }
    } else {
        KEEP_AWAKE_FORCED.store(false, Ordering::Release);
    }
}

/// Cleanly disables keep-awake during process shutdown: deletes the closed-lid sentinel so the
/// watchdog restores `pmset -a disablesleep 0` within 2s, clears `KEEP_AWAKE_FORCED`, and kills &
/// reaps any spawned helper process.
pub fn shutdown(data_dir: &Path) {
    let _ = fs::remove_file(sentinel_path(data_dir));
    KEEP_AWAKE_LID_ACTIVE.store(false, Ordering::Release);
    KEEP_AWAKE_FORCED.store(false, Ordering::Release);

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    stop_child();

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    reapply_platform_power_assertion();
}

/// Updates standard keep-awake (`enabled`, persisted) and optional closed-lid sleep prevention
/// (`prevent_lid_sleep`, session-only on macOS, never persisted).
pub fn set_preferences(
    data_dir: &Path,
    enabled: Option<bool>,
    prevent_lid_sleep: Option<bool>,
) -> Result<KeepAwakeStatus, String> {
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (enabled, prevent_lid_sleep);
        Ok(get_status(data_dir))
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        // On macOS, run interactive `osascript` admin authorization outside the transition lock.
        #[cfg(target_os = "macos")]
        let mut lid_enabled_this_call = false;
        #[cfg(target_os = "macos")]
        if prevent_lid_sleep == Some(true) {
            enable_macos_lid_sleep(data_dir)?;
            lid_enabled_this_call = true;
        }

        let _transition_guard = KEEP_AWAKE_TRANSITION_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let prev_enabled = if kuku_remote::portable::is_read_only_portable() {
            KEEP_AWAKE_ENABLED.load(Ordering::Acquire)
        } else {
            load_config(data_dir).enabled
        };
        let next_enabled = match (enabled, prevent_lid_sleep) {
            (_, Some(true)) => true,
            (Some(val), _) => val,
            (None, _) => prev_enabled,
        };

        #[cfg(target_os = "windows")]
        {
            if prevent_lid_sleep == Some(true) {
                return Err("closed-lid sleep prevention is not supported on Windows".to_owned());
            }
            save_config(data_dir, &KeepAwakeConfig { enabled: next_enabled })?;
            KEEP_AWAKE_ENABLED.store(next_enabled, Ordering::Release);
            KEEP_AWAKE_FORCED.store(next_enabled, Ordering::Release);
            reapply_platform_power_assertion();
            Ok(get_status(data_dir))
        }

        #[cfg(target_os = "macos")]
        {
            if prevent_lid_sleep == Some(false) {
                disable_macos_lid_sleep(data_dir);
            }

            if next_enabled {
                let res = (|| -> Result<(), String> {
                    start_macos_caffeinate()?;
                    save_config(data_dir, &KeepAwakeConfig { enabled: true })?;
                    Ok(())
                })();
                if let Err(err) = res {
                    if lid_enabled_this_call {
                        disable_macos_lid_sleep(data_dir);
                    }
                    return Err(err);
                }
                KEEP_AWAKE_ENABLED.store(true, Ordering::Release);
                KEEP_AWAKE_FORCED.store(true, Ordering::Release);
                reapply_platform_power_assertion();
            } else {
                disable_macos_lid_sleep(data_dir);
                save_config(data_dir, &KeepAwakeConfig { enabled: false })?;
                KEEP_AWAKE_ENABLED.store(false, Ordering::Release);
                KEEP_AWAKE_FORCED.store(false, Ordering::Release);
                stop_child();
                reapply_platform_power_assertion();
            }
            Ok(get_status(data_dir))
        }

        #[cfg(target_os = "linux")]
        {
            let want_lid = match prevent_lid_sleep {
                Some(v) => v,
                None => KEEP_AWAKE_LID_ACTIVE.load(Ordering::Acquire),
            };
            if next_enabled {
                let lid_active = start_linux_inhibit(want_lid)?;
                save_config(data_dir, &KeepAwakeConfig { enabled: true })?;
                KEEP_AWAKE_ENABLED.store(true, Ordering::Release);
                KEEP_AWAKE_FORCED.store(true, Ordering::Release);
                if prevent_lid_sleep == Some(true) && !lid_active {
                    return Err(
                        "systemd-inhibit denied handle-lid-switch; fell back to idle:sleep".to_owned(),
                    );
                }
            } else {
                save_config(data_dir, &KeepAwakeConfig { enabled: false })?;
                KEEP_AWAKE_ENABLED.store(false, Ordering::Release);
                KEEP_AWAKE_FORCED.store(false, Ordering::Release);
                KEEP_AWAKE_LID_ACTIVE.store(false, Ordering::Release);
                stop_child();
            }
            Ok(get_status(data_dir))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_test_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "kuku-keep-awake-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn default_status_is_disabled() {
        let dir = unique_test_dir("default");
        let cfg = load_config(&dir);
        assert!(!cfg.enabled);
        let status = get_status(&dir);
        assert!(!status.enabled);
        assert!(!status.prevent_lid_sleep);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn config_persistence_round_trip_never_persists_lid_sleep() {
        let dir = unique_test_dir("persist");
        save_config(&dir, &KeepAwakeConfig { enabled: true }).unwrap();
        let raw = fs::read_to_string(config_path(&dir)).unwrap();
        assert!(raw.contains("\"enabled\": true"));
        assert!(!raw.contains("prevent_lid_sleep"));
        assert!(load_config(&dir).enabled);

        save_config(&dir, &KeepAwakeConfig { enabled: false }).unwrap();
        assert!(!load_config(&dir).enabled);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_pmset_sleep_disabled_handles_formats() {
        let sample_on = "\
System-wide power settings:
 SleepDisabled\t\t1
Currently in use:
 standby              1
 Sleep On Power Button 1
";
        assert!(parse_pmset_sleep_disabled(sample_on));

        let sample_off = "\
System-wide power settings:
 SleepDisabled\t\t0
Currently in use:
 sleep                1
";
        assert!(!parse_pmset_sleep_disabled(sample_off));
        assert!(!parse_pmset_sleep_disabled("SleepDisabledReason 1\n"));
        assert!(!parse_pmset_sleep_disabled(""));
        assert!(parse_pmset_sleep_disabled("  SleepDisabled   1  \n"));
    }

    #[test]
    fn build_macos_lid_sleep_shell_cmd_escapes_spaces_and_quotes() {
        let path = Path::new("/Users/O'Brien/Application Support/KuKu Remote/keep_awake_lid.active");
        let cmd = build_macos_lid_sleep_shell_cmd(4242, path, "pid=4242;ts=1;seq=1");
        assert!(cmd.starts_with("/usr/bin/pmset -a disablesleep 1 && ( /bin/sh -c '"));
        assert!(cmd.contains("4242"));
        assert!(cmd.contains("pid=4242;ts=1;seq=1"));
        assert!(cmd.contains("/usr/bin/pmset -a disablesleep 0"));
        assert!(cmd.ends_with("</dev/null >/dev/null 2>&1 & )"));
        assert!(cmd.contains("O"));
        assert!(cmd.contains("Brien"));
    }

    #[test]
    fn shutdown_and_restore_remove_lid_sentinel_and_clear_forced() {
        let dir = unique_test_dir("sentinel");
        let sentinel = sentinel_path(&dir);
        fs::write(&sentinel, "pid=123\n").unwrap();
        KEEP_AWAKE_FORCED.store(true, Ordering::Release);
        KEEP_AWAKE_LID_ACTIVE.store(true, Ordering::Release);

        shutdown(&dir);
        assert!(!sentinel.exists());
        assert!(!is_keep_awake_forced());
        assert!(!KEEP_AWAKE_LID_ACTIVE.load(Ordering::Acquire));

        fs::write(&sentinel, "stale=1\n").unwrap();
        save_config(&dir, &KeepAwakeConfig { enabled: false }).unwrap();
        restore_from_disk(&dir);
        assert!(!sentinel.exists());
        assert!(!is_keep_awake_forced());

        let _ = fs::remove_dir_all(&dir);
    }
}
