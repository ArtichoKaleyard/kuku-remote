//! Zero-Tauri cross-platform `KuKu Remote` data directory resolution & ChaCha20-Poly1305 AEAD
//! bookmark/PIN vault (`docs/11` §9.2–9.3), shared identically between the desktop/mobile GUI
//! (`kuku-remote-app`) and the official `kuku` CLI (`kuku-cli`).

use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use rand::RngCore;
use serde::{Deserialize, Serialize};

use crate::{is_sealed_secret_at_rest, open_secret_at_rest, seal_secret_at_rest, zeroize_bytes};

const MASTER_KEY_FILE: &str = ".host_pin_master.key";
const MIGRATE_LOCK_FILE: &str = ".migrate.lock";
const MCP_POLICY_FILE: &str = "mcp_policy.json";
const NETWORK_PROXY_FILE: &str = "network_proxy.json";

fn default_policy_true() -> bool {
    true
}

/// Machine-local MCP gateway & human emergency-pause policy persisted at `<data_dir>/mcp_policy.json` (`0600`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedMcpLocalPolicy {
    #[serde(default = "default_policy_true")]
    pub gateway_enabled: bool,
    #[serde(default = "default_policy_true")]
    pub allow_agent_operate: bool,
    #[serde(default)]
    pub global_paused: bool,
}

impl Default for PersistedMcpLocalPolicy {
    fn default() -> Self {
        Self {
            gateway_enabled: true,
            allow_agent_operate: true,
            global_paused: false,
        }
    }
}

/// Loads `<data_dir>/mcp_policy.json`, falling back to safe defaults when absent or unreadable.
pub fn load_mcp_local_policy(data_dir: &Path) -> PersistedMcpLocalPolicy {
    if data_dir.as_os_str().is_empty() {
        return PersistedMcpLocalPolicy::default();
    }
    fs::read_to_string(data_dir.join(MCP_POLICY_FILE))
        .ok()
        .and_then(|s| serde_json::from_str::<PersistedMcpLocalPolicy>(&s).ok())
        .unwrap_or_default()
}

/// Atomically persists `<data_dir>/mcp_policy.json` with `0600` owner-only permissions.
pub fn save_mcp_local_policy(
    data_dir: &Path,
    policy: &PersistedMcpLocalPolicy,
) -> Result<(), String> {
    if data_dir.as_os_str().is_empty() {
        return Err("MCP policy data_dir is unavailable".into());
    }
    let json = serde_json::to_string_pretty(policy)
        .map_err(|e| format!("failed to serialize mcp_policy.json: {e}"))?;
    atomic_write_string(&data_dir.join(MCP_POLICY_FILE), &json)
}

/// Reads at most the trailing `128 KiB` of `<data_dir>/mcp_audit.jsonl` via `SeekFrom::End`
/// and returns up to `limit` (`1..=200`) most-recent JSON records in reverse chronological order.
pub fn read_mcp_audit_tail(data_dir: &Path, limit: usize) -> Vec<serde_json::Value> {
    if data_dir.as_os_str().is_empty() {
        return Vec::new();
    }
    let max_lines = limit.clamp(1, 200);
    let path = data_dir.join("mcp_audit.jsonl");
    let Ok(mut file) = fs::File::open(&path) else {
        return Vec::new();
    };
    let Ok(file_len) = file.metadata().map(|m| m.len()) else {
        return Vec::new();
    };
    if file_len == 0 {
        return Vec::new();
    }
    const MAX_TAIL_BYTES: u64 = 128 * 1024;
    let seeked_mid_file = file_len > MAX_TAIL_BYTES;
    if seeked_mid_file {
        let offset = file_len - MAX_TAIL_BYTES;
        if file.seek(SeekFrom::End(-(MAX_TAIL_BYTES as i64))).is_err()
            && file.seek(SeekFrom::Start(offset)).is_err()
        {
            return Vec::new();
        }
    }
    let mut buf = Vec::with_capacity(file_len.min(MAX_TAIL_BYTES) as usize);
    if (&mut file).take(MAX_TAIL_BYTES).read_to_end(&mut buf).is_err() {
        return Vec::new();
    }
    let slice = if seeked_mid_file {
        match buf.iter().position(|&b| b == b'\n') {
            Some(pos) => &buf[pos + 1..],
            None => return Vec::new(),
        }
    } else {
        &buf[..]
    };
    let raw = String::from_utf8_lossy(slice);
    let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..]
        .iter()
        .rev()
        .map(|line| {
            serde_json::from_str::<serde_json::Value>(line)
                .unwrap_or_else(|_| serde_json::json!({ "raw": line }))
        })
        .collect()
}

/// Saved host connection bookmark stored in `<remote_data_dir>/hosts.json` with AEAD-sealed PIN.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedHostBookmark {
    pub host_id: String,
    pub host_name: String,
    pub addr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub security_pin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_identity_pubkey_hex: Option<String>,
}

