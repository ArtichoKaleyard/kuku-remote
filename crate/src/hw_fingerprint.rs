//! One-way SHA-256 hardware/device environment fingerprint collection (`hfp1_<48hex>`).
//!
//! Strictly computed in memory (`OnceLock`) without writing extra host files, without popping any
//! subprocess console windows on Windows (uses Win32 Registry APIs directly), and without exposing
//! raw hardware UUIDs or serial numbers over the wire.

use std::sync::RwLock;

use sha2::{Digest, Sha256};

#[derive(Debug, Clone)]
pub struct MachineFingerprint {
    pub hw_fp: String,
    pub hw_summary: String,
}

static CACHED_MACHINE_FP: RwLock<Option<MachineFingerprint>> = RwLock::new(None);

fn truncate_summary(raw: &str, max_chars: usize) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect()
}

#[cfg(target_os = "windows")]
fn collect_os_hw_anchor_and_summary() -> (String, String) {
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        HKEY, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY, REG_EXPAND_SZ, REG_SZ,
        REG_VALUE_TYPE, RegCloseKey, RegOpenKeyExW, RegQueryValueExW,
    };
    use windows::core::PCWSTR;

    struct OwnedHkey(HKEY);
    impl Drop for OwnedHkey {
        fn drop(&mut self) {
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }

    fn to_wide_nul(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn read_reg_str(subkey: &str, value_name: &str) -> Option<String> {
        let sub_w = to_wide_nul(subkey);
        let mut raw_hkey = HKEY::default();
        let rc = unsafe {
            RegOpenKeyExW(
                HKEY_LOCAL_MACHINE,
                PCWSTR(sub_w.as_ptr()),
                None,
                KEY_READ | KEY_WOW64_64KEY,
                &mut raw_hkey,
            )
        };
        if rc != ERROR_SUCCESS {
            return None;
        }
        let hkey = OwnedHkey(raw_hkey);
        let val_w = to_wide_nul(value_name);
        let mut val_type = REG_VALUE_TYPE(0);
        let mut byte_len: u32 = 0;
        let rc1 = unsafe {
            RegQueryValueExW(
                hkey.0,
                PCWSTR(val_w.as_ptr()),
                None,
                Some(&mut val_type),
                None,
                Some(&mut byte_len),
            )
        };
        if rc1 != ERROR_SUCCESS
            || (val_type != REG_SZ && val_type != REG_EXPAND_SZ)
            || byte_len == 0
            || byte_len > 16 * 1024
        {
            return None;
        }
        let mut buf = vec![0u8; byte_len as usize];
        let rc2 = unsafe {
            RegQueryValueExW(
                hkey.0,
                PCWSTR(val_w.as_ptr()),
                None,
                Some(&mut val_type),
                Some(buf.as_mut_ptr()),
                Some(&mut byte_len),
            )
        };
        if rc2 != ERROR_SUCCESS {
            return None;
        }
        let valid_len = (byte_len as usize).min(buf.len());
        let mut wide: Vec<u16> = buf[..valid_len]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        while wide.last() == Some(&0) {
            wide.pop();
        }
        let out = String::from_utf16_lossy(&wide).trim().to_owned();
        if out.is_empty() { None } else { Some(out) }
    }

    let guid = read_reg_str(r"SOFTWARE\Microsoft\Cryptography", "MachineGuid").unwrap_or_default();
    let product = read_reg_str(r"HARDWARE\DESCRIPTION\System\BIOS", "SystemProductName")
        .unwrap_or_default();
    let board =
        read_reg_str(r"HARDWARE\DESCRIPTION\System\BIOS", "BaseBoardProduct").unwrap_or_default();
    let vendor =
        read_reg_str(r"HARDWARE\DESCRIPTION\System\BIOS", "BIOSVendor").unwrap_or_default();
    let cpu = read_reg_str(
        r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
        "ProcessorNameString",
    )
    .unwrap_or_default();
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(0);

    let anchor_parts: Vec<&str> = [guid.as_str(), product.as_str(), board.as_str(), vendor.as_str()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
    let anchor = anchor_parts.join("|");

    let mut sum_parts = Vec::new();
    if !product.is_empty() {
        sum_parts.push(product);
    } else if !board.is_empty() {
        sum_parts.push(board);
    }
    if !cpu.is_empty() {
        sum_parts.push(cpu);
    }
    if cores > 0 {
        sum_parts.push(format!("{cores}C"));
    }
    let summary = if sum_parts.is_empty() {
        "Windows".to_owned()
    } else {
        truncate_summary(&sum_parts.join(" · "), 120)
    };
    (anchor, summary)
}

#[cfg(target_os = "macos")]
fn collect_os_hw_anchor_and_summary() -> (String, String) {
    fn extract_ioreg_prop(text: &str, key: &str) -> Option<String> {
        let needle = format!("\"{key}\"");
        for line in text.lines() {
            if let Some(pos) = line.find(&needle)
                && let Some((_, rest)) = line[pos + needle.len()..].split_once('=')
                && let Some(q1) = rest.find('"')
                && let Some(q2) = rest[q1 + 1..].find('"')
            {
                let v = rest[q1 + 1..q1 + 1 + q2].trim();
                if !v.is_empty() {
                    return Some(v.to_owned());
                }
            }
        }
        None
    }

    fn read_sysctl(key: &str) -> Option<String> {
        let out = std::process::Command::new("/usr/sbin/sysctl")
            .args(["-n", key])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        if s.is_empty() { None } else { Some(s) }
    }

    let ioreg_txt = std::process::Command::new("/usr/sbin/ioreg")
        .args(["-rd1", "-c", "IOPlatformExpertDevice"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();

    let platform_uuid = extract_ioreg_prop(&ioreg_txt, "IOPlatformUUID").unwrap_or_default();
    let platform_serial =
        extract_ioreg_prop(&ioreg_txt, "IOPlatformSerialNumber").unwrap_or_default();
    let model = read_sysctl("hw.model").unwrap_or_default();
    let cpu = read_sysctl("machdep.cpu.brand_string").unwrap_or_default();
    let mem_gb = read_sysctl("hw.memsize")
        .and_then(|s| s.parse::<u64>().ok())
        .map(|b| (b / (1024 * 1024 * 1024)).max(1))
        .unwrap_or(0);
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(0);

    let anchor_parts: Vec<&str> = [
        platform_uuid.as_str(),
        platform_serial.as_str(),
        model.as_str(),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    let anchor = anchor_parts.join("|");

    let mut sum_parts = Vec::new();
    if !model.is_empty() {
        sum_parts.push(model);
    }
    if !cpu.is_empty() {
        sum_parts.push(cpu);
    }
    if cores > 0 {
        sum_parts.push(format!("{cores}C"));
    }
    if mem_gb > 0 {
        sum_parts.push(format!("{mem_gb}G"));
    }
    let summary = if sum_parts.is_empty() {
        "macOS".to_owned()
    } else {
        truncate_summary(&sum_parts.join(" · "), 120)
    };
    (anchor, summary)
}

#[cfg(target_os = "linux")]
fn collect_os_hw_anchor_and_summary() -> (String, String) {
    fn read_trimmed(path: &str) -> Option<String> {
        let s = std::fs::read_to_string(path).ok()?;
        let t = s.trim();
        if t.is_empty() { None } else { Some(t.to_owned()) }
    }

    let machine_id = read_trimmed("/etc/machine-id")
        .or_else(|| read_trimmed("/var/lib/dbus/machine-id"))
        .unwrap_or_default();
    let product_uuid = read_trimmed("/sys/class/dmi/id/product_uuid").unwrap_or_default();
    let product_name = read_trimmed("/sys/class/dmi/id/product_name").unwrap_or_default();
    let board_name = read_trimmed("/sys/class/dmi/id/board_name").unwrap_or_default();

    let cpu_info = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let cpu_model = cpu_info
        .lines()
        .find_map(|line| {
            let (k, v) = line.split_once(':')?;
            let kl = k.trim();
            if kl == "model name" || kl == "Hardware" || kl == "Processor" {
                let val = v.trim();
                if !val.is_empty() {
                    return Some(val.to_owned());
                }
            }
            None
        })
        .unwrap_or_default();
    let mem_gb = std::fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|s| {
            s.lines().find_map(|line| {
                let rest = line.strip_prefix("MemTotal:")?.trim();
                let kb = rest.split_whitespace().next()?.parse::<u64>().ok()?;
                Some((kb / (1024 * 1024)).max(1))
            })
        })
        .unwrap_or(0);
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(0);

    let anchor_parts: Vec<&str> = [
        machine_id.as_str(),
        product_uuid.as_str(),
        board_name.as_str(),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    let anchor = anchor_parts.join("|");

    let mut sum_parts = Vec::new();
    if !product_name.is_empty() {
        sum_parts.push(product_name);
    } else if !board_name.is_empty() {
        sum_parts.push(board_name);
    }
    if !cpu_model.is_empty() {
        sum_parts.push(cpu_model);
    }
    if cores > 0 {
        sum_parts.push(format!("{cores}C"));
    }
    if mem_gb > 0 {
        sum_parts.push(format!("{mem_gb}G"));
    }
    let summary = if sum_parts.is_empty() {
        "Linux".to_owned()
    } else {
        truncate_summary(&sum_parts.join(" · "), 120)
    };
    (anchor, summary)
}

#[cfg(target_os = "android")]
fn collect_os_hw_anchor_and_summary() -> (String, String) {
    let dir = crate::portable::resolve_remote_data_dir();
    let mut candidates = vec![
        dir.join(crate::session_pop::SESSION_HW_ATTEST_FILENAME),
        dir.join("files").join(crate::session_pop::SESSION_HW_ATTEST_FILENAME),
    ];
    if dir.file_name().is_some_and(|n| n == "files")
        && let Some(parent) = dir.parent()
    {
        candidates.push(parent.join(crate::session_pop::SESSION_HW_ATTEST_FILENAME));
    }
    let attest_json = candidates.into_iter().find_map(|path| {
        std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .filter(|v| {
                v.get("android_id")
                    .and_then(|x| x.as_str())
                    .is_some_and(|s| !s.trim().is_empty())
            })
    });
    let android_id = attest_json
        .as_ref()
        .and_then(|v| v.get("android_id").and_then(|x| x.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
        .to_owned();
    let model = attest_json
        .as_ref()
        .and_then(|v| v.get("device_model").and_then(|x| x.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
        .to_owned();
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(0);
    let mem_gb = std::fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|s| {
            s.lines().find_map(|line| {
                let rest = line.strip_prefix("MemTotal:")?.trim();
                let kb = rest.split_whitespace().next()?.parse::<u64>().ok()?;
                Some((kb / (1024 * 1024)).max(1))
            })
        })
        .unwrap_or(0);

    let anchor_parts: Vec<&str> = [android_id.as_str(), model.as_str()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
    let anchor = anchor_parts.join("|");
    let mut sum_parts = Vec::new();
    if !model.is_empty() {
        sum_parts.push(model);
    } else {
        sum_parts.push("Android".to_owned());
    }
    if cores > 0 {
        sum_parts.push(format!("{cores}C"));
    }
    if mem_gb > 0 {
        sum_parts.push(format!("{mem_gb}G"));
    }
    (anchor, truncate_summary(&sum_parts.join(" · "), 120))
}

#[cfg(not(any(
    target_os = "windows",
    target_os = "macos",
    target_os = "linux",
    target_os = "android"
)))]
fn collect_os_hw_anchor_and_summary() -> (String, String) {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(0);
    let summary = if cores > 0 {
        format!("{}/{} · {cores}C", std::env::consts::OS, std::env::consts::ARCH)
    } else {
        format!("{}/{}", std::env::consts::OS, std::env::consts::ARCH)
    };
    (String::new(), truncate_summary(&summary, 120))
}

fn compute_machine_fingerprint() -> MachineFingerprint {
    let (anchor, hw_summary) = collect_os_hw_anchor_and_summary();
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let hw_fp = if !anchor.trim().is_empty() {
        let mut h = Sha256::new();
        h.update(format!("kuku-hw-fp-v1:{os}:{arch}:{anchor}").as_bytes());
        let dig = h.finalize();
        format!("hfp1_{}", &kuku_proto::hex_encode(&dig)[..48])
    } else {
        let jkt = crate::session_pop::current_device_session_jkt();
        let mut h = Sha256::new();
        h.update(format!("kuku-hw-fp-soft-v1:{os}:{arch}:{jkt}").as_bytes());
        let dig = h.finalize();
        format!("hfp1s_{}", &kuku_proto::hex_encode(&dig)[..48])
    };
    MachineFingerprint { hw_fp, hw_summary }
}

fn get_or_refresh_machine_fp() -> MachineFingerprint {
    if let Ok(guard) = CACHED_MACHINE_FP.read()
        && let Some(ref fp) = *guard
        && (!cfg!(target_os = "android") || fp.hw_fp.starts_with("hfp1_"))
    {
        return fp.clone();
    }
    let fresh = compute_machine_fingerprint();
    if let Ok(mut guard) = CACHED_MACHINE_FP.write() {
        *guard = Some(fresh.clone());
    }
    fresh
}

/// Returns the cached one-way hardware fingerprint (`hfp1_<48hex>` or `hfp1s_<48hex>`).
pub fn current_machine_hw_fp() -> String {
    get_or_refresh_machine_fp().hw_fp
}

/// Returns a concise, privacy-safe hardware descriptor string (`<= 120` chars).
pub fn current_machine_hw_summary() -> String {
    get_or_refresh_machine_fp().hw_summary
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn machine_hw_fp_is_deterministic_and_hex_formatted() {
        let fp1 = current_machine_hw_fp();
        let fp2 = current_machine_hw_fp();
        assert_eq!(fp1, fp2);
        assert!(
            fp1.starts_with("hfp1_") || fp1.starts_with("hfp1s_"),
            "unexpected prefix: {fp1}"
        );
        assert!((53..=54).contains(&fp1.len()), "unexpected len: {}", fp1.len());
        assert!(
            fp1.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_'),
            "non-safe chars in {fp1}"
        );
        let summary = current_machine_hw_summary();
        assert!(!summary.is_empty() && summary.chars().count() <= 120);
    }
}
