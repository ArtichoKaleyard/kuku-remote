//! Backend orchestration for USB Portable Mode, Hardware PIV Authentication (`9A`/`9D` &
//! corporate `82`/`83` fallback), `<300ms` removal lock/zeroization, and Two-Plane E2EE Sync
//! (`docs/22` §3–§5).
//!
//! Runtime safety invariant (`docs/21` §5.3): uses `crate::spawn_bg` exclusively — never bare
//! `tokio::spawn` or `Handle::current()`.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use kuku_proto::{
    DEFAULT_OFFICIAL_CLOUD_URL, DeviceTrustMode, MeshDeviceRegistration, PivChallengeRequest,
    PivEnrollFinishRequest, PivRenewRequest, PivVerifyRequest, SyncPolicy, SyncPrefsV2Payload,
    canonical_piv_auth_message, canonical_piv_enroll_message, derive_piv_portable_device_id,
    hex_encode,
};
use kuku_remote::piv::{
    PivBootstrapSecretPayload, PivCardTransport, PivPresenceWatcher, PivSlot,
    build_passphrase_keyslot, build_piv_keyslot, connect_first_piv_card, find_enrolled_kuku_slot,
    generate_p256_keypair, open_piv_bootstrap_envelope, open_portable_vault_with_piv,
    probe_pin_retries, read_printed_info, seal_piv_bootstrap_envelope, seal_portable_vault_bytes,
    select_available_piv_slot_pair, verify_pin, write_printed_info, write_slot_cert_der,
};
use kuku_remote::portable::{
    PIV_BINDING_META_FILE, PORTABLE_CONFIG_FILE, PORTABLE_DATA_SUBDIR, PORTABLE_VAULT_FILE,
    PivBindingPublicMeta, PivBoundKeyMeta, PortableConfig, PortableModeStatus,
    atomic_write_bytes_with_retry, is_portable_mode, is_read_only_portable, load_piv_binding_meta,
    portable_allow_host_mode, portable_config, portable_runtime_info, save_piv_binding_meta,
};
use kuku_remote::sync::{
    VaultSyncBookmarkItem, VaultSyncDocument, VaultSyncRelayItem, build_sync_keyring,
    decode_32_hex, decode_base64_standard, merge_prefs_v2, merge_vault_sync_documents,
    new_random_32, open_sync_vault, rotate_sync_dek_for_remaining_slots, seal_sync_vault,
    unwrap_sync_dek_with_passphrase, unwrap_sync_dek_with_piv,
};
use kuku_remote::vault::{mlock_bytes, munlock_bytes};
use kuku_remote::{
    CloudClient, VaultPutResult, clear_cloud_session, now_epoch_ms, save_self_hosted_relays,
    save_standby_self_hosted, spawn_cloud_mesh_agent, zeroize_bytes,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};

