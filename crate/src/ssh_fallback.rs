//! Per-device SSH fallback terminal configuration, local AEAD at-rest vault persistence
//! (`device_ssh_fallbacks.json`, `0600`, `enc:v1:*`), and Plane B E2EE sync payload types.
//!
//! Zero `russh` dependency so all targets (including `kuku-remote-lite` and `kuku-remote-agent`)
//! can share the exact data model and `VaultSyncDocument` wire format.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::vault::{atomic_write_string, open_pin, seal_pin, with_migrate_lock};
use crate::{now_epoch_ms, zeroize_string};

pub const DEVICE_SSH_FALLBACKS_FILE: &str = "device_ssh_fallbacks.json";

const MAX_HOST_LEN: usize = 255;
const MAX_USERNAME_LEN: usize = 128;
const MAX_PASSWORD_LEN: usize = 4096;
const MAX_PRIVATE_KEY_LEN: usize = 64 * 1024;
const MAX_STARTUP_CMD_LEN: usize = 2048;

fn default_ssh_port() -> u16 {
    22
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SshFallbackAuthKind {
    #[default]
    Password,
    PrivateKey,
}

/// Full per-device SSH fallback configuration stored encrypted at rest locally
/// (`device_ssh_fallbacks.json` via `enc:v1:*`) or inside the zero-knowledge Plane B
/// `VaultSyncDocument` encrypted with `SyncDEK`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceSshFallbackConfig {
    pub device_id: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub auto_fallback: bool,
    #[serde(default)]
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub auth_kind: SshFallbackAuthKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private_key_pem: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private_key_passphrase: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_key_fingerprint_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub startup_command: Option<String>,
    #[serde(default)]
    pub updated_at_ms: u64,
}

impl Default for DeviceSshFallbackConfig {
    fn default() -> Self {
        Self {
            device_id: String::new(),
            enabled: false,
            auto_fallback: false,
            host: String::new(),
            port: default_ssh_port(),
            username: String::new(),
            auth_kind: SshFallbackAuthKind::Password,
            password: None,
            private_key_pem: None,
            private_key_passphrase: None,
            host_key_fingerprint_sha256: None,
            startup_command: None,
            updated_at_ms: 0,
        }
    }
}

/// Non-secret summary returned to the frontend JS layer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceSshFallbackPublicSummary {
    pub device_id: String,
    pub enabled: bool,
    pub auto_fallback: bool,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_kind: SshFallbackAuthKind,
    pub has_password: bool,
    pub has_private_key: bool,
    pub has_private_key_passphrase: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_key_fingerprint_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub startup_command: Option<String>,
    pub updated_at_ms: u64,
    /// `"local"` | `"cloud_e2ee"`
    pub storage_scope: String,
}

/// Save/update payload received from the UI or CLI.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DeviceSshFallbackSaveInput {
    pub device_id: String,
    pub enabled: bool,
    #[serde(default)]
    pub auto_fallback: bool,
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub auth_kind: SshFallbackAuthKind,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub clear_password: bool,
    #[serde(default)]
    pub private_key_pem: Option<String>,
    #[serde(default)]
    pub clear_private_key: bool,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub clear_private_key_passphrase: bool,
    #[serde(default)]
    pub host_key_fingerprint_sha256: Option<String>,
    #[serde(default)]
    pub clear_host_key_fingerprint: bool,
    #[serde(default)]
    pub startup_command: Option<String>,
    #[serde(default)]
    pub sync_passphrase: Option<String>,
}

/// Safe non-secret result returned after testing an SSH fallback connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshTestConnectionResult {
    pub ok: bool,
    pub rtt_ms: u64,
    pub host_key_fingerprint_sha256: String,
    pub host_key_algorithm: String,
}

impl Drop for DeviceSshFallbackConfig {
    fn drop(&mut self) {
        self.zeroize_secrets();
    }
}

