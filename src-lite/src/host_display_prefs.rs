//! Per-host remembered display, stream quality, FPS, codec & scaling preferences for
//! `kuku-remote-lite` (`fb_e6b55bea`).
//!
//! Stored atomically in `<data_dir>/lite_host_display_prefs.json` with a bounded 128-entry LRU.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use kuku_proto::StreamQualityPreset;
use serde::{Deserialize, Serialize};

use crate::remote_session::{CodecPref, ScaleMode};

pub const MAX_LITE_HOST_DISPLAY_PREFS_ENTRIES: usize = 128;
const MAX_SYNC_HOSTS: usize = 64;
const MAX_SYNC_KEYS: usize = 64;
const MAX_CLOUD_CLIENT_PREFS_BYTES: usize = 28 * 1024;
const PREFS_FILE_NAME: &str = "lite_host_display_prefs.json";
static STORE_IO_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
static PORTABLE_RAM_PREFS: OnceLock<Mutex<LiteHostDisplayPrefsStore>> = OnceLock::new();

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiteDisplayScope {
    SessionOnly,
    OnConnect,
    Permanent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiteHostDisplayPrefs {
    pub quality_preset: String,
    pub codec_pref: String,
    pub max_fps: u32,
    pub scale_mode: String,
    #[serde(default)]
    pub yuv444_enabled: bool,
    #[serde(default)]
    pub data_saver: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_target_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_res_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_res_height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_res_hi_dpi: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_res_scale_percent: Option<u32>,
    #[serde(default)]
    pub updated_at_ms: u64,
}

impl Default for LiteHostDisplayPrefs {
    fn default() -> Self {
        Self {
            quality_preset: "auto".to_owned(),
            codec_pref: "auto_h264".to_owned(),
            max_fps: 60,
            scale_mode: "fit".to_owned(),
            yuv444_enabled: false,
            data_saver: false,
            selected_target_id: None,
            display_res_width: None,
            display_res_height: None,
            display_res_hi_dpi: None,
            display_res_scale_percent: None,
            updated_at_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct LiteHostDisplayPrefsStore {
    #[serde(default)]
    by_host: BTreeMap<String, LiteHostDisplayPrefs>,
    #[serde(default)]
    last_display_scope_on_connect: bool,
    #[serde(default)]
    preferred_scope_updated_at_ms: u64,
    #[serde(default)]
    local_cloud_sync_opt_out: bool,
    #[serde(default)]
    deleted_resolution_keys: BTreeMap<String, u64>,
}

pub fn quality_preset_to_key(preset: StreamQualityPreset) -> &'static str {
    match preset {
        StreamQualityPreset::Original => "original",
        StreamQualityPreset::Ultra => "ultra",
        StreamQualityPreset::Balanced => "balanced",
        StreamQualityPreset::Smooth => "smooth",
        StreamQualityPreset::Auto => "auto",
        _ => "auto",
    }
}

pub fn quality_preset_from_key(raw: &str) -> StreamQualityPreset {
    match raw.trim().to_ascii_lowercase().as_str() {
        "original" => StreamQualityPreset::Original,
        "ultra" => StreamQualityPreset::Ultra,
        "balanced" => StreamQualityPreset::Balanced,
        "smooth" => StreamQualityPreset::Smooth,
        _ => StreamQualityPreset::Auto,
    }
}

pub fn codec_pref_to_key(pref: CodecPref) -> &'static str {
    match pref {
        CodecPref::AutoH264 => "auto_h264",
        CodecPref::LosslessZlib => "lossless_zlib",
    }
}

pub fn codec_pref_from_key(raw: &str) -> CodecPref {
    match raw.trim().to_ascii_lowercase().as_str() {
        "lossless_zlib" => CodecPref::LosslessZlib,
        _ => CodecPref::AutoH264,
    }
}

pub fn scale_mode_to_key(mode: ScaleMode) -> &'static str {
    match mode {
        ScaleMode::Fit => "fit",
        ScaleMode::OneToOne => "one_to_one",
    }
}

pub fn scale_mode_from_key(raw: &str) -> ScaleMode {
    match raw.trim().to_ascii_lowercase().as_str() {
        "one_to_one" => ScaleMode::OneToOne,
        _ => ScaleMode::Fit,
    }
}

fn use_ram_only_store() -> bool {
    kuku_remote::portable::is_portable_mode() || kuku_remote::portable::is_read_only_portable()
}

fn portable_ram_slot() -> &'static Mutex<LiteHostDisplayPrefsStore> {
    PORTABLE_RAM_PREFS.get_or_init(|| Mutex::new(LiteHostDisplayPrefsStore::default()))
}