use crate::{AccountSessionView, RemoteAppState, active_apk_flavor, current_os_label};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PivRuntimeStatusView {
    pub portable_mode: bool,
    pub read_only_ram: bool,
    pub allow_host_mode: bool,
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lock_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlocked_key_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlocked_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_slot: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub km_slot: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud_base_url: Option<String>,
    pub sync_policy: SyncPolicy,
    pub last_sync_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sync_error: Option<String>,
    pub pending_dek_rotation: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PivDetectedCardView {
    pub present: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reader_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atr_hex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin_retries_remaining: Option<u8>,
    pub enrolled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enrolled_key_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enrolled_cloud_url: Option<String>,
    pub auth_slot: String,
    pub km_slot: String,
    pub corporate_slot_conflict: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct PivUnlockRequest {
    pub pin: String,
    #[serde(default)]
    pub force_retry: bool,
    #[serde(default)]
    pub passphrase_opt: Option<String>,
    #[serde(default)]
    pub cloud_url_override: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PivProvisionRequest {
    pub target_dir: String,
    #[serde(default)]
    pub label: String,
    pub pin: String,
    #[serde(default)]
    pub sync_passphrase: Option<String>,
    #[serde(default)]
    pub recovery_passphrase: Option<String>,
    #[serde(default = "default_true")]
    pub require_piv_to_unlock: bool,
    #[serde(default = "default_touch_policy")]
    pub touch_policy: String,
    #[serde(default = "default_removal_policy")]
    pub removal_policy: String,
}

fn default_true() -> bool {
    true
}

fn default_touch_policy() -> String {
    "cached_15s".to_owned()
}

fn default_removal_policy() -> String {
    "lock_and_disconnect".to_owned()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PivSyncOutcome {
    pub prefs_fields_count: usize,
    pub bookmarks_count: usize,
    pub relays_count: usize,
    pub revision: u64,
    pub keyring_version: u32,
    pub rotated_dek: bool,
}

#[derive(Default)]
struct PivSecretRam {
    vmk: Option<[u8; 32]>,
    sync_dek: Option<[u8; 32]>,
    vault_id: String,
    vault_revision: u64,
    sync_revision: u64,
    keyring_version: u32,
    sync_policy: SyncPolicy,
    pending_dek_rotation: bool,
    prefs_v2: SyncPrefsV2Payload,
    deleted_tombstones: BTreeMap<String, u64>,
    unlocked_key_id: Option<String>,
    unlocked_label: Option<String>,
    auth_slot: Option<PivSlot>,
    km_slot: Option<PivSlot>,
    auth_pub_fp_hex: Option<String>,
    cloud_base_url: Option<String>,
    reader_name: Option<String>,
    atr_hex: Option<String>,
    locked: bool,
    lock_reason: Option<String>,
    last_sync_at_ms: u64,
    last_sync_error: Option<String>,
    pin_session_cache: Option<String>,
}

impl PivSecretRam {
    fn set_vmk(&mut self, key: [u8; 32]) {
        self.clear_vmk();
        let boxed = key;
        mlock_bytes(&boxed);
        self.vmk = Some(boxed);
    }

    fn clear_vmk(&mut self) {
        if let Some(mut old) = self.vmk.take() {
            munlock_bytes(&old);
            zeroize_bytes(&mut old);
        }
    }

    fn set_sync_dek(&mut self, key: [u8; 32]) {
        self.clear_sync_dek();
        let boxed = key;
        mlock_bytes(&boxed);
        self.sync_dek = Some(boxed);
    }

    fn clear_sync_dek(&mut self) {
        if let Some(mut old) = self.sync_dek.take() {
            munlock_bytes(&old);
            zeroize_bytes(&mut old);
        }
    }

    fn zeroize_all(&mut self, reason: Option<String>) {
        self.clear_vmk();
        self.clear_sync_dek();
        if let Some(ref mut p) = self.pin_session_cache {
            kuku_remote::zeroize_string(p);
        }
        self.pin_session_cache = None;
        self.unlocked_key_id = None;
        self.unlocked_label = None;
        self.auth_slot = None;
        self.km_slot = None;
        self.auth_pub_fp_hex = None;
        self.reader_name = None;
        self.atr_hex = None;
        self.locked = true;
        self.lock_reason = reason;
    }
}

impl Drop for PivSecretRam {
    fn drop(&mut self) {
        self.zeroize_all(None);
    }
}

pub struct PivSessionController {
    ram: RwLock<PivSecretRam>,
    watcher: Mutex<Option<PivPresenceWatcher>>,
    session_gen: AtomicU64,
}

impl PivSessionController {
    pub fn new_for_data_dir(data_dir: &std::path::Path) -> Self {
        let info = portable_runtime_info();
        let has_piv_vault = data_dir.join(PORTABLE_VAULT_FILE).is_file()
            || data_dir.join(PIV_BINDING_META_FILE).is_file();
        let require_lock = info.mode.is_portable()
            && info
                .config
                .as_ref()
                .is_none_or(|c| c.require_piv_to_unlock)
            && has_piv_vault;
        let lock_reason = if require_lock {
            Some("便携安全保险库已锁定，请插入绑定的硬件安全密钥并输入 PIV PIN 解锁".to_owned())
        } else {
            None
        };
        let mut ram = PivSecretRam::default();
        ram.locked = require_lock;
        ram.lock_reason = lock_reason;
        Self {
            ram: RwLock::new(ram),
            watcher: Mutex::new(None),
            session_gen: AtomicU64::new(0),
        }
    }

    pub fn is_locked(&self) -> bool {
        self.ram.read().map(|g| g.locked).unwrap_or(false)
    }

    pub fn status(&self) -> PivRuntimeStatusView {
        let info = portable_runtime_info();
        let g = self.ram.read();
        let Ok(ram) = g else {
            return PivRuntimeStatusView {
                portable_mode: info.mode.is_portable(),
                read_only_ram: info.mode == PortableModeStatus::PortableReadOnlyRam,
                allow_host_mode: portable_allow_host_mode(),
                locked: true,
                ..Default::default()
            };
        };
        PivRuntimeStatusView {
            portable_mode: info.mode.is_portable(),
            read_only_ram: info.mode == PortableModeStatus::PortableReadOnlyRam,
            allow_host_mode: portable_allow_host_mode(),
            locked: ram.locked,
            lock_reason: ram.lock_reason.clone(),
            unlocked_key_id: ram.unlocked_key_id.clone(),
            unlocked_label: ram.unlocked_label.clone(),
            auth_slot: ram.auth_slot.map(|s| s.as_str().to_owned()),
            km_slot: ram.km_slot.map(|s| s.as_str().to_owned()),
            cloud_base_url: ram.cloud_base_url.clone(),
            sync_policy: ram.sync_policy,
            last_sync_at_ms: ram.last_sync_at_ms,
            last_sync_error: ram.last_sync_error.clone(),
            pending_dek_rotation: ram.pending_dek_rotation,
        }
    }

    fn stop_watcher(&self) {
        if let Ok(mut w) = self.watcher.lock()
            && let Some(mut old) = w.take()
        {
            old.stop();
        }
    }
}

pub trait PivStateHost: Send + Sync {
    fn access(&self, f: &mut dyn FnMut(&RemoteAppState));
}

impl PivStateHost for RemoteAppState {
    fn access(&self, f: &mut dyn FnMut(&RemoteAppState)) {
        f(self);
    }
}

pub fn detect_piv_card() -> PivDetectedCardView {
    match connect_first_piv_card() {
        Ok(None) => PivDetectedCardView {
            present: false,
            auth_slot: "9A".into(),
            km_slot: "9D".into(),
            error: Some("未检测到已插入的硬件安全密钥 (PC/SC)".into()),
            ..Default::default()
        },
        Ok(Some((_ctx, mut card))) => {
            let reader_name = Some(card.reader_name().to_owned());
            let atr_hex = Some(card.atr_hex());
            let retries = probe_pin_retries(&mut card).ok().flatten();
            if let Ok(Some((pair, parsed))) = find_enrolled_kuku_slot(&mut card) {
                PivDetectedCardView {
                    present: true,
                    reader_name,
                    atr_hex,
                    pin_retries_remaining: retries,
                    enrolled: true,
                    enrolled_key_id: Some(parsed.key_id),
                    enrolled_cloud_url: Some(parsed.cloud_url),
                    auth_slot: pair.auth_slot.as_str().to_owned(),
                    km_slot: pair.km_slot.as_str().to_owned(),
                    corporate_slot_conflict: pair.auth_slot != PivSlot::Slot9A,
                    error: None,
                }
            } else {
                match select_available_piv_slot_pair(&mut card) {
                    Ok((pair, conflict)) => PivDetectedCardView {
                        present: true,
                        reader_name,
                        atr_hex,
                        pin_retries_remaining: retries,
                        enrolled: false,
                        enrolled_key_id: None,
                        enrolled_cloud_url: None,
                        auth_slot: pair.auth_slot.as_str().to_owned(),
                        km_slot: pair.km_slot.as_str().to_owned(),
                        corporate_slot_conflict: conflict,
                        error: None,
                    },
                    Err(e) => PivDetectedCardView {
                        present: true,
                        reader_name,
                        atr_hex,
                        pin_retries_remaining: retries,
                        enrolled: false,
                        auth_slot: "9A".into(),
                        km_slot: "9D".into(),
                        corporate_slot_conflict: true,
                        error: Some(e),
                        ..Default::default()
                    },
                }
            }
        }
        Err(e) => PivDetectedCardView {
            present: false,
            auth_slot: "9A".into(),
            km_slot: "9D".into(),
            error: Some(e),
            ..Default::default()
        },
    }
}

pub fn lock_and_zeroize(state: &RemoteAppState, reason: &str) {
    state.piv.session_gen.fetch_add(1, Ordering::SeqCst);
    state.piv.stop_watcher();

    if portable_config().clear_clipboard_on_lock {
        clear_system_clipboard_best_effort();
    }

    // Disconnect all active remote control clients and shut down CloudMeshHandle
    let active_clients: Vec<Arc<kuku_remote::KrpRemoteClient>> = state
        .clients
        .lock()
        .map(|mut g| g.drain().map(|(_, c)| c).collect())
        .unwrap_or_default();
    for client in active_clients {
        client.disconnect();
    }
    state.port_mapping.on_all_hosts_disconnected();
    state.replace_cloud_handle(None);
    state.clear_authorized_session_leases();
    kuku_remote::set_active_cloud_lease(None);

    if let Ok(mut acc) = state.account.write() {
        if let Some(ref mut tok) = acc.access_token {
            kuku_remote::zeroize_string(tok);
        }
        if let Some(ref mut rtok) = acc.refresh_token {
            kuku_remote::zeroize_string(rtok);
        }
        *acc = AccountSessionView::default();
    }
    if let Ok(mut bms) = state.bookmarks.write() {
        for bm in bms.iter_mut() {
            if let Some(ref mut pin) = bm.security_pin {
                kuku_remote::zeroize_string(pin);
            }
        }
        bms.clear();
    }
    if is_portable_mode() {
        clear_cloud_session(&state.data_dir);
    }
    if let Ok(mut ram) = state.piv.ram.write() {
        ram.zeroize_all(Some(reason.to_owned()));
    }
    let st = state.piv.status();
    state
        .ui_port()
        .emit_json("piv-status-updated", serde_json::to_value(&st).unwrap_or_default());
}

fn clear_system_clipboard_best_effort() {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("pbcopy")
            .stdin(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                if let Some(mut stdin) = child.stdin.take() {
                    let _ = stdin.write_all(b"");
                }
                child.wait()
            });
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/c", "echo.|clip"])
            .spawn();
    }
}

pub async fn unlock_with_piv(
    state: &RemoteAppState,
    host: Arc<dyn PivStateHost>,
    req: PivUnlockRequest,
) -> Result<PivRuntimeStatusView, String> {
    let cfg = portable_config();
    let (_ctx, mut card) = connect_first_piv_card()?
        .ok_or_else(|| "请先插入已绑定的硬件安全密钥".to_owned())?;
    verify_pin(&mut card, &req.pin, cfg.pin_retry_guard_threshold, req.force_retry)?;

    let reader_name = card.reader_name().to_owned();
    let atr_hex = card.atr_hex();

    let (pair, parsed_cert) = find_enrolled_kuku_slot(&mut card)?
        .ok_or_else(|| "当前安全密钥未写入 KuKu 远控 PIV 身份证书".to_owned())?;
    let key_id = parsed_cert.key_id.clone();

    let mut cloud_url = req
        .cloud_url_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| parsed_cert.cloud_url.clone());

    let mut unlocked_vmk: Option<[u8; 32]> = None;
    let mut unlocked_sync_dek: Option<[u8; 32]> = None;
    let mut vault_id = format!("vlt_{key_id}");
    let mut vault_rev = 0u64;
    let mut sync_rev = 0u64;
    let mut prefs_v2 = SyncPrefsV2Payload::default();
    let mut deleted_tombstones = BTreeMap::new();

    // Branch A: Open local U-disk `./kuku-data/vault.enc` if present
    let vault_path = state.data_dir.join(PORTABLE_VAULT_FILE);
    if vault_path.is_file() {
        let raw = std::fs::read(&vault_path)
            .map_err(|e| format!("读取便携保险库 vault.enc 失败: {e}"))?;
        let (vmk, hdr, payload) = open_portable_vault_with_piv(&mut card, &key_id, pair.km_slot, &raw)?;
        unlocked_vmk = Some(vmk);
        vault_id = hdr.vault_id;
        vault_rev = hdr.revision;
        sync_rev = payload.sync_revision;
        prefs_v2 = payload.prefs_v2.clone();
        deleted_tombstones = payload.deleted_tombstones.clone();
        if let Some(ref u) = payload.cloud_base_url
            && !u.trim().is_empty()
            && req.cloud_url_override.is_none()
        {
            cloud_url = u.clone();
        }
        if let Some(ref dek_hex) = payload.sync_dek_hex
            && let Ok(dek) = decode_32_hex(dek_hex)
        {
            unlocked_sync_dek = Some(dek);
        }
        if let Ok(mut bms) = state.bookmarks.write() {
            *bms = payload.bookmarks.clone();
        }
        if !is_read_only_portable() {
            let _ = save_self_hosted_relays(&state.data_dir, &payload.self_hosted_relays);
            if let Some(ref standby) = payload.standby_self_hosted {
                let _ = save_standby_self_hosted(&state.data_dir, standby);
            }
        }
        if let Some(ref lease) = payload.cached_lease
            && lease.is_valid_at(now_epoch_ms())
        {
            kuku_remote::set_active_cloud_lease(Some(lease.clone()));
        }
    } else if let Ok(Some(raw_boot)) = read_printed_info(&mut card)
        && let Ok((_kid, boot)) = open_piv_bootstrap_envelope(&mut card, &raw_boot)
        && req.cloud_url_override.is_none()
        && !boot.cloud_base_url.trim().is_empty()
    {
        // Key-Only Roaming (`docs/22` §4.3): recovered cloud origin from 0x5FC109!
        cloud_url = boot.cloud_base_url;
    }

    if cloud_url.trim().is_empty() {
        cloud_url = DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
    }

    // Branch B: Online anti-phishing challenge-response login using hardware Slot 9A/82
    let portable_did = derive_piv_portable_device_id(&key_id);
    let mut client_nonce_bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut client_nonce_bytes);
    let client_nonce = hex_encode(&client_nonce_bytes);

    let cloud_client = CloudClient::new(&cloud_url);
    let online_res = match cloud_client
        .piv_challenge(&PivChallengeRequest {
            key_id: key_id.clone(),
            portable_device_id: portable_did.clone(),
            client_nonce: client_nonce.clone(),
        })
        .await
    {
        Ok(ch) => {
            let auth_msg = canonical_piv_auth_message(
                &cloud_url,
                &ch.challenge_id,
                &ch.server_nonce,
                &client_nonce,
                &portable_did,
                &parsed_cert.pub_fp_hex,
            );
            let sig_bytes = card.sign_piv_message(pair.auth_slot, auth_msg.as_bytes())?;
            let host_label = format!("KuKu 便携密钥 · {}", crate::detect_local_device_name());
            let login_resp = cloud_client
                .piv_verify(&PivVerifyRequest {
                    challenge_id: ch.challenge_id,
                    key_id: key_id.clone(),
                    portable_device_id: portable_did.clone(),
                    client_nonce,
                    signature_hex: hex_encode(&sig_bytes),
                    host_label,
                    os_platform: current_os_label().to_owned(),
                    public_key_hex: state.device_pubkey_hex.clone(),
                    trust_mode: DeviceTrustMode::PivPortable,
                })
                .await?;
            Ok(login_resp)
        }
        Err(e) => Err(e),
    };

    drop(card);

    let binding_label = load_piv_binding_meta(&state.data_dir)
        .and_then(|m| {
            m.keys
                .into_iter()
                .find(|k| k.key_id == key_id)
                .map(|k| k.label)
        })
        .filter(|s| !s.is_empty());

    {
        let mut ram = state
            .piv
            .ram
            .write()
            .map_err(|_| "PIV RAM lock poisoned".to_owned())?;
        if let Some(vmk) = unlocked_vmk {
            ram.set_vmk(vmk);
        }
        if let Some(dek) = unlocked_sync_dek {
            ram.set_sync_dek(dek);
        }
        ram.vault_id = vault_id;
        ram.vault_revision = vault_rev;
        ram.sync_revision = sync_rev;
        ram.prefs_v2 = prefs_v2;
        ram.deleted_tombstones = deleted_tombstones;
        ram.unlocked_key_id = Some(key_id.clone());
        ram.unlocked_label = binding_label;
        ram.auth_slot = Some(pair.auth_slot);
        ram.km_slot = Some(pair.km_slot);
        ram.auth_pub_fp_hex = Some(parsed_cert.pub_fp_hex.clone());
        ram.cloud_base_url = Some(cloud_url.clone());
        ram.reader_name = Some(reader_name.clone());
        ram.atr_hex = Some(atr_hex.clone());
        ram.pin_session_cache = Some(req.pin.clone());
        ram.locked = false;
        ram.lock_reason = None;
    }

    match online_res {
        Ok(login_resp) => {
            activate_piv_online_session(state, login_resp, &cloud_url, &portable_did);
            // Perform initial Two-Plane Sync (best-effort)
            if let Err(sync_err) = trigger_two_plane_sync_with_pin_host(
                state,
                req.passphrase_opt.as_deref(),
                Some(&req.pin),
            )
            .await
                && let Ok(mut ram) = state.piv.ram.write()
            {
                ram.last_sync_error = Some(sync_err);
            }
        }
        Err(offline_err) => {
            // Allow offline / LAN-only unlock when local vault.enc was decrypted
            if unlocked_vmk.is_none() {
                lock_and_zeroize(state, &format!("PIV 云端鉴权失败且无本地便携库: {offline_err}"));
                return Err(offline_err);
            }
            if let Ok(mut ram) = state.piv.ram.write() {
                ram.last_sync_error = Some(format!("离线模式解锁（云端暂不可达: {offline_err}）"));
            }
        }
    }

    // Start PC/SC presence watchdog (`<300ms` hardware removal lock)
    let gen_id = state.piv.session_gen.fetch_add(1, Ordering::SeqCst) + 1;
    state.piv.stop_watcher();
    let host_for_watch = Arc::clone(&host);
    if let Ok(w) = PivPresenceWatcher::spawn(reader_name, atr_hex, move |reason| {
        host_for_watch.access(&mut |st| {
            if st.piv.session_gen.load(Ordering::SeqCst) == gen_id {
                lock_and_zeroize(st, &reason);
            }
        });
    }) && let Ok(mut wg) = state.piv.watcher.lock()
    {
        *wg = Some(w);
    }

    // Spawn background silent short-token renewal + WSS revocation/sync listener via crate::spawn_bg
    let host_bg = Arc::clone(&host);
    crate::spawn_bg(async move {
        piv_background_maintenance_loop(host_bg, gen_id).await;
    });

    let st = state.piv.status();
    state
        .ui_port()
        .emit_json("piv-status-updated", serde_json::to_value(&st).unwrap_or_default());
    Ok(st)
}