fn non_empty_trimmed(opt: Option<&str>) -> Option<String> {
    opt.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn non_empty_key_pem(opt: Option<&str>) -> Option<String> {
    opt.map(|s| s.replace("\r\n", "\n").replace('\r', "\n"))
        .map(|s| {
            s.trim_matches(|c: char| c == '\n' || c == ' ' || c == '\t')
                .to_owned()
        })
        .filter(|s| !s.is_empty())
}

impl DeviceSshFallbackConfig {
    /// Scrubs all secret credentials from memory and clears their `Option` slots.
    pub fn zeroize_secrets(&mut self) {
        if let Some(ref mut pw) = self.password {
            zeroize_string(pw);
        }
        self.password = None;
        if let Some(ref mut key) = self.private_key_pem {
            zeroize_string(key);
        }
        self.private_key_pem = None;
        if let Some(ref mut pass) = self.private_key_passphrase {
            zeroize_string(pass);
        }
        self.private_key_passphrase = None;
    }

    /// Normalizes whitespace on non-secret fields.
    pub fn normalize(&mut self) {
        self.device_id = self.device_id.trim().to_owned();
        self.host = self.host.trim().to_owned();
        self.username = self.username.trim().to_owned();
        if self.port == 0 {
            self.port = default_ssh_port();
        }
        self.host_key_fingerprint_sha256 =
            non_empty_trimmed(self.host_key_fingerprint_sha256.as_deref());
        self.startup_command = non_empty_trimmed(self.startup_command.as_deref());
        self.password = self.password.take().filter(|s| !s.is_empty());
        self.private_key_pem = non_empty_key_pem(self.private_key_pem.as_deref());
        self.private_key_passphrase = self
            .private_key_passphrase
            .take()
            .filter(|s| !s.is_empty());
    }

    /// Validates configuration invariants before persisting or connecting.
    pub fn validate(&self) -> Result<(), String> {
        let did = self.device_id.trim();
        if did.is_empty() || did.len() > 160 {
            return Err("SSH_CONFIG_INVALID: invalid device_id".into());
        }
        let host = self.host.trim();
        if host.is_empty() || host.len() > MAX_HOST_LEN {
            return Err("SSH_CONFIG_INVALID: SSH host cannot be empty".into());
        }
        if host
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '@' || c == '/')
        {
            return Err("SSH_CONFIG_INVALID: SSH host contains invalid characters".into());
        }
        if self.port == 0 {
            return Err("SSH_CONFIG_INVALID: SSH port must be between 1 and 65535".into());
        }
        let user = self.username.trim();
        if user.is_empty() || user.len() > MAX_USERNAME_LEN {
            return Err("SSH_CONFIG_INVALID: SSH username cannot be empty".into());
        }
        if user.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err("SSH_CONFIG_INVALID: SSH username contains invalid characters".into());
        }
        if let Some(ref pw) = self.password
            && pw.len() > MAX_PASSWORD_LEN
        {
            return Err("SSH_CONFIG_INVALID: SSH password exceeds length limit".into());
        }
        if let Some(ref pem) = self.private_key_pem
            && pem.len() > MAX_PRIVATE_KEY_LEN
        {
            return Err("SSH_CONFIG_INVALID: SSH private key exceeds 64 KiB limit".into());
        }
        if let Some(ref pass) = self.private_key_passphrase
            && pass.len() > MAX_PASSWORD_LEN
        {
            return Err("SSH_CONFIG_INVALID: SSH key passphrase exceeds length limit".into());
        }
        if let Some(ref cmd) = self.startup_command
            && cmd.len() > MAX_STARTUP_CMD_LEN
        {
            return Err("SSH_CONFIG_INVALID: startup command exceeds length limit".into());
        }
        if self.enabled {
            match self.auth_kind {
                SshFallbackAuthKind::Password => {
                    if self.password.as_deref().is_none_or(str::is_empty) {
                        return Err("SSH_CONFIG_INVALID: password authentication requires a password".into());
                    }
                }
                SshFallbackAuthKind::PrivateKey => {
                    if self.private_key_pem.as_deref().is_none_or(|s| s.trim().is_empty()) {
                        return Err("SSH_CONFIG_INVALID: private key authentication requires a PEM/OpenSSH key".into());
                    }
                }
            }
        }
        Ok(())
    }

    /// Converts this config into a UI-safe summary that never contains raw secrets.
    pub fn to_public_summary(&self, storage_scope: &str) -> DeviceSshFallbackPublicSummary {
        DeviceSshFallbackPublicSummary {
            device_id: self.device_id.clone(),
            enabled: self.enabled,
            auto_fallback: self.auto_fallback,
            host: self.host.clone(),
            port: self.port,
            username: self.username.clone(),
            auth_kind: self.auth_kind,
            has_password: self.password.as_deref().is_some_and(|s| !s.is_empty()),
            has_private_key: self
                .private_key_pem
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty()),
            has_private_key_passphrase: self
                .private_key_passphrase
                .as_deref()
                .is_some_and(|s| !s.is_empty()),
            host_key_fingerprint_sha256: self.host_key_fingerprint_sha256.clone(),
            startup_command: self.startup_command.clone(),
            updated_at_ms: self.updated_at_ms,
            storage_scope: storage_scope.to_owned(),
        }
    }

    /// Merges a UI save request into an optional existing configuration, preserving existing
    /// secrets whenever omitted unless explicitly cleared via `clear_*`.
    pub fn from_save_input(
        existing: Option<&Self>,
        input: &DeviceSshFallbackSaveInput,
        now_ms: u64,
    ) -> Result<Self, String> {
        let mut next = Self {
            device_id: input.device_id.trim().to_owned(),
            enabled: input.enabled,
            auto_fallback: input.auto_fallback,
            host: input.host.trim().to_owned(),
            port: if input.port == 0 {
                default_ssh_port()
            } else {
                input.port
            },
            username: input.username.trim().to_owned(),
            auth_kind: input.auth_kind,
            password: if input.clear_password {
                None
            } else if let Some(ref pw) = input.password
                && !pw.is_empty()
            {
                Some(pw.clone())
            } else {
                existing.and_then(|e| e.password.clone())
            },
            private_key_pem: if input.clear_private_key {
                None
            } else if let Some(pem) = non_empty_key_pem(input.private_key_pem.as_deref()) {
                Some(pem)
            } else {
                existing.and_then(|e| e.private_key_pem.clone())
            },
            private_key_passphrase: if input.clear_private_key_passphrase {
                None
            } else if let Some(ref pass) = input.private_key_passphrase
                && !pass.is_empty()
            {
                Some(pass.clone())
            } else {
                existing.and_then(|e| e.private_key_passphrase.clone())
            },
            host_key_fingerprint_sha256: if input.clear_host_key_fingerprint {
                None
            } else if let Some(fp) = non_empty_trimmed(input.host_key_fingerprint_sha256.as_deref()) {
                Some(fp)
            } else {
                existing.and_then(|e| e.host_key_fingerprint_sha256.clone())
            },
            startup_command: non_empty_trimmed(input.startup_command.as_deref()),
            updated_at_ms: if now_ms > 0 { now_ms } else { now_epoch_ms() },
        };
        next.normalize();
        next.validate()?;
        Ok(next)
    }
}