fn store_io_lock() -> &'static Mutex<()> {
    STORE_IO_LOCK.get_or_init(|| Mutex::new(()))
}

/// Clears any in-RAM portable host display preferences (`docs/22` zero-host-trace).
/// Strictly follows lock order `STORE_IO_LOCK` -> `PORTABLE_RAM_PREFS` (no external calls).
pub fn clear_portable_ram_host_display_prefs() {
    let _io = store_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    if let Ok(mut g) = portable_ram_slot().lock() {
        *g = LiteHostDisplayPrefsStore::default();
    }
}

fn prefs_path(data_dir: &Path) -> PathBuf {
    data_dir.join(PREFS_FILE_NAME)
}

fn prune_store_lru(store: &mut LiteHostDisplayPrefsStore) {
    if store.by_host.len() > MAX_LITE_HOST_DISPLAY_PREFS_ENTRIES {
        let mut entries: Vec<(String, u64)> = store
            .by_host
            .iter()
            .map(|(k, v)| (k.clone(), v.updated_at_ms))
            .collect();
        entries.sort_by_key(|(_, ts)| *ts);
        let remove_count = store.by_host.len() - MAX_LITE_HOST_DISPLAY_PREFS_ENTRIES;
        for (k, _) in entries.into_iter().take(remove_count) {
            store.by_host.remove(&k);
        }
    }
    if store.deleted_resolution_keys.len() > MAX_SYNC_KEYS {
        let mut entries: Vec<(String, u64)> = store
            .deleted_resolution_keys
            .iter()
            .map(|(k, v)| (k.clone(), *v))
            .collect();
        entries.sort_by_key(|(_, ts)| *ts);
        let drop_n = store.deleted_resolution_keys.len() - MAX_SYNC_KEYS;
        for (k, _) in entries.into_iter().take(drop_n) {
            store.deleted_resolution_keys.remove(&k);
        }
    }
}

fn load_store_unlocked(data_dir: &Path) -> LiteHostDisplayPrefsStore {
    if use_ram_only_store() {
        return portable_ram_slot()
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
    }
    let Ok(raw) = std::fs::read_to_string(prefs_path(data_dir)) else {
        return LiteHostDisplayPrefsStore::default();
    };
    serde_json::from_str::<LiteHostDisplayPrefsStore>(&raw).unwrap_or_default()
}

fn load_store(data_dir: &Path) -> LiteHostDisplayPrefsStore {
    let _io = store_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    load_store_unlocked(data_dir)
}

fn save_store_atomic_unlocked(data_dir: &Path, store: &mut LiteHostDisplayPrefsStore) {
    prune_store_lru(store);
    if use_ram_only_store() {
        if let Ok(mut g) = portable_ram_slot().lock() {
            *g = store.clone();
        }
        return;
    }
    let _ = std::fs::create_dir_all(data_dir);
    let path = prefs_path(data_dir);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = data_dir.join(format!("{PREFS_FILE_NAME}.{}.{seq}.tmp", std::process::id()));
    if let Ok(bytes) = serde_json::to_vec_pretty(store)
        && std::fs::write(&tmp, &bytes).is_ok()
        && std::fs::rename(&tmp, &path).is_err()
    {
        let _ = std::fs::write(&path, &bytes);
        let _ = std::fs::remove_file(&tmp);
    }
}

#[cfg(test)]
fn save_store_atomic(data_dir: &Path, store: &mut LiteHostDisplayPrefsStore) {
    let _io = store_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    save_store_atomic_unlocked(data_dir, store);
}

pub fn load_lite_host_display_prefs(data_dir: &Path, host_id: &str) -> Option<LiteHostDisplayPrefs> {
    let key = host_id.trim();
    if key.is_empty() {
        return None;
    }
    load_store(data_dir).by_host.remove(key)
}

pub fn save_lite_host_display_prefs(
    data_dir: &Path,
    host_id: &str,
    mut prefs: LiteHostDisplayPrefs,
) {
    let key = host_id.trim();
    if key.is_empty() {
        return;
    }
    prefs.max_fps = prefs.max_fps.clamp(15, 240);
    prefs.updated_at_ms = kuku_remote::now_epoch_ms();
    let _io = store_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(data_dir);
    store.by_host.insert(key.to_owned(), prefs);
    save_store_atomic_unlocked(data_dir, &mut store);
}