fn activate_piv_online_session(
    state: &RemoteAppState,
    res: kuku_proto::CloudLoginResponse,
    cloud_url: &str,
    portable_did: &str,
) {
    clear_cloud_session(&state.data_dir);
    kuku_remote::set_active_cloud_lease(Some(res.lease.clone()));
    let url_for_pk = cloud_url.to_owned();
    crate::spawn_bg(async move {
        if let Ok(pk) = CloudClient::new(&url_for_pk).fetch_authority_pubkey().await {
            kuku_remote::set_trusted_cloud_authority_pubkey(Some(&pk));
        }
    });

    let reg = MeshDeviceRegistration {
        device_id: portable_did.to_owned(),
        display_name: format!("KuKu 便携密钥 · {}", crate::detect_local_device_name()),
        os_platform: current_os_label().to_owned(),
        node_kind: crate::ops::current_node_kind(),
        apk_flavor: Some(active_apk_flavor()),
        public_key_hex: state.device_pubkey_hex.clone(),
        krp_port: 0,
        lan_addrs: Vec::new(),
        wan_addrs: Vec::new(),
        wol_macs: Vec::new(),
        wol_broadcast_addrs: Vec::new(),
        requires_pin: false,
        targets: Vec::new(),
        ext: kuku_proto::KrpExtBag::new(),
    };
    let handle = spawn_cloud_mesh_agent(
        cloud_url.to_owned(),
        res.access_token.clone(),
        reg,
        res.policy.clone(),
        None,
    );
    let cloud_online = handle.is_online();
    let cloud_err = handle.last_error();
    state.replace_cloud_handle(Some(handle));

    let view = AccountSessionView {
        signed_in: true,
        email: Some(res.email),
        display_name: Some(res.display_name),
        avatar: (!res.avatar.trim().is_empty()).then_some(res.avatar),
        client_prefs_json: None,
        cloud_url: Some(cloud_url.to_owned()),
        device_id: portable_did.to_owned(),
        access_token: Some(res.access_token),
        refresh_token: None,
        lease: Some(res.lease),
        policy: res.policy,
        cloud_online,
        cloud_error: cloud_err,
        trust_mode: "piv_portable".into(),
        temp_idle_timeout_mins: 30,
    };
    if let Ok(mut g) = state.account.write() {
        *g = view;
    }
}