fn seal_opt_secret(data_dir: &Path, opt: &mut Option<String>) -> Result<(), String> {
    if let Some(raw) = opt.take() {
        if raw.is_empty() {
            *opt = None;
            return Ok(());
        }
        let sealed = seal_pin(data_dir, &raw)?;
        let mut copy = raw;
        zeroize_string(&mut copy);
        *opt = Some(sealed);
    }
    Ok(())
}

fn open_opt_secret(data_dir: &Path, opt: &mut Option<String>) -> Result<bool, String> {
    let mut was_clear = false;
    if let Some(stored) = opt.take() {
        if stored.is_empty() {
            *opt = None;
            return Ok(false);
        }
        let (plain, clear) = open_pin(data_dir, &stored)?;
        was_clear = clear;
        *opt = if plain.is_empty() { None } else { Some(plain) };
    }
    Ok(was_clear)
}

/// Loads local per-device SSH fallback configurations from `<data_dir>/device_ssh_fallbacks.json`.
/// Decrypts `enc:v1:*` secrets in memory and transparently migrates legacy cleartext secrets to
/// `enc:v1:*` on disk. Returns an empty map in portable mode (portable uses `vault.enc`).
pub fn load_local_ssh_fallbacks(data_dir: &Path) -> BTreeMap<String, DeviceSshFallbackConfig> {
    if crate::portable::is_portable_mode() || data_dir.as_os_str().is_empty() {
        return BTreeMap::new();
    }
    let path = data_dir.join(DEVICE_SSH_FALLBACKS_FILE);
    let Ok(raw) = fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    let Ok(stored) = serde_json::from_str::<BTreeMap<String, DeviceSshFallbackConfig>>(&raw)
    else {
        return BTreeMap::new();
    };

    let mut needs_migration = false;
    let mut out = BTreeMap::new();
    for (key, mut cfg) in stored {
        let did = if cfg.device_id.trim().is_empty() {
            key.trim().to_owned()
        } else {
            cfg.device_id.trim().to_owned()
        };
        if did.is_empty() {
            cfg.zeroize_secrets();
            continue;
        }
        cfg.device_id = did.clone();
        let mut ok = true;
        for secret in [
            &mut cfg.password,
            &mut cfg.private_key_pem,
            &mut cfg.private_key_passphrase,
        ] {
            match open_opt_secret(data_dir, secret) {
                Ok(was_clear) => {
                    if was_clear {
                        needs_migration = true;
                    }
                }
                Err(_) => {
                    *secret = None;
                    ok = false;
                }
            }
        }
        if !ok {
            cfg.enabled = false;
        }
        cfg.normalize();
        out.insert(did, cfg);
    }

    if needs_migration && !crate::portable::is_read_only_portable() {
        let snapshot = out.clone();
        let _ = with_migrate_lock(data_dir, || save_local_ssh_fallbacks_unlocked(data_dir, &snapshot));
    }

    out
}