/// Resolves the canonical `KuKu Remote` local data directory across macOS, Windows, and Linux:
/// 1. `KUKU_REMOTE_DATA_DIR` environment override (if non-empty)
/// 2. macOS: `$HOME/Library/Application Support/com.kukuvm.remote`
/// 3. Windows: `%APPDATA%\KuKuRemote` (fallback `%LOCALAPPDATA%\KuKuRemote` -> `%USERPROFILE%\KuKuRemote`)
/// 4. Linux / Unix: `$HOME/.config/kuku-remote`
pub fn resolve_remote_data_dir() -> PathBuf {
    if let Some(override_dir) = std::env::var_os("KUKU_REMOTE_DATA_DIR") {
        let p = PathBuf::from(override_dir);
        if !p.as_os_str().is_empty() {
            let _ = fs::create_dir_all(&p);
            return p;
        }
    }
    let base = if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA")
            .or_else(|| std::env::var_os("LOCALAPPDATA"))
            .or_else(|| std::env::var_os("USERPROFILE"))
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
    } else {
        std::env::var_os("HOME")
            .or_else(|| std::env::var_os("APPDATA"))
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
    };
    let dir = if cfg!(target_os = "macos") {
        base.join("Library/Application Support/com.kukuvm.remote")
    } else if cfg!(target_os = "windows") {
        base.join("KuKuRemote")
    } else {
        base.join(".config/kuku-remote")
    };
    let _ = fs::create_dir_all(&dir);
    dir
}

fn master_key_path(data_dir: &Path) -> PathBuf {
    data_dir.join(MASTER_KEY_FILE)
}

#[cfg(unix)]
fn set_owner_only_perms(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn set_owner_only_perms(_path: &Path) {}

/// Writes `bytes` atomically to `path` via a sibling temp file + rename, applying `0600` on Unix.
pub fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create parent directory {}: {e}", parent.display()))?;
    }
    let tmp_name = format!(
        ".{}.tmp.{}.{}",
        path.file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("kuku_vault"),
        std::process::id(),
        rand::rng().next_u64()
    );
    let tmp_path = path.with_file_name(tmp_name);

    #[cfg(unix)]
    let mut file = {
        use std::os::unix::fs::OpenOptionsExt;
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp_path)
            .map_err(|e| format!("failed to create temp file {}: {e}", tmp_path.display()))?
    };

    #[cfg(not(unix))]
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .map_err(|e| format!("failed to create temp file {}: {e}", tmp_path.display()))?;

    if let Err(e) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to write temp file {}: {e}", tmp_path.display()));
    }
    drop(file);
    set_owner_only_perms(&tmp_path);

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(path);
        if let Err(e2) = fs::rename(&tmp_path, path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("failed to replace {}: {e} / {e2}", path.display()));
        }
    }
    set_owner_only_perms(path);
    Ok(())
}

/// Writes UTF-8 JSON/text atomically to `path`.
pub fn atomic_write_string(path: &Path, content: &str) -> Result<(), String> {
    atomic_write_bytes(path, content.as_bytes())
}

fn try_read_existing_master_key(path: &Path) -> Option<[u8; 32]> {
    let mut raw = fs::read(path).ok()?;
    if raw.len() == 32 {
        let mut key = [0u8; 32];
        key.copy_from_slice(&raw);
        zeroize_bytes(&mut raw);
        set_owner_only_perms(path);
        return Some(key);
    }
    let parsed = if let Ok(text) = std::str::from_utf8(&raw)
        && let Ok(mut decoded) = kuku_proto::hex_decode_vec(text.trim())
    {
        let key_opt = if decoded.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&decoded);
            set_owner_only_perms(path);
            Some(key)
        } else {
            None
        };
        zeroize_bytes(&mut decoded);
        key_opt
    } else {
        None
    };
    zeroize_bytes(&mut raw);
    parsed
}

/// Loads `<data_dir>/.host_pin_master.key` or creates a fresh 32-byte key with `0600` permissions,
/// serialized under `.migrate.lock` with a re-read check so concurrent processes never clobber it.
pub fn load_or_create_master_key(data_dir: &Path) -> Result<[u8; 32], String> {
    let _ = fs::create_dir_all(data_dir);
    let path = master_key_path(data_dir);
    if let Some(key) = try_read_existing_master_key(&path) {
        return Ok(key);
    }

    with_migrate_lock(data_dir, || {
        if let Some(key) = try_read_existing_master_key(&path) {
            return Ok(key);
        }
        let mut key = [0u8; 32];
        rand::rng().fill_bytes(&mut key);
        if let Err(e) = atomic_write_bytes(&path, &key) {
            zeroize_bytes(&mut key);
            return Err(e);
        }
        Ok(key)
    })
}