async fn piv_background_maintenance_loop(host: Arc<dyn PivStateHost>, gen_id: u64) {
    let mut last_renew_ms = now_epoch_ms();
    let mut last_seen_vault_rev = 0u64;
    loop {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let mut active_alive = false;
        let mut revoked_hit = false;
        let mut pushed_rev = 0u64;
        host.access(&mut |state| {
            if state.piv.session_gen.load(Ordering::SeqCst) != gen_id || state.piv.is_locked() {
                return;
            }
            active_alive = true;
            let (revoked_kid, rev) = {
                if let Ok(ch) = state.cloud_handle.lock() {
                    if let Some(ref h) = *ch {
                        (h.take_revoked_piv_key_id(), h.latest_vault_sync_revision())
                    } else {
                        (None, 0)
                    }
                } else {
                    (None, 0)
                }
            };
            pushed_rev = rev;
            let cur_kid = state
                .piv
                .ram
                .read()
                .ok()
                .and_then(|g| g.unlocked_key_id.clone());
            if let (Some(revoked), Some(active)) = (revoked_kid, cur_kid)
                && revoked == active
            {
                lock_and_zeroize(state, "当前安全密钥已被云端挂失吊销，会话已立即锁定");
                revoked_hit = true;
            }
        });
        if !active_alive || revoked_hit {
            break;
        }
        if pushed_rev > last_seen_vault_rev {
            last_seen_vault_rev = pushed_rev;
            let _ = trigger_two_plane_sync_with_pin_host(&*host, None, None).await;
        }
        // Silent 25-minute short-lived token renewal while physical PIV card remains inserted
        let now = now_epoch_ms();
        if now.saturating_sub(last_renew_ms) >= 25 * 60 * 1000 {
            last_renew_ms = now;
            if let Err(err) = silent_renew_piv_token_host(&*host).await
                && (err.contains("吊销") || err.contains("revoked") || err.contains("401"))
            {
                host.access(&mut |state| {
                    lock_and_zeroize(state, &format!("PIV 会话续期被拒绝: {err}"));
                });
                break;
            }
        }
    }
}