pub fn update_lite_host_display_resolution(
    data_dir: &Path,
    host_id: &str,
    width: u32,
    height: u32,
    hi_dpi: Option<bool>,
    scale_percent: Option<u32>,
) {
    let key = host_id.trim();
    if key.is_empty() {
        return;
    }
    let _io = store_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(data_dir);
    let mut entry = store.by_host.remove(key).unwrap_or_default();
    let now_ms = kuku_remote::now_epoch_ms();
    let res_key = resolution_policy_key(key, entry.selected_target_id.as_deref());
    if width > 0 && height > 0 {
        entry.display_res_width = Some(width);
        entry.display_res_height = Some(height);
        entry.display_res_hi_dpi = hi_dpi;
        entry.display_res_scale_percent = scale_percent;
        store.deleted_resolution_keys.remove(&res_key);
    } else {
        entry.display_res_width = None;
        entry.display_res_height = None;
        entry.display_res_hi_dpi = None;
        entry.display_res_scale_percent = None;
        store.deleted_resolution_keys.insert(res_key, now_ms);
    }
    entry.updated_at_ms = now_ms;
    store.by_host.insert(key.to_owned(), entry);
    save_store_atomic_unlocked(data_dir, &mut store);
}

pub fn load_lite_preferred_display_scope_on_connect(data_dir: &Path) -> bool {
    load_store(data_dir).last_display_scope_on_connect
}

pub fn save_lite_preferred_display_scope_on_connect(data_dir: &Path, on_connect: bool) {
    let _io = store_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(data_dir);
    store.last_display_scope_on_connect = on_connect;
    store.preferred_scope_updated_at_ms = kuku_remote::now_epoch_ms();
    save_store_atomic_unlocked(data_dir, &mut store);
}

pub fn load_lite_cloud_sync_opt_out(data_dir: &Path) -> bool {
    load_store(data_dir).local_cloud_sync_opt_out
}

pub fn set_lite_cloud_sync_opt_out(data_dir: &Path, opt_out: bool) {
    let _io = store_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(data_dir);
    if store.local_cloud_sync_opt_out == opt_out {
        return;
    }
    store.local_cloud_sync_opt_out = opt_out;
    save_store_atomic_unlocked(data_dir, &mut store);
}