/// Seals `pin` into `"enc:v1:<hex_nonce>:<hex_ct>"` using the machine-local master key.
pub fn seal_pin(data_dir: &Path, pin: &str) -> Result<String, String> {
    let trimmed = pin.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if is_sealed_secret_at_rest(trimmed) {
        return Ok(trimmed.to_owned());
    }
    let mut key = load_or_create_master_key(data_dir)?;
    let res = seal_secret_at_rest(&key, trimmed);
    zeroize_bytes(&mut key);
    res
}

/// Opens a stored PIN value. Returns `(plaintext, was_cleartext)`.
pub fn open_pin(data_dir: &Path, stored: &str) -> Result<(String, bool), String> {
    let trimmed = stored.trim();
    if trimmed.is_empty() {
        return Ok((String::new(), false));
    }
    if !is_sealed_secret_at_rest(trimmed) {
        return Ok((trimmed.to_owned(), true));
    }
    let mut key = load_or_create_master_key(data_dir)?;
    let res = open_secret_at_rest(&key, trimmed);
    zeroize_bytes(&mut key);
    res.map(|plain| (plain, false))
}

struct MigrateLockGuard {
    path: PathBuf,
}

impl Drop for MigrateLockGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

/// Runs `f` while holding `<data_dir>/.migrate.lock` (stale locks older than 30s are cleared).
pub fn with_migrate_lock<F, R>(data_dir: &Path, f: F) -> R
where
    F: FnOnce() -> R,
{
    let _ = fs::create_dir_all(data_dir);
    let lock_path = data_dir.join(MIGRATE_LOCK_FILE);
    let mut guard: Option<MigrateLockGuard> = None;

    for attempt in 0..20 {
        #[cfg(unix)]
        let open_res = {
            use std::os::unix::fs::OpenOptionsExt;
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&lock_path)
        };
        #[cfg(not(unix))]
        let open_res = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path);

        match open_res {
            Ok(mut f_lock) => {
                let _ = writeln!(f_lock, "pid={}", std::process::id());
                set_owner_only_perms(&lock_path);
                guard = Some(MigrateLockGuard {
                    path: lock_path.clone(),
                });
                break;
            }
            Err(_) => {
                if let Ok(meta) = fs::metadata(&lock_path)
                    && let Ok(modified) = meta.modified()
                    && SystemTime::now()
                        .duration_since(modified)
                        .unwrap_or_default()
                        > Duration::from_secs(30)
                {
                    let _ = fs::remove_file(&lock_path);
                    continue;
                }
                if attempt < 19 {
                    std::thread::sleep(Duration::from_millis(15));
                }
            }
        }
    }

    let result = f();
    drop(guard);
    result
}