struct RenewPrep {
    cloud_url: String,
    access_token: String,
    key_id: String,
    auth_slot: PivSlot,
    pub_fp: String,
    pin_opt: Option<String>,
}

async fn silent_renew_piv_token_host(host: &dyn PivStateHost) -> Result<(), String> {
    let mut prep: Option<Result<RenewPrep, String>> = None;
    host.access(&mut |state| {
        prep = Some((|| {
            let ram = state.piv.ram.read().map_err(|_| "ram lock".to_owned())?;
            let acc = state.account.read().map_err(|_| "acc lock".to_owned())?;
            Ok(RenewPrep {
                cloud_url: ram.cloud_base_url.clone().ok_or("no cloud_url")?,
                access_token: acc.access_token.clone().ok_or("no access_token")?,
                key_id: ram.unlocked_key_id.clone().ok_or("no key_id")?,
                auth_slot: ram.auth_slot.unwrap_or(PivSlot::Slot9A),
                pub_fp: ram.auth_pub_fp_hex.clone().unwrap_or_default(),
                pin_opt: ram.pin_session_cache.clone(),
            })
        })());
    });
    let RenewPrep {
        cloud_url,
        access_token,
        key_id,
        auth_slot,
        pub_fp,
        pin_opt,
    } = prep.unwrap_or_else(|| Err("state unavailable".to_owned()))?;
    let portable_did = derive_piv_portable_device_id(&key_id);
    let mut cn = [0u8; 16];
    rand::rng().fill_bytes(&mut cn);
    let client_nonce = hex_encode(&cn);
    let client = CloudClient::new(&cloud_url);
    let ch = client
        .piv_challenge(&PivChallengeRequest {
            key_id: key_id.clone(),
            portable_device_id: portable_did.clone(),
            client_nonce: client_nonce.clone(),
        })
        .await?;

    let msg = canonical_piv_auth_message(
        &cloud_url,
        &ch.challenge_id,
        &ch.server_nonce,
        &client_nonce,
        &portable_did,
        &pub_fp,
    );
    let sig_bytes = {
        let (_ctx, mut card) = connect_first_piv_card()?
            .ok_or_else(|| "安全密钥已拔出".to_owned())?;
        if let Some(pin) = pin_opt {
            let _ = verify_pin(&mut card, &pin, 2, false);
        }
        card.sign_piv_message(auth_slot, msg.as_bytes())?
    };

    let renewed = client
        .piv_renew(
            &access_token,
            &PivRenewRequest {
                key_id,
                challenge_id: ch.challenge_id,
                client_nonce,
                signature_hex: hex_encode(&sig_bytes),
            },
        )
        .await?;

    kuku_remote::set_active_cloud_lease(Some(renewed.lease.clone()));
    host.access(&mut |state| {
        if let Ok(mut acc) = state.account.write() {
            acc.access_token = Some(renewed.access_token.clone());
            acc.lease = Some(renewed.lease.clone());
            acc.policy = renewed.policy.clone();
        }
    });
    Ok(())
}