fn resolution_policy_key(host_id: &str, target_id: Option<&str>) -> String {
    let tid = target_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("display-0");
    format!("{}::{tid}", host_id.trim())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedHostDisplayPrefEntryV1 {
    pub quality_preset: String,
    #[serde(default = "default_auto_codec")]
    pub preferred_codec: String,
    #[serde(default)]
    pub hybrid_gfx_enabled: bool,
    #[serde(default)]
    pub fps: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_bitrate_mbps: Option<f64>,
    #[serde(default)]
    pub yuv444: bool,
    #[serde(default)]
    pub data_saver: bool,
    #[serde(default = "default_fit_view")]
    pub view_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_physical_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_target_id: Option<String>,
    #[serde(default)]
    pub updated_at_ms: u64,
}

fn default_auto_codec() -> String {
    "auto".to_owned()
}

fn default_fit_view() -> String {
    "fit".to_owned()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedResolutionPolicyEntryV1 {
    #[serde(default = "default_on_connect")]
    pub mode: String,
    pub width: u32,
    pub height: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hi_dpi: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale_percent: Option<u32>,
    #[serde(default)]
    pub updated_at_ms: u64,
}

fn default_on_connect() -> String {
    "on_connect".to_owned()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSystemScaleEntryV1 {
    pub scale_percent: u32,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSessionPrefsBundleV1 {
    #[serde(default = "default_bundle_v1")]
    pub v: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_resolution_scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_resolution_scope_updated_at_ms: Option<u64>,
    #[serde(default)]
    pub stage_by_host: BTreeMap<String, SyncedHostDisplayPrefEntryV1>,
    #[serde(default)]
    pub resolution_by_key: BTreeMap<String, SyncedResolutionPolicyEntryV1>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub deleted_resolution_keys: BTreeMap<String, u64>,
    #[serde(default)]
    pub scale_by_key: BTreeMap<String, SyncedSystemScaleEntryV1>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub deleted_scale_keys: BTreeMap<String, u64>,
}

fn default_bundle_v1() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSessionPrefsEnvelope {
    pub enabled: bool,
    pub auth_mode: String,
    #[serde(default)]
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encrypted_bundle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle: Option<SyncedSessionPrefsBundleV1>,
}

pub fn inspect_cloud_session_prefs_envelope(
    client_prefs_json: Option<&str>,
) -> Option<SyncedSessionPrefsEnvelope> {
    let raw = client_prefs_json?.trim();
    if raw.is_empty() {
        return None;
    }
    let val: serde_json::Value = serde_json::from_str(raw).ok()?;
    let sp = val.get("sessionPrefs")?;
    serde_json::from_value(sp.clone()).ok()
}

pub fn export_lite_session_prefs_bundle(data_dir: &Path) -> SyncedSessionPrefsBundleV1 {
    let store = load_store(data_dir);
    let mut bundle = SyncedSessionPrefsBundleV1 {
        v: 1,
        preferred_resolution_scope: Some(if store.last_display_scope_on_connect {
            "on_connect".to_owned()
        } else {
            "temporary".to_owned()
        }),
        preferred_resolution_scope_updated_at_ms: if store.preferred_scope_updated_at_ms > 0 {
            Some(store.preferred_scope_updated_at_ms)
        } else {
            None
        },
        ..Default::default()
    };

    let mut hosts: Vec<(&String, &LiteHostDisplayPrefs)> = store.by_host.iter().collect();
    hosts.sort_by_key(|a| std::cmp::Reverse(a.1.updated_at_ms));
    for (hid, p) in hosts.into_iter().take(MAX_SYNC_HOSTS) {
        let view_mode = if p.scale_mode == "one_to_one" {
            "original"
        } else {
            "fit"
        };
        let scale_mode = if p.scale_mode == "one_to_one" {
            "actual_1_1"
        } else {
            "adaptive"
        };
        bundle.stage_by_host.insert(
            hid.clone(),
            SyncedHostDisplayPrefEntryV1 {
                quality_preset: p.quality_preset.clone(),
                preferred_codec: "auto".to_owned(),
                hybrid_gfx_enabled: p.codec_pref == "lossless_zlib",
                fps: Some(p.max_fps.clamp(15, 240)),
                custom_bitrate_mbps: None,
                yuv444: p.yuv444_enabled,
                data_saver: p.data_saver,
                view_mode: view_mode.to_owned(),
                scale_mode: Some(scale_mode.to_owned()),
                custom_physical_scale: None,
                selected_target_id: p.selected_target_id.clone(),
                updated_at_ms: p.updated_at_ms,
            },
        );
        if let (Some(w), Some(h)) = (p.display_res_width, p.display_res_height)
            && w > 0
            && h > 0
        {
            let rkey = resolution_policy_key(hid, p.selected_target_id.as_deref());
            bundle.resolution_by_key.insert(
                rkey,
                SyncedResolutionPolicyEntryV1 {
                    mode: "on_connect".to_owned(),
                    width: w,
                    height: h,
                    hi_dpi: p.display_res_hi_dpi,
                    scale_percent: p.display_res_scale_percent,
                    updated_at_ms: p.updated_at_ms,
                },
            );
        }
    }
    for (k, ts) in store.deleted_resolution_keys.iter().take(MAX_SYNC_KEYS) {
        bundle.deleted_resolution_keys.insert(k.clone(), *ts);
    }
    bundle
}

pub fn merge_cloud_session_prefs_into_lite(
    data_dir: &Path,
    bundle: &SyncedSessionPrefsBundleV1,
) -> usize {
    let _io = store_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(data_dir);
    let mut updated = 0usize;

    if let Some(ref scope) = bundle.preferred_resolution_scope
        && let Some(ts) = bundle.preferred_resolution_scope_updated_at_ms
        && ts > store.preferred_scope_updated_at_ms
    {
        store.last_display_scope_on_connect = scope == "on_connect";
        store.preferred_scope_updated_at_ms = ts;
        updated += 1;
    }

    for (hid, rem) in &bundle.stage_by_host {
        let key = hid.trim();
        if key.is_empty() {
            continue;
        }
        let local_ts = store.by_host.get(key).map(|p| p.updated_at_ms).unwrap_or(0);
        if rem.updated_at_ms <= local_ts && local_ts > 0 {
            continue;
        }
        let mut entry = store.by_host.get(key).cloned().unwrap_or_default();
        entry.quality_preset = rem.quality_preset.clone();
        entry.codec_pref = if rem.hybrid_gfx_enabled {
            "lossless_zlib".to_owned()
        } else {
            "auto_h264".to_owned()
        };
        if let Some(fps) = rem.fps {
            entry.max_fps = fps.clamp(15, 240);
        }
        entry.scale_mode = if rem.view_mode == "original"
            || rem.scale_mode.as_deref() == Some("actual_1_1")
        {
            "one_to_one".to_owned()
        } else {
            "fit".to_owned()
        };
        entry.yuv444_enabled = rem.yuv444;
        entry.data_saver = rem.data_saver;
        if rem.selected_target_id.is_some() {
            entry.selected_target_id = rem.selected_target_id.clone();
        }
        entry.updated_at_ms = rem.updated_at_ms;
        store.by_host.insert(key.to_owned(), entry);
        updated += 1;
    }

    for (rkey, del_ts) in &bundle.deleted_resolution_keys {
        if *del_ts > store.deleted_resolution_keys.get(rkey).copied().unwrap_or(0) {
            store.deleted_resolution_keys.insert(rkey.clone(), *del_ts);
        }
        if let Some((hid, _)) = rkey.split_once("::")
            && let Some(entry) = store.by_host.get_mut(hid)
            && *del_ts >= entry.updated_at_ms
        {
            entry.display_res_width = None;
            entry.display_res_height = None;
            entry.display_res_hi_dpi = None;
            entry.display_res_scale_percent = None;
            updated += 1;
        }
    }

    for (rkey, rem_res) in &bundle.resolution_by_key {
        let del_ts = store.deleted_resolution_keys.get(rkey).copied().unwrap_or(0);
        if del_ts > 0 && del_ts >= rem_res.updated_at_ms {
            continue;
        }
        let Some((hid, tid)) = rkey.split_once("::") else {
            continue;
        };
        let entry = store.by_host.entry(hid.to_owned()).or_default();
        if rem_res.updated_at_ms >= entry.updated_at_ms || entry.display_res_width.is_none() {
            entry.display_res_width = Some(rem_res.width);
            entry.display_res_height = Some(rem_res.height);
            entry.display_res_hi_dpi = rem_res.hi_dpi;
            entry.display_res_scale_percent = rem_res.scale_percent;
            if entry.selected_target_id.is_none() && !tid.is_empty() {
                entry.selected_target_id = Some(tid.to_owned());
            }
            store.deleted_resolution_keys.remove(rkey);
            updated += 1;
        }
    }

    if updated > 0 {
        save_store_atomic_unlocked(data_dir, &mut store);
    }
    updated
}

pub fn build_updated_client_prefs_json_with_session_sync(
    existing_client_prefs_json: Option<&str>,
    data_dir: &Path,
    enabled: bool,
    auth_mode: &str,
    passphrase: Option<&str>,
    wipe_cloud_copy: bool,
) -> Result<String, String> {
    let mut root: serde_json::Map<String, serde_json::Value> = existing_client_prefs_json
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if !root.contains_key("version") {
        root.insert("version".to_owned(), serde_json::json!(1));
    }
    let now_ms = kuku_remote::now_epoch_ms();
    root.insert("updatedAtMs".to_owned(), serde_json::json!(now_ms));

    let env = if !enabled {
        let _ = wipe_cloud_copy;
        SyncedSessionPrefsEnvelope {
            enabled: false,
            auth_mode: if auth_mode == "totp" {
                "totp".to_owned()
            } else {
                "passphrase".to_owned()
            },
            updated_at_ms: now_ms,
            encrypted_bundle: None,
            bundle: None,
        }
    } else if auth_mode == "totp" {
        let bundle = export_lite_session_prefs_bundle(data_dir);
        SyncedSessionPrefsEnvelope {
            enabled: true,
            auth_mode: "totp".to_owned(),
            updated_at_ms: now_ms,
            encrypted_bundle: None,
            bundle: Some(bundle),
        }
    } else {
        let clean_pass = passphrase.map(str::trim).unwrap_or("");
        let bundle = export_lite_session_prefs_bundle(data_dir);
        let bundle_json = serde_json::to_string(&bundle)
            .map_err(|e| format!("failed to serialize session prefs bundle: {e}"))?;
        let encrypted = kuku_remote::encrypt_session_prefs_bundle(&bundle_json, clean_pass)?;
        SyncedSessionPrefsEnvelope {
            enabled: true,
            auth_mode: "passphrase".to_owned(),
            updated_at_ms: now_ms,
            encrypted_bundle: Some(encrypted),
            bundle: None,
        }
    };

    root.insert(
        "sessionPrefs".to_owned(),
        serde_json::to_value(&env).map_err(|e| format!("failed to encode sessionPrefs: {e}"))?,
    );

    let mut out =
        serde_json::to_string(&root).map_err(|e| format!("failed to serialize client_prefs: {e}"))?;
    while out.len() > MAX_CLOUD_CLIENT_PREFS_BYTES {
        let removed = if let Some(serde_json::Value::Object(sp)) = root.get_mut("sessionPrefs")
            && let Some(serde_json::Value::Object(b)) = sp.get_mut("bundle")
            && let Some(serde_json::Value::Object(stage)) = b.get_mut("stageByHost")
            && let Some(oldest_key) = stage
                .iter()
                .min_by_key(|(_, v)| {
                    v.get("updatedAtMs")
                        .and_then(serde_json::Value::as_u64)
                        .unwrap_or(0)
                })
                .map(|(k, _)| k.clone())
        {
            stage.remove(&oldest_key);
            true
        } else {
            false
        };
        if !removed {
            break;
        }
        out = serde_json::to_string(&root)
            .map_err(|e| format!("failed to serialize client_prefs: {e}"))?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kuku-lite-host-prefs-{tag}-{}-{}",
            std::process::id(),
            kuku_remote::now_epoch_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn roundtrip_and_resolution_clear_work() {
        let dir = temp_dir("roundtrip");
        assert!(load_lite_host_display_prefs(&dir, "host-a").is_none());

        save_lite_host_display_prefs(
            &dir,
            "host-a",
            LiteHostDisplayPrefs {
                quality_preset: quality_preset_to_key(StreamQualityPreset::Ultra).to_owned(),
                codec_pref: codec_pref_to_key(CodecPref::AutoH264).to_owned(),
                max_fps: 30,
                scale_mode: scale_mode_to_key(ScaleMode::OneToOne).to_owned(),
                yuv444_enabled: true,
                data_saver: false,
                selected_target_id: Some("display-2".to_owned()),
                display_res_width: Some(1920),
                display_res_height: Some(1080),
                display_res_hi_dpi: Some(true),
                display_res_scale_percent: Some(125),
                updated_at_ms: 0,
            },
        );

        let loaded = load_lite_host_display_prefs(&dir, "host-a").unwrap();
        assert_eq!(quality_preset_from_key(&loaded.quality_preset), StreamQualityPreset::Ultra);
        assert_eq!(codec_pref_from_key(&loaded.codec_pref), CodecPref::AutoH264);
        assert_eq!(loaded.max_fps, 30);
        assert_eq!(scale_mode_from_key(&loaded.scale_mode), ScaleMode::OneToOne);
        assert!(loaded.yuv444_enabled);
        assert!(!loaded.data_saver);
        assert_eq!(loaded.display_res_width, Some(1920));
        assert_eq!(loaded.display_res_height, Some(1080));
        assert_eq!(loaded.display_res_hi_dpi, Some(true));
        assert_eq!(loaded.display_res_scale_percent, Some(125));
        assert_eq!(loaded.selected_target_id.as_deref(), Some("display-2"));

        update_lite_host_display_resolution(&dir, "host-a", 0, 0, None, None);
        let cleared = load_lite_host_display_prefs(&dir, "host-a").unwrap();
        assert_eq!(cleared.display_res_width, None);
        assert_eq!(cleared.display_res_height, None);
        assert_eq!(cleared.max_fps, 30);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cloud_sync_bundle_roundtrip_and_lww_merge_work() {
        let dir_a = temp_dir("sync-a");
        let dir_b = temp_dir("sync-b");
        save_lite_host_display_prefs(
            &dir_a,
            "host-1",
            LiteHostDisplayPrefs {
                quality_preset: "ultra".to_owned(),
                codec_pref: "lossless_zlib".to_owned(),
                max_fps: 120,
                scale_mode: "one_to_one".to_owned(),
                yuv444_enabled: true,
                data_saver: false,
                selected_target_id: Some("mon-2".to_owned()),
                display_res_width: Some(2560),
                display_res_height: Some(1440),
                display_res_hi_dpi: None,
                display_res_scale_percent: Some(125),
                updated_at_ms: 0,
            },
        );
        save_lite_preferred_display_scope_on_connect(&dir_a, true);

        let existing = r#"{"version":1,"devices":{"d1":{"remark":"Home","updatedAtMs":10}}}"#;
        let json_enc = build_updated_client_prefs_json_with_session_sync(
            Some(existing),
            &dir_a,
            true,
            "passphrase",
            Some("Sync-Pass-1234"),
            false,
        )
        .expect("build encrypted prefs");
        assert!(json_enc.contains("\"devices\""));
        let env = inspect_cloud_session_prefs_envelope(Some(&json_enc)).expect("inspect env");
        assert!(env.enabled);
        assert_eq!(env.auth_mode, "passphrase");
        let enc_str = env.encrypted_bundle.expect("encrypted bundle");
        let dec_json =
            kuku_remote::decrypt_session_prefs_bundle(&enc_str, "Sync-Pass-1234").expect("decrypt");
        let bundle: SyncedSessionPrefsBundleV1 = serde_json::from_str(&dec_json).unwrap();
        assert!(merge_cloud_session_prefs_into_lite(&dir_b, &bundle) > 0);
        let merged = load_lite_host_display_prefs(&dir_b, "host-1").unwrap();
        assert_eq!(merged.quality_preset, "ultra");
        assert_eq!(merged.codec_pref, "lossless_zlib");
        assert_eq!(merged.max_fps, 120);
        assert_eq!(merged.selected_target_id.as_deref(), Some("mon-2"));
        assert_eq!(merged.display_res_width, Some(2560));
        assert!(load_lite_preferred_display_scope_on_connect(&dir_b));

        let _ = std::fs::remove_dir_all(&dir_a);
        let _ = std::fs::remove_dir_all(&dir_b);
    }

    #[test]
    fn portable_ram_slot_clears_without_touching_disk() {
        {
            let mut g = portable_ram_slot().lock().unwrap();
            g.by_host.insert(
                "ram-host".to_owned(),
                LiteHostDisplayPrefs {
                    max_fps: 144,
                    selected_target_id: Some("display-9".to_owned()),
                    updated_at_ms: 42,
                    ..Default::default()
                },
            );
            g.last_display_scope_on_connect = true;
        }
        clear_portable_ram_host_display_prefs();
        let g = portable_ram_slot().lock().unwrap();
        assert!(g.by_host.is_empty());
        assert!(!g.last_display_scope_on_connect);
    }

    #[test]
    fn concurrent_store_writes_and_opt_out_never_race_or_corrupt() {
        let dir = temp_dir("concurrent");
        std::thread::scope(|s| {
            for t in 0..4u32 {
                let d = dir.clone();
                s.spawn(move || {
                    for i in 0..10u32 {
                        let hid = format!("h-{t}-{i}");
                        save_lite_host_display_prefs(
                            &d,
                            &hid,
                            LiteHostDisplayPrefs {
                                max_fps: 60,
                                ..Default::default()
                            },
                        );
                        update_lite_host_display_resolution(&d, &hid, 1920, 1080, None, None);
                        set_lite_cloud_sync_opt_out(&d, i % 2 == 0);
                    }
                });
            }
        });
        let loaded = load_store(&dir);
        assert_eq!(loaded.by_host.len(), 40);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lru_evicts_oldest_entries_beyond_cap() {
        let dir = temp_dir("lru");
        let mut store = LiteHostDisplayPrefsStore::default();
        for i in 0..135u64 {
            store.by_host.insert(
                format!("host-{i:03}"),
                LiteHostDisplayPrefs {
                    max_fps: 60,
                    updated_at_ms: i + 1,
                    ..Default::default()
                },
            );
        }
        save_store_atomic(&dir, &mut store);
        assert_eq!(store.by_host.len(), MAX_LITE_HOST_DISPLAY_PREFS_ENTRIES);
        assert!(!store.by_host.contains_key("host-000"));
        assert!(!store.by_host.contains_key("host-006"));
        assert!(store.by_host.contains_key("host-007"));
        assert!(store.by_host.contains_key("host-134"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