fn save_local_ssh_fallbacks_unlocked(
    data_dir: &Path,
    configs: &BTreeMap<String, DeviceSshFallbackConfig>,
) -> Result<(), String> {
    let mut sealed_map: BTreeMap<String, DeviceSshFallbackConfig> = BTreeMap::new();
    for (did, cfg) in configs {
        let mut copy = cfg.clone();
        copy.device_id = did.trim().to_owned();
        copy.normalize();
        if let Err(e) = seal_opt_secret(data_dir, &mut copy.password)
            .and_then(|()| seal_opt_secret(data_dir, &mut copy.private_key_pem))
            .and_then(|()| seal_opt_secret(data_dir, &mut copy.private_key_passphrase))
        {
            copy.zeroize_secrets();
            for item in sealed_map.values_mut() {
                item.zeroize_secrets();
            }
            return Err(e);
        }
        sealed_map.insert(copy.device_id.clone(), copy);
    }

    let json_res = serde_json::to_string_pretty(&sealed_map)
        .map_err(|e| format!("failed to serialize device_ssh_fallbacks.json: {e}"));
    for item in sealed_map.values_mut() {
        item.zeroize_secrets();
    }
    let json = json_res?;
    atomic_write_string(&data_dir.join(DEVICE_SSH_FALLBACKS_FILE), &json)
}