pub async fn provision_portable_usb(
    state: &RemoteAppState,
    req: PivProvisionRequest,
) -> Result<String, String> {
    let trimmed_pin = req.pin.trim();
    if trimmed_pin.is_empty() || trimmed_pin == "123456" {
        return Err("安全红线：禁止使用出厂默认 PIV PIN (123456)，请先设置自定义 6–8 位 PIN".into());
    }
    let target_root = PathBuf::from(req.target_dir.trim());
    if target_root.as_os_str().is_empty() {
        return Err("请指定便携 U 盘输出目录".into());
    }
    let (user_id, access_token, cloud_url, bookmarks) = {
        let acc = state.account.read().map_err(|_| "account lock".to_owned())?;
        if !acc.signed_in {
            return Err("请先登录 KuKu 账号后再制作安全便携 U 盘".into());
        }
        let uid = acc
            .lease
            .as_ref()
            .map(|l| l.user_id.clone())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少账号租约 user_id".to_owned())?;
        let tok = acc
            .access_token
            .clone()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少有效云端 access_token".to_owned())?;
        let url = acc
            .cloud_url
            .clone()
            .unwrap_or_else(|| DEFAULT_OFFICIAL_CLOUD_URL.to_owned());
        let bms = state
            .bookmarks
            .read()
            .map(|g| g.clone())
            .unwrap_or_default();
        (uid, tok, url, bms)
    };

    let client = CloudClient::new(&cloud_url);
    let enroll_start = client.piv_enroll_start(&access_token).await?;

    let (slot_pair, skipped_corp, auth_pub, km_pub, pop_sig_hex, atr_hex) = {
        let (_ctx, mut card) = connect_first_piv_card()?
            .ok_or_else(|| "未检测到硬件安全密钥，请先插入 YubiKey / CanoKey / Nitrokey".to_owned())?;
        verify_pin(&mut card, trimmed_pin, 2, false)?;
        let (pair, skipped) = select_available_piv_slot_pair(&mut card)?;
        let auth_pub = generate_p256_keypair(&mut card, pair.auth_slot)?;
        let km_pub = generate_p256_keypair(&mut card, pair.km_slot)?;
        let auth_pub_hex = hex_encode(&auth_pub);
        let km_pub_hex = hex_encode(&km_pub);
        let pop_msg = canonical_piv_enroll_message(
            &user_id,
            &enroll_start.enroll_nonce,
            &auth_pub_hex,
            &km_pub_hex,
        );
        let sig = card.sign_piv_message(pair.auth_slot, pop_msg.as_bytes())?;
        (
            pair,
            skipped,
            auth_pub,
            km_pub,
            hex_encode(&sig),
            card.atr_hex(),
        )
    };

    let finish = client
        .piv_enroll_finish(
            &access_token,
            &PivEnrollFinishRequest {
                enroll_nonce: enroll_start.enroll_nonce,
                label: if req.label.trim().is_empty() {
                    format!("KuKu Portable ({}/{})", slot_pair.auth_slot, slot_pair.km_slot)
                } else {
                    req.label.trim().to_owned()
                },
                auth_slot: slot_pair.auth_slot.as_str().to_owned(),
                key_mgmt_slot: slot_pair.km_slot.as_str().to_owned(),
                algorithm: "ECDSA_P256".into(),
                auth_pubkey_hex: hex_encode(&auth_pub),
                km_pubkey_hex: hex_encode(&km_pub),
                pop_signature_hex: pop_sig_hex,
                attestation_vendor: if atr_hex.contains("59756269") {
                    "Yubico".into()
                } else {
                    "PIV-Token".into()
                },
                touch_policy: req.touch_policy.clone(),
            },
        )
        .await?;

    let key_id = finish.credential.key_id.clone();
    let cert_der = decode_base64_standard(&finish.cert_der_b64)?;
    let boot_secret = PivBootstrapSecretPayload {
        cloud_base_url: cloud_url.clone(),
        fallback_cloud_urls: Vec::new(),
        fallback_relay_ws_urls: Vec::new(),
        sync_root_hint: "v1".into(),
        updated_at_ms: now_epoch_ms(),
    };
    let sealed_boot =
        seal_piv_bootstrap_envelope(&key_id, slot_pair.km_slot, &km_pub, &boot_secret)?;

    {
        let (_ctx, mut card) = connect_first_piv_card()?
            .ok_or_else(|| "写入证书时安全密钥连接中断".to_owned())?;
        verify_pin(&mut card, trimmed_pin, 2, false)?;
        write_slot_cert_der(&mut card, slot_pair.auth_slot, &cert_der)?;
        write_printed_info(&mut card, &sealed_boot)?;
    }

    // Write portable config & encrypted `vault.enc` to target USB folder
    let cfg = PortableConfig {
        require_piv_to_unlock: req.require_piv_to_unlock,
        preferred_auth_slot: slot_pair.auth_slot.as_str().to_owned(),
        preferred_key_mgmt_slot: slot_pair.km_slot.as_str().to_owned(),
        touch_policy: req.touch_policy,
        removal_policy: req.removal_policy,
        ..Default::default()
    };
    atomic_write_bytes_with_retry(
        &target_root.join(PORTABLE_CONFIG_FILE),
        cfg.to_toml_string().as_bytes(),
    )?;

    let usb_data_dir = target_root.join(PORTABLE_DATA_SUBDIR);
    let _ = std::fs::create_dir_all(&usb_data_dir);

    let sync_dek = new_random_32();
    let vmk = new_random_32();
    let vault_id = format!("vlt_{key_id}");
    let vmk_ctx = format!("kuku-vmk-v1|{vault_id}");
    let mut vmk_slots = vec![build_piv_keyslot(
        "ks_piv_primary",
        &key_id,
        slot_pair.km_slot,
        &km_pub,
        &vmk_ctx,
        &vmk,
    )?];
    if let Some(ref rec_pw) = req.recovery_passphrase
        && rec_pw.trim().len() >= 6
    {
        vmk_slots.push(build_passphrase_keyslot(
            "ks_recovery_passphrase",
            rec_pw.trim(),
            &vmk_ctx,
            &vmk,
        )?);
    }

    let now = now_epoch_ms();
    let relays = kuku_remote::load_self_hosted_relays(&state.data_dir);
    let standby = kuku_remote::load_standby_self_hosted(&state.data_dir);
    let net_proxy = kuku_remote::vault::load_network_proxy_settings(&state.data_dir);

    let vault_payload = kuku_remote::piv::PortableVaultPayload {
        bookmarks: bookmarks.clone(),
        self_hosted_relays: relays.clone(),
        standby_self_hosted: standby.clone(),
        network_proxy: net_proxy.clone(),
        cloud_base_url: Some(cloud_url.clone()),
        sync_dek_hex: Some(hex_encode(&sync_dek)),
        sync_revision: 1,
        updated_at_ms: now,
        ..Default::default()
    };
    let vault_bytes = seal_portable_vault_bytes(&vault_id, 1, vmk_slots, &vmk, &vault_payload)?;
    atomic_write_bytes_with_retry(&usb_data_dir.join(PORTABLE_VAULT_FILE), &vault_bytes)?;

    let meta = PivBindingPublicMeta {
        schema_version: 1,
        cloud_base_url: cloud_url.clone(),
        keys: vec![PivBoundKeyMeta {
            key_id: key_id.clone(),
            label: finish.credential.label.clone(),
            auth_slot: slot_pair.auth_slot.as_str().to_owned(),
            key_mgmt_slot: slot_pair.km_slot.as_str().to_owned(),
            auth_pubkey_fp_hex: finish.credential.auth_pubkey_fp_hex.clone(),
            km_pubkey_hex: hex_encode(&km_pub),
            cloud_base_url: cloud_url,
        }],
        updated_at_ms: now,
    };
    save_piv_binding_meta(&usb_data_dir, &meta)?;

    // Upload initial Cloud Two-Plane E2EE keyring (`piv_or_passphrase`) & encrypted vault
    let sync_pw = req
        .sync_passphrase
        .as_deref()
        .or(req.recovery_passphrase.as_deref());
    let keyring = build_sync_keyring(
        1,
        SyncPolicy::PivOrPassphrase,
        &sync_dek,
        &[(key_id.clone(), slot_pair.km_slot, km_pub)],
        sync_pw,
        now,
    )?;
    let _ = client.sync_put_keyring(&access_token, &keyring).await?;
    let mut sync_doc = VaultSyncDocument {
        schema_version: 1,
        standby_self_hosted: standby,
        standby_updated_at_ms: now,
        network_proxy: Some(net_proxy),
        network_proxy_updated_at_ms: now,
        updated_at_ms: now,
        ..Default::default()
    };
    for bm in bookmarks {
        sync_doc.bookmarks.insert(
            bm.host_id.clone(),
            VaultSyncBookmarkItem {
                bookmark: bm,
                updated_at_ms: now,
                deleted_at_ms: None,
            },
        );
    }
    for r in relays {
        sync_doc.self_hosted_relays.insert(
            r.id.clone(),
            VaultSyncRelayItem {
                relay: r,
                updated_at_ms: now,
                deleted_at_ms: None,
            },
        );
    }
    let sealed_sync = seal_sync_vault(&sync_dek, keyring.keyring_version, 0, &sync_doc, now)?;
    let _ = client.sync_put_vault(&access_token, 0, &sealed_sync).await?;

    let conflict_note = if skipped_corp {
        format!(
            "（检测到企业智能卡已占用 9A/9D，已自动写入回退槽位 {}/{}）",
            slot_pair.auth_slot, slot_pair.km_slot
        )
    } else {
        String::new()
    };
    Ok(format!(
        "安全便携 U 盘已就绪：{} · Key ID {}{}",
        usb_data_dir.display(),
        key_id,
        conflict_note
    ))
}