/// Loads and unseals `<data_dir>/hosts.json`, migrating any legacy cleartext PINs atomically.
pub fn load_saved_host_bookmarks(data_dir: &Path) -> Vec<SavedHostBookmark> {
    let mut list: Vec<SavedHostBookmark> = fs::read_to_string(data_dir.join("hosts.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut needs_migration = false;
    for bm in &mut list {
        if let Some(raw_pin) = bm.security_pin.as_deref() {
            let trimmed = raw_pin.trim();
            if trimmed.is_empty() {
                bm.security_pin = None;
                continue;
            }
            match open_pin(data_dir, trimmed) {
                Ok((plain, was_cleartext)) => {
                    if was_cleartext {
                        needs_migration = true;
                    }
                    bm.security_pin = if plain.is_empty() { None } else { Some(plain) };
                }
                Err(err) => {
                    tracing::warn!(
                        host_id = %bm.host_id,
                        error = %err,
                        "failed to decrypt saved host PIN; clearing unreadable entry"
                    );
                    bm.security_pin = None;
                }
            }
        }
    }
    if needs_migration {
        let snapshot = list.clone();
        with_migrate_lock(data_dir, || {
            save_saved_host_bookmarks(data_dir, &snapshot);
        });
    }
    list
}

/// Seals all non-empty PINs and writes `<data_dir>/hosts.json` atomically.
pub fn save_saved_host_bookmarks(data_dir: &Path, list: &[SavedHostBookmark]) {
    let sealed_list: Vec<SavedHostBookmark> = list
        .iter()
        .cloned()
        .map(|mut bm| {
            if let Some(raw_pin) = bm.security_pin.as_deref() {
                let trimmed = raw_pin.trim();
                if trimmed.is_empty() {
                    bm.security_pin = None;
                } else if let Ok(sealed) = seal_pin(data_dir, trimmed) {
                    bm.security_pin = Some(sealed);
                }
            }
            bm
        })
        .collect();
    if let Ok(json) = serde_json::to_string_pretty(&sealed_list) {
        let _ = atomic_write_string(&data_dir.join("hosts.json"), &json);
    }
}

/// Loads `<data_dir>/network_proxy.json`, transparently unsealing any AEAD-protected
/// `customUrl` in memory (and auto-migrating plaintext entries on disk).
pub fn load_network_proxy_settings(
    data_dir: &Path,
) -> crate::system_proxy::NetworkProxySettings {
    if data_dir.as_os_str().is_empty() {
        return crate::system_proxy::NetworkProxySettings::default();
    }
    let Ok(raw) = fs::read_to_string(data_dir.join(NETWORK_PROXY_FILE)) else {
        return crate::system_proxy::NetworkProxySettings::default();
    };
    let Ok(mut parsed) =
        serde_json::from_str::<crate::system_proxy::NetworkProxySettings>(&raw)
    else {
        return crate::system_proxy::NetworkProxySettings::default();
    };

    let trimmed = parsed.custom_url.trim().to_owned();
    if trimmed.is_empty() {
        parsed.custom_url.clear();
        return parsed;
    }

    match open_pin(data_dir, &trimmed) {
        Ok((plain, was_cleartext)) => {
            parsed.custom_url = plain;
            if was_cleartext {
                let snapshot = parsed.clone();
                with_migrate_lock(data_dir, || {
                    let _ = save_network_proxy_settings(data_dir, &snapshot);
                });
            }
        }
        Err(err) => {
            tracing::warn!(
                error = %err,
                "failed to decrypt saved custom network proxy URL; clearing unreadable entry"
            );
            parsed.custom_url.clear();
        }
    }
    parsed
}

/// Seals any non-empty `customUrl` via ChaCha20-Poly1305 AEAD (`enc:v1:...`) and atomically
/// persists `<data_dir>/network_proxy.json` with `0600` owner-only permissions on Unix.
pub fn save_network_proxy_settings(
    data_dir: &Path,
    settings: &crate::system_proxy::NetworkProxySettings,
) -> Result<(), String> {
    if data_dir.as_os_str().is_empty() {
        return Err("network proxy data_dir is unavailable".into());
    }
    let mut to_store = settings.clone();
    let trimmed = to_store.custom_url.trim().to_owned();
    if trimmed.is_empty() {
        to_store.custom_url.clear();
    } else {
        to_store.custom_url = seal_pin(data_dir, &trimmed)?;
    }
    let json = serde_json::to_string_pretty(&to_store)
        .map_err(|e| format!("failed to serialize network_proxy.json: {e}"))?;
    atomic_write_string(&data_dir.join(NETWORK_PROXY_FILE), &json)
}

#[cfg(test)]
mod network_proxy_vault_tests {
    use super::*;
    use crate::system_proxy::{NetworkProxyMode, NetworkProxySettings};

    #[test]
    fn network_proxy_settings_seals_custom_url_at_rest_and_migrates_plaintext() {
        let dir = std::env::temp_dir().join(format!(
            "kuku-vault-proxy-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();

        // Missing file returns defaults.
        assert_eq!(
            load_network_proxy_settings(&dir),
            NetworkProxySettings::default()
        );

        let settings = NetworkProxySettings {
            mode: NetworkProxyMode::Custom,
            custom_url: "http://alice:TopSecretPass@127.0.0.1:7890".into(),
            control_plane_only: true,
            bypass_hosts: "localhost,*.internal".into(),
        };
        save_network_proxy_settings(&dir, &settings).unwrap();

        let raw_on_disk = fs::read_to_string(dir.join(NETWORK_PROXY_FILE)).unwrap();
        assert!(
            raw_on_disk.contains("enc:v1:"),
            "customUrl must be AEAD-sealed on disk"
        );
        assert!(
            !raw_on_disk.contains("TopSecretPass"),
            "proxy password must NEVER be stored in cleartext"
        );

        let loaded = load_network_proxy_settings(&dir);
        assert_eq!(loaded, settings);

        // Plaintext migration: writing raw plaintext JSON is accepted on load and sealed on disk.
        let plain_json = r#"{"mode":"custom","customUrl":"http://bob:Plain123@127.0.0.1:8888","controlPlaneOnly":false,"bypassHosts":""}"#;
        fs::write(dir.join(NETWORK_PROXY_FILE), plain_json).unwrap();
        let migrated = load_network_proxy_settings(&dir);
        assert_eq!(migrated.mode, NetworkProxyMode::Custom);
        assert_eq!(migrated.custom_url, "http://bob:Plain123@127.0.0.1:8888");
        assert!(!migrated.control_plane_only);

        let migrated_on_disk = fs::read_to_string(dir.join(NETWORK_PROXY_FILE)).unwrap();
        assert!(migrated_on_disk.contains("enc:v1:"));
        assert!(!migrated_on_disk.contains("Plain123"));

        let _ = fs::remove_dir_all(&dir);
    }
}