/// Atomically persists per-device SSH fallback configs to `<data_dir>/device_ssh_fallbacks.json`
/// with `0600` permissions and all secrets sealed via `enc:v1:*`. No-op in portable mode.
pub fn save_local_ssh_fallbacks(
    data_dir: &Path,
    configs: &BTreeMap<String, DeviceSshFallbackConfig>,
) -> Result<(), String> {
    if crate::portable::is_portable_mode() || data_dir.as_os_str().is_empty() {
        return Ok(());
    }
    with_migrate_lock(data_dir, || save_local_ssh_fallbacks_unlocked(data_dir, configs))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::RngCore;

    fn unique_test_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kuku-ssh-fallback-{tag}-{}-{}",
            std::process::id(),
            rand::rng().next_u64()
        ));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn local_vault_seals_secrets_and_migrates_legacy_cleartext() {
        let dir = unique_test_dir("vault");
        let mut map = BTreeMap::new();
        map.insert(
            "dev-linux-1".into(),
            DeviceSshFallbackConfig {
                device_id: "dev-linux-1".into(),
                enabled: true,
                auto_fallback: true,
                host: "10.0.0.15".into(),
                port: 2222,
                username: "ops".into(),
                auth_kind: SshFallbackAuthKind::Password,
                password: Some("SuperSecretSshPw!".into()),
                private_key_pem: Some(
                    concat!(
                        "-----BEGIN OPENSSH ",
                        "PRIVATE KEY-----\nabc\n-----END OPENSSH ",
                        "PRIVATE KEY-----"
                    )
                    .into(),
                ),
                private_key_passphrase: Some("KeyPass123!".into()),
                host_key_fingerprint_sha256: Some("SHA256:abcdef123456".into()),
                startup_command: Some("tmux attach || tmux".into()),
                updated_at_ms: 1000,
            },
        );
        save_local_ssh_fallbacks(&dir, &map).expect("save sealed ssh fallbacks");

        let on_disk = fs::read_to_string(dir.join(DEVICE_SSH_FALLBACKS_FILE)).unwrap();
        assert!(!on_disk.contains("SuperSecretSshPw!"));
        assert!(!on_disk.contains(concat!("BEGIN OPENSSH ", "PRIVATE KEY")));
        assert!(!on_disk.contains("KeyPass123!"));
        assert!(on_disk.contains("enc:v1:"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join(DEVICE_SSH_FALLBACKS_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let loaded = load_local_ssh_fallbacks(&dir);
        let cfg = loaded.get("dev-linux-1").expect("loaded cfg");
        assert_eq!(cfg.password.as_deref(), Some("SuperSecretSshPw!"));
        assert_eq!(cfg.private_key_passphrase.as_deref(), Some("KeyPass123!"));
        assert!(cfg.private_key_pem.as_deref().unwrap().contains("OPENSSH PRIVATE KEY"));
        let summary = cfg.to_public_summary("local");
        assert!(summary.has_password);
        assert!(summary.has_private_key);
        assert!(summary.has_private_key_passphrase);
        let summary_json = serde_json::to_string(&summary).unwrap();
        assert!(!summary_json.contains("SuperSecretSshPw!"));
        assert!(!summary_json.contains("KeyPass123!"));

        // Simulate legacy cleartext file and verify transparent migration
        let cleartext_json = serde_json::to_string_pretty(&map).unwrap();
        fs::write(dir.join(DEVICE_SSH_FALLBACKS_FILE), cleartext_json).unwrap();
        let migrated = load_local_ssh_fallbacks(&dir);
        assert_eq!(
            migrated.get("dev-linux-1").unwrap().password.as_deref(),
            Some("SuperSecretSshPw!")
        );
        let after_disk = fs::read_to_string(dir.join(DEVICE_SSH_FALLBACKS_FILE)).unwrap();
        assert!(!after_disk.contains("SuperSecretSshPw!"));
        assert!(after_disk.contains("enc:v1:"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn from_save_input_preserves_or_clears_secrets_and_validates() {
        let existing = DeviceSshFallbackConfig {
            device_id: "dev-1".into(),
            enabled: true,
            auto_fallback: false,
            host: "192.168.1.20".into(),
            port: 22,
            username: "root".into(),
            auth_kind: SshFallbackAuthKind::Password,
            password: Some("old-pw".into()),
            private_key_pem: None,
            private_key_passphrase: None,
            host_key_fingerprint_sha256: Some("SHA256:old".into()),
            startup_command: None,
            updated_at_ms: 100,
        };
        let keep_pw = DeviceSshFallbackSaveInput {
            device_id: "dev-1".into(),
            enabled: true,
            auto_fallback: true,
            host: "192.168.1.21".into(),
            port: 2222,
            username: "ubuntu".into(),
            auth_kind: SshFallbackAuthKind::Password,
            password: None,
            ..Default::default()
        };
        let updated =
            DeviceSshFallbackConfig::from_save_input(Some(&existing), &keep_pw, 200).unwrap();
        assert_eq!(updated.password.as_deref(), Some("old-pw"));
        assert_eq!(updated.host_key_fingerprint_sha256.as_deref(), Some("SHA256:old"));
        assert!(updated.auto_fallback);

        let clear_pw = DeviceSshFallbackSaveInput {
            device_id: "dev-1".into(),
            enabled: true,
            host: "192.168.1.21".into(),
            port: 22,
            username: "ubuntu".into(),
            auth_kind: SshFallbackAuthKind::Password,
            clear_password: true,
            ..Default::default()
        };
        assert!(DeviceSshFallbackConfig::from_save_input(Some(&existing), &clear_pw, 300).is_err());

        let mut scrubbed = updated;
        scrubbed.zeroize_secrets();
        assert!(scrubbed.password.is_none());
    }

    #[test]
    fn private_key_pem_normalizes_crlf_line_endings() {
        let input = DeviceSshFallbackSaveInput {
            device_id: "dev-key".into(),
            enabled: true,
            host: "10.0.0.5".into(),
            port: 22,
            username: "root".into(),
            auth_kind: SshFallbackAuthKind::PrivateKey,
            private_key_pem: Some(
                concat!(
                    "\r\n-----BEGIN OPENSSH ",
                    "PRIVATE KEY-----\r\nLINE1\rLINE2\r\n-----END OPENSSH ",
                    "PRIVATE KEY-----\r\n"
                )
                .into(),
            ),
            ..Default::default()
        };
        let cfg = DeviceSshFallbackConfig::from_save_input(None, &input, 123).unwrap();
        assert_eq!(
            cfg.private_key_pem.as_deref(),
            Some(concat!(
                "-----BEGIN OPENSSH ",
                "PRIVATE KEY-----\nLINE1\nLINE2\n-----END OPENSSH ",
                "PRIVATE KEY-----"
            ))
        );
    }
}