pub async fn trigger_two_plane_sync(
    state: &RemoteAppState,
    passphrase_opt: Option<&str>,
) -> Result<PivSyncOutcome, String> {
    trigger_two_plane_sync_with_pin_host(state, passphrase_opt, None).await
}

async fn trigger_two_plane_sync_with_pin_host(
    host: &dyn PivStateHost,
    passphrase_opt: Option<&str>,
    pin_opt: Option<&str>,
) -> Result<PivSyncOutcome, String> {
    let mut auth_prep: Option<Result<(String, String, SyncPrefsV2Payload), String>> = None;
    host.access(&mut |state| {
        auth_prep = Some((|| {
            let acc = state.account.read().map_err(|_| "account lock".to_owned())?;
            if !acc.signed_in {
                return Err("请先登录账号后再同步设置".into());
            }
            let cloud_url = acc
                .cloud_url
                .clone()
                .unwrap_or_else(|| DEFAULT_OFFICIAL_CLOUD_URL.to_owned());
            let token = acc
                .access_token
                .clone()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "缺少有效云端会话令牌".to_owned())?;
            let local_prefs = state
                .piv
                .ram
                .read()
                .map(|g| g.prefs_v2.clone())
                .unwrap_or_default();
            Ok((cloud_url, token, local_prefs))
        })());
    });
    let (cloud_url, access_token, local_prefs) =
        auth_prep.unwrap_or_else(|| Err("state unavailable".to_owned()))?;
    let client = CloudClient::new(&cloud_url);

    // 1. Plane A: Lightweight LWW preferences merge
    let remote_prefs = client.sync_get_prefs(&access_token).await?;
    let merged_prefs = merge_prefs_v2(&local_prefs, &remote_prefs);
    let saved_prefs = client.sync_put_prefs(&access_token, &merged_prefs).await?;
    host.access(&mut |state| {
        if let Ok(mut ram) = state.piv.ram.write() {
            ram.prefs_v2 = saved_prefs.clone();
        }
    });

    // 2. Plane B: Keyring + Zero-Knowledge E2EE Vault Sync
    let mut keyring_opt = client.sync_get_keyring(&access_token).await?;
    let mut rotated_dek = false;
    let now = now_epoch_ms();

    struct SyncDekPrep {
        ram_dek_opt: Option<[u8; 32]>,
        key_id_opt: Option<String>,
        km_slot: PivSlot,
        data_dir: PathBuf,
        bookmarks_snapshot: Vec<kuku_remote::SavedHostBookmark>,
    }
    let mut dek_prep: Option<Result<SyncDekPrep, String>> = None;
    host.access(&mut |state| {
        dek_prep = Some((|| {
            let ram = state.piv.ram.read().map_err(|_| "ram lock".to_owned())?;
            let bms = state
                .bookmarks
                .read()
                .map(|b| b.clone())
                .unwrap_or_default();
            Ok(SyncDekPrep {
                ram_dek_opt: ram.sync_dek,
                key_id_opt: ram.unlocked_key_id.clone(),
                km_slot: ram.km_slot.unwrap_or(PivSlot::Slot9D),
                data_dir: state.data_dir.clone(),
                bookmarks_snapshot: bms,
            })
        })());
    });
    let SyncDekPrep {
        ram_dek_opt,
        key_id_opt,
        km_slot,
        data_dir,
        bookmarks_snapshot,
    } = dek_prep.unwrap_or_else(|| Err("state unavailable".to_owned()))?;

    let mut active_dek = if let Some(kr) = keyring_opt.as_ref() {
        if let Some(dek) = ram_dek_opt
            && !kr.pending_dek_rotation
        {
            dek
        } else if let Some(pw) = passphrase_opt.map(str::trim).filter(|s| !s.is_empty()) {
            unwrap_sync_dek_with_passphrase(pw, kr)?
        } else {
            let (_ctx, mut card) = connect_first_piv_card()?
                .ok_or_else(|| "请插入安全密钥或输入云同步恢复口令以解封加密同步库".to_owned())?;
            if let Some(pin) = pin_opt {
                let _ = verify_pin(&mut card, pin, 2, false);
            }
            let kid = key_id_opt.as_deref().unwrap_or("");
            unwrap_sync_dek_with_piv(&mut card, kid, km_slot, kr)?
        }
    } else {
        ram_dek_opt.unwrap_or_else(new_random_32)
    };

    if let Some(ref kr) = keyring_opt
        && kr.pending_dek_rotation
    {
        // Forward-secrecy key rotation after a lost key revocation (`docs/22` §5.3)
        let active_keys = client.piv_list_keys(&access_token).await?;
        let mut recipients = Vec::new();
        for k in active_keys.into_iter().filter(|k| k.status == "active") {
            if let Ok(pub_bytes) = kuku_proto::hex_decode_vec(&k.km_pubkey_hex)
                && let Some(slot) = PivSlot::parse_str(&k.key_mgmt_slot)
            {
                recipients.push((k.key_id, slot, pub_bytes));
            }
        }
        if !recipients.is_empty() || passphrase_opt.is_some() {
            let (new_dek, new_kr) =
                rotate_sync_dek_for_remaining_slots(kr, &recipients, passphrase_opt, now)?;
            let saved_kr = client.sync_put_keyring(&access_token, &new_kr).await?;
            active_dek = new_dek;
            keyring_opt = Some(saved_kr);
            rotated_dek = true;
        }
    }

    let keyring_ver = keyring_opt.as_ref().map(|k| k.keyring_version).unwrap_or(1);
    let sync_policy = keyring_opt
        .as_ref()
        .map(|k| k.sync_policy)
        .unwrap_or(SyncPolicy::PivOrPassphrase);

    // Build local VaultSyncDocument snapshot
    let mut local_doc = VaultSyncDocument {
        schema_version: 1,
        standby_self_hosted: kuku_remote::load_standby_self_hosted(&data_dir),
        standby_updated_at_ms: now,
        network_proxy: Some(kuku_remote::vault::load_network_proxy_settings(&data_dir)),
        network_proxy_updated_at_ms: now,
        updated_at_ms: now,
        ..Default::default()
    };
    for bm in bookmarks_snapshot {
        local_doc.bookmarks.insert(
            bm.host_id.clone(),
            VaultSyncBookmarkItem {
                bookmark: bm,
                updated_at_ms: now,
                deleted_at_ms: None,
            },
        );
    }
    for r in kuku_remote::load_self_hosted_relays(&data_dir) {
        local_doc.self_hosted_relays.insert(
            r.id.clone(),
            VaultSyncRelayItem {
                relay: r,
                updated_at_ms: now,
                deleted_at_ms: None,
            },
        );
    }

    let remote_vault = client.sync_get_vault(&access_token).await?;
    let mut expected_rev = remote_vault.as_ref().map(|v| v.revision).unwrap_or(0);
    let mut merged_doc = if let Some(ref rv) = remote_vault {
        let remote_doc = open_sync_vault(&active_dek, rv)?;
        merge_vault_sync_documents(&local_doc, &remote_doc)
    } else {
        local_doc
    };

    // Optimistic lock upload with 409 Conflict CRDT retry loop
    let mut final_rev = expected_rev;
    for attempt in 0..3 {
        let sealed = seal_sync_vault(&active_dek, keyring_ver, expected_rev, &merged_doc, now)?;
        match client
            .sync_put_vault(&access_token, expected_rev, &sealed)
            .await?
        {
            VaultPutResult::Updated(saved) => {
                final_rev = saved.revision;
                break;
            }
            VaultPutResult::Conflict(current) => {
                if attempt == 2 {
                    return Err("云端同步并发冲突重试次数耗尽".into());
                }
                expected_rev = current.revision;
                let remote_doc = open_sync_vault(&active_dek, &current)?;
                merged_doc = merge_vault_sync_documents(&merged_doc, &remote_doc);
            }
        }
    }

    // Apply merged Plane B document to in-memory state (and writable portable vault.enc)
    let active_bookmarks: Vec<kuku_remote::SavedHostBookmark> = merged_doc
        .bookmarks
        .values()
        .filter(|item| item.deleted_at_ms.is_none())
        .map(|item| item.bookmark.clone())
        .collect();
    let active_relays: Vec<kuku_proto::SelfHostedRelayNode> = merged_doc
        .self_hosted_relays
        .values()
        .filter(|item| item.deleted_at_ms.is_none())
        .map(|item| item.relay.clone())
        .collect();

    host.access(&mut |state| {
        if let Ok(mut bms) = state.bookmarks.write() {
            *bms = active_bookmarks.clone();
        }
        if !is_portable_mode() || !is_read_only_portable() {
            let _ = save_self_hosted_relays(&state.data_dir, &active_relays);
            if let Some(ref standby) = merged_doc.standby_self_hosted {
                let _ = save_standby_self_hosted(&state.data_dir, standby);
            }
        }
        if let Ok(mut ram) = state.piv.ram.write() {
            ram.set_sync_dek(active_dek);
            ram.sync_revision = final_rev;
            ram.keyring_version = keyring_ver;
            ram.sync_policy = sync_policy;
            ram.pending_dek_rotation = false;
            ram.last_sync_at_ms = now;
            ram.last_sync_error = None;
        }
    });

    Ok(PivSyncOutcome {
        prefs_fields_count: saved_prefs.fields.len(),
        bookmarks_count: active_bookmarks.len(),
        relays_count: active_relays.len(),
        revision: final_rev,
        keyring_version: keyring_ver,
        rotated_dek,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use kuku_remote::portable::{PORTABLE_DATA_SUBDIR, detect_portable_mode};

    #[test]
    fn piv_controller_locks_when_portable_vault_exists_and_zeroizes_on_lock() {
        let usb = std::env::temp_dir().join(format!(
            "kuku-piv-auth-test-{}-{}",
            std::process::id(),
            rand::rng().next_u64()
        ));
        let data_dir = usb.join(PORTABLE_DATA_SUBDIR);
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::write(
            usb.join(PORTABLE_CONFIG_FILE),
            PortableConfig::default().to_toml_string(),
        )
        .unwrap();
        std::fs::write(data_dir.join(PORTABLE_VAULT_FILE), b"KKV1dummy").unwrap();

        let resolved = detect_portable_mode(None, false, false, Some(&usb));
        assert_eq!(resolved.mode, PortableModeStatus::PortableWritable);

        let state = Arc::new(RemoteAppState::with_data_dir_headless_mcp(data_dir.clone()));
        {
            let mut ram = state.piv.ram.write().unwrap();
            ram.set_vmk([0xAA; 32]);
            ram.set_sync_dek([0xBB; 32]);
            ram.locked = false;
        }
        if let Ok(mut acc) = state.account.write() {
            acc.signed_in = true;
            acc.access_token = Some("ku_piv_secret".into());
            acc.trust_mode = "piv_portable".into();
        }

        lock_and_zeroize(&state, "key_removed");
        assert!(state.piv.is_locked());
        assert!(!state.account.read().unwrap().signed_in);
        assert!(state.account.read().unwrap().access_token.is_none());
        assert!(state.piv.ram.read().unwrap().vmk.is_none());
        assert!(state.piv.ram.read().unwrap().sync_dek.is_none());
        assert!(!data_dir.join("cloud_session.json").exists());

        let _ = std::fs::remove_dir_all(&usb);
    }
}
