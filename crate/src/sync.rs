//! Two-Plane Encrypted Account & Settings Sync (`docs/22` §5):
//! - Plane A (`SyncPrefsV2Payload`): Field-level LWW-Map for non-sensitive preferences across all devices.
//! - Plane B (`EncryptedVaultSyncPayload`): Zero-knowledge ChaCha20-Poly1305 E2EE vault with
//!   CRDT/LWW tombstone merge on `409 Conflict` and `SyncKeyringPayload` (`piv_or_passphrase` / `hardware_only`).

use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};

use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use kuku_proto::{
    EncryptedVaultSyncPayload, SelfHostedRelayNode, SyncKeyringPayload, SyncKeyslotEntry,
    SyncKeyslotKind, SyncPolicy, SyncPrefField, SyncPrefsV2Payload, hex_decode_vec, hex_encode,
};
use rand::RngCore;
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::piv::apdu::PivSlot;
use crate::piv::envelope::{
    build_passphrase_keyslot, build_piv_keyslot, unwrap_32_hex_key_piv_ecdh,
    unwrap_32_key_argon2id,
};
use crate::piv::{PivCardTransport, sha256_hex_bytes};
use crate::system_proxy::NetworkProxySettings;
use crate::vault::SavedHostBookmark;
use crate::{StandbySelfHostedConfig, zeroize_bytes};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncRecordMeta {
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct VaultSyncBookmarkItem {
    pub bookmark: SavedHostBookmark,
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct VaultSyncRelayItem {
    pub relay: SelfHostedRelayNode,
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct VaultSyncDocument {
    pub schema_version: u32,
    #[serde(default)]
    pub bookmarks: BTreeMap<String, VaultSyncBookmarkItem>,
    #[serde(default)]
    pub self_hosted_relays: BTreeMap<String, VaultSyncRelayItem>,
    #[serde(default)]
    pub standby_self_hosted: Option<StandbySelfHostedConfig>,
    #[serde(default)]
    pub standby_updated_at_ms: u64,
    #[serde(default)]
    pub network_proxy: Option<NetworkProxySettings>,
    #[serde(default)]
    pub network_proxy_updated_at_ms: u64,
    #[serde(default)]
    pub port_mapping_rules_json: Option<String>,
    #[serde(default)]
    pub port_mapping_updated_at_ms: u64,
    #[serde(default)]
    pub updated_at_ms: u64,
}

/// Field-level LWW-Map merge for Plane A (`SyncPrefsV2Payload`).
pub fn merge_prefs_v2(
    local: &SyncPrefsV2Payload,
    remote: &SyncPrefsV2Payload,
) -> SyncPrefsV2Payload {
    let mut merged = BTreeMap::new();
    for (k, v) in &local.fields {
        merged.insert(k.clone(), v.clone());
    }
    for (k, rv) in &remote.fields {
        match merged.get(k) {
            Some(lv) if lv.updated_at_ms > rv.updated_at_ms => {}
            Some(lv) if lv.updated_at_ms == rv.updated_at_ms && lv.rev >= rv.rev => {}
            _ => {
                merged.insert(k.clone(), rv.clone());
            }
        }
    }
    let max_ts = merged
        .values()
        .map(|f| f.updated_at_ms)
        .max()
        .unwrap_or(local.updated_at_ms.max(remote.updated_at_ms));
    SyncPrefsV2Payload {
        version: local.version.max(remote.version).max(2),
        updated_at_ms: max_ts,
        fields: merged,
    }
}

pub fn set_pref_v2_field(
    prefs: &mut SyncPrefsV2Payload,
    key: &str,
    value: serde_json::Value,
    now_ms: u64,
) {
    let next_rev = prefs
        .fields
        .get(key)
        .map(|f| f.rev.saturating_add(1))
        .unwrap_or(1);
    prefs.fields.insert(
        key.to_owned(),
        SyncPrefField {
            value,
            updated_at_ms: now_ms,
            rev: next_rev,
        },
    );
    prefs.version = prefs.version.max(2);
    prefs.updated_at_ms = prefs.updated_at_ms.max(now_ms);
}

/// Per-record CRDT/LWW merge with `deleted_at_ms` tombstones for Plane B E2EE Vault (`409 Conflict` safe).
pub fn merge_vault_sync_documents(
    local: &VaultSyncDocument,
    remote: &VaultSyncDocument,
) -> VaultSyncDocument {
    let mut out = VaultSyncDocument {
        schema_version: local.schema_version.max(remote.schema_version).max(1),
        ..Default::default()
    };

    let mut bm_map: HashMap<String, VaultSyncBookmarkItem> = HashMap::new();
    for (id, item) in &local.bookmarks {
        bm_map.insert(id.clone(), item.clone());
    }
    for (id, r_item) in &remote.bookmarks {
        match bm_map.get(id) {
            Some(l_item) if l_item.updated_at_ms > r_item.updated_at_ms => {}
            Some(l_item)
                if l_item.updated_at_ms == r_item.updated_at_ms
                    && l_item.deleted_at_ms.is_some()
                    && r_item.deleted_at_ms.is_none() => {}
            _ => {
                bm_map.insert(id.clone(), r_item.clone());
            }
        }
    }
    out.bookmarks = bm_map.into_iter().collect();

    let mut relay_map: HashMap<String, VaultSyncRelayItem> = HashMap::new();
    for (id, item) in &local.self_hosted_relays {
        relay_map.insert(id.clone(), item.clone());
    }
    for (id, r_item) in &remote.self_hosted_relays {
        match relay_map.get(id) {
            Some(l_item) if l_item.updated_at_ms > r_item.updated_at_ms => {}
            _ => {
                relay_map.insert(id.clone(), r_item.clone());
            }
        }
    }
    out.self_hosted_relays = relay_map.into_iter().collect();

    if remote.standby_updated_at_ms > local.standby_updated_at_ms {
        out.standby_self_hosted = remote.standby_self_hosted.clone();
        out.standby_updated_at_ms = remote.standby_updated_at_ms;
    } else {
        out.standby_self_hosted = local.standby_self_hosted.clone();
        out.standby_updated_at_ms = local.standby_updated_at_ms;
    }

    if remote.network_proxy_updated_at_ms > local.network_proxy_updated_at_ms {
        out.network_proxy = remote.network_proxy.clone();
        out.network_proxy_updated_at_ms = remote.network_proxy_updated_at_ms;
    } else {
        out.network_proxy = local.network_proxy.clone();
        out.network_proxy_updated_at_ms = local.network_proxy_updated_at_ms;
    }

    if remote.port_mapping_updated_at_ms > local.port_mapping_updated_at_ms {
        out.port_mapping_rules_json = remote.port_mapping_rules_json.clone();
        out.port_mapping_updated_at_ms = remote.port_mapping_updated_at_ms;
    } else {
        out.port_mapping_rules_json = local.port_mapping_rules_json.clone();
        out.port_mapping_updated_at_ms = local.port_mapping_updated_at_ms;
    }

    out.updated_at_ms = local.updated_at_ms.max(remote.updated_at_ms);
    out
}

pub fn seal_sync_vault(
    sync_dek: &[u8; 32],
    keyring_version: u32,
    revision: u64,
    doc: &VaultSyncDocument,
    now_ms: u64,
) -> Result<EncryptedVaultSyncPayload, String> {
    let json = serde_json::to_vec(doc)
        .map_err(|e| format!("serialize VaultSyncDocument failed: {e}"))?;
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
    enc.write_all(&json)
        .map_err(|e| format!("compress sync vault failed: {e}"))?;
    let compressed = enc
        .finish()
        .map_err(|e| format!("finish sync vault compress failed: {e}"))?;

    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill_bytes(&mut nonce_bytes);
    let aad = format!("kuku-sync-vault-v1|{keyring_version}");
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, sync_dek)
        .map_err(|_| "invalid sync_dek".to_owned())?;
    let key = LessSafeKey::new(unbound);
    let mut buf = compressed;
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce_bytes),
        Aad::from(aad.as_bytes()),
        &mut buf,
    )
    .map_err(|_| "sync vault AEAD seal failed".to_owned())?;

    let mut wire = Vec::with_capacity(12 + buf.len());
    wire.extend_from_slice(&nonce_bytes);
    wire.extend_from_slice(&buf);
    let payload_sha256 = sha256_hex_bytes(&wire);
    let ciphertext_b64 = encode_base64_standard(&wire);

    Ok(EncryptedVaultSyncPayload {
        revision,
        keyring_version,
        ciphertext_b64,
        payload_sha256,
        updated_at_ms: now_ms,
    })
}

pub fn open_sync_vault(
    sync_dek: &[u8; 32],
    payload: &EncryptedVaultSyncPayload,
) -> Result<VaultSyncDocument, String> {
    if payload.ciphertext_b64.trim().is_empty() {
        return Ok(VaultSyncDocument::default());
    }
    let wire = decode_base64_standard(&payload.ciphertext_b64)?;
    if !payload.payload_sha256.trim().is_empty() {
        let actual_sha = hex_encode(&Sha256::digest(&wire));
        if actual_sha != payload.payload_sha256.trim().to_ascii_lowercase() {
            return Err("sync vault SHA-256 checksum mismatch".into());
        }
    }
    if wire.len() < 12 + 16 {
        return Err("sync vault ciphertext truncated".into());
    }
    let nonce_bytes: [u8; 12] = wire[..12].try_into().unwrap();
    let mut ct = wire[12..].to_vec();
    let aad = format!("kuku-sync-vault-v1|{}", payload.keyring_version);
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, sync_dek)
        .map_err(|_| "invalid sync_dek".to_owned())?;
    let key = LessSafeKey::new(unbound);
    let compressed = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce_bytes),
            Aad::from(aad.as_bytes()),
            &mut ct,
        )
        .map_err(|_| "sync vault AEAD decryption failed".to_owned())?;

    let mut dec = ZlibDecoder::new(&compressed[..]);
    let mut json = Vec::new();
    dec.read_to_end(&mut json)
        .map_err(|e| format!("decompress sync vault failed: {e}"))?;
    serde_json::from_slice(&json).map_err(|e| format!("parse VaultSyncDocument failed: {e}"))
}

pub fn sync_dek_wrap_context(keyring_version: u32) -> String {
    format!("kuku-sync-dek-v1|{keyring_version}")
}

pub fn unwrap_sync_dek_with_piv(
    card: &mut dyn PivCardTransport,
    key_id: &str,
    default_km_slot: PivSlot,
    keyring: &SyncKeyringPayload,
) -> Result<[u8; 32], String> {
    let slot = keyring
        .keyslots
        .iter()
        .find(|ks| {
            ks.kind == SyncKeyslotKind::PivEcdhP256
                && (ks.piv_key_id.as_deref() == Some(key_id) || key_id.is_empty())
        })
        .ok_or_else(|| "云端密钥环中未找到当前安全密钥的 Keyslot".to_owned())?;
    let km_slot = slot
        .piv_slot
        .as_deref()
        .and_then(PivSlot::parse_str)
        .unwrap_or(default_km_slot);
    let epk_hex = slot
        .ephemeral_pub_hex
        .as_deref()
        .ok_or_else(|| "SyncKeyring slot missing ephemeral_pub_hex".to_owned())?;
    unwrap_32_hex_key_piv_ecdh(
        card,
        km_slot,
        &sync_dek_wrap_context(keyring.keyring_version),
        epk_hex,
        &slot.wrapped_sync_dek,
    )
}

pub fn unwrap_sync_dek_with_passphrase(
    passphrase: &str,
    keyring: &SyncKeyringPayload,
) -> Result<[u8; 32], String> {
    if keyring.sync_policy == SyncPolicy::HardwareOnly {
        return Err("当前账号已启用仅硬件安全密钥策略 (hardware_only)，禁止使用口令解封".into());
    }
    let slot = keyring
        .keyslots
        .iter()
        .find(|ks| ks.kind == SyncKeyslotKind::Argon2idPassphrase)
        .ok_or_else(|| "云端密钥环未配置同步恢复口令槽位".to_owned())?;
    let salt_hex = slot
        .kdf_salt_hex
        .as_deref()
        .ok_or_else(|| "passphrase slot missing kdf_salt_hex".to_owned())?;
    unwrap_32_key_argon2id(
        passphrase,
        &sync_dek_wrap_context(keyring.keyring_version),
        salt_hex,
        slot.kdf_m_kib.unwrap_or(65_536),
        slot.kdf_t.unwrap_or(3),
        slot.kdf_p.unwrap_or(1),
        &slot.wrapped_sync_dek,
    )
}

/// Builds a fresh `SyncKeyringPayload` (`piv_or_passphrase` by default) wrapping `sync_dek`.
pub fn build_sync_keyring(
    keyring_version: u32,
    sync_policy: SyncPolicy,
    sync_dek: &[u8; 32],
    piv_recipients: &[(String, PivSlot, Vec<u8>)], // (key_id, km_slot, sec1_pub)
    passphrase: Option<&str>,
    now_ms: u64,
) -> Result<SyncKeyringPayload, String> {
    let ctx = sync_dek_wrap_context(keyring_version);
    let mut keyslots: Vec<SyncKeyslotEntry> = Vec::new();
    for (idx, (kid, km_slot, pub_sec1)) in piv_recipients.iter().enumerate() {
        let slot_id = if idx == 0 {
            "ks_piv_primary".to_owned()
        } else {
            format!("ks_piv_{idx}")
        };
        keyslots.push(build_piv_keyslot(
            &slot_id,
            kid,
            *km_slot,
            pub_sec1,
            &ctx,
            sync_dek,
        )?);
    }
    if sync_policy == SyncPolicy::PivOrPassphrase
        && let Some(pw) = passphrase.map(str::trim).filter(|s| !s.is_empty())
    {
        keyslots.push(build_passphrase_keyslot(
            "ks_sync_passphrase",
            pw,
            &ctx,
            sync_dek,
        )?);
    }
    if keyslots.is_empty() {
        return Err("密钥环至少需要一个有效接收者槽位".into());
    }
    Ok(SyncKeyringPayload {
        keyring_version,
        sync_policy,
        pending_dek_rotation: false,
        keyslots,
        updated_at_ms: now_ms,
    })
}

/// Rotates `SyncDEK -> SyncDEK'` (`keyring_version + 1`) across remaining active PIV keys
/// (and optional passphrase when policy permits) after key revocation (`docs/22` §5.3).
pub fn rotate_sync_dek_for_remaining_slots(
    old_keyring: &SyncKeyringPayload,
    active_piv_recipients: &[(String, PivSlot, Vec<u8>)],
    passphrase: Option<&str>,
    now_ms: u64,
) -> Result<([u8; 32], SyncKeyringPayload), String> {
    let mut new_dek = [0u8; 32];
    rand::rng().fill_bytes(&mut new_dek);
    let next_ver = old_keyring.keyring_version.saturating_add(1).max(1);
    let keyring = build_sync_keyring(
        next_ver,
        old_keyring.sync_policy,
        &new_dek,
        active_piv_recipients,
        passphrase,
        now_ms,
    )?;
    Ok((new_dek, keyring))
}

pub fn new_random_32() -> [u8; 32] {
    let mut k = [0u8; 32];
    rand::rng().fill_bytes(&mut k);
    k
}

pub fn encode_base64_standard(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn decode_base64_standard(input: &str) -> Result<Vec<u8>, String> {
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let cleaned: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if cleaned.is_empty() || !cleaned.len().is_multiple_of(4) {
        return Err("invalid base64 length".into());
    }
    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    for chunk in cleaned.as_chunks::<4>().0 {
        let a = val(chunk[0]).ok_or_else(|| "invalid base64 char".to_owned())?;
        let b = val(chunk[1]).ok_or_else(|| "invalid base64 char".to_owned())?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2]).ok_or_else(|| "invalid base64 char".to_owned())?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3]).ok_or_else(|| "invalid base64 char".to_owned())?;
                out.push((c << 6) | d);
            }
        } else if chunk[3] != b'=' {
            return Err("invalid base64 padding".into());
        }
    }
    Ok(out)
}

pub fn decode_32_hex(hex_str: &str) -> Result<[u8; 32], String> {
    let mut raw = hex_decode_vec(hex_str.trim())?;
    if raw.len() != 32 {
        zeroize_bytes(&mut raw);
        return Err("expected 32-byte hex key".into());
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&raw);
    zeroize_bytes(&mut raw);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::piv::{
        MockPivCard, generate_p256_keypair, select_piv_applet, verify_pin,
    };

    #[test]
    fn two_plane_lww_and_crdt_tombstone_merge_work_and_forward_secrecy_rotates() {
        // Plane A LWW merge
        let mut p_local = SyncPrefsV2Payload::default();
        set_pref_v2_field(&mut p_local, "theme", serde_json::json!("dark"), 200);
        set_pref_v2_field(&mut p_local, "lang", serde_json::json!("zh"), 100);

        let mut p_remote = SyncPrefsV2Payload::default();
        set_pref_v2_field(&mut p_remote, "theme", serde_json::json!("light"), 150);
        set_pref_v2_field(&mut p_remote, "lang", serde_json::json!("en"), 300);

        let p_merged = merge_prefs_v2(&p_local, &p_remote);
        assert_eq!(p_merged.fields["theme"].value, serde_json::json!("dark"));
        assert_eq!(p_merged.fields["lang"].value, serde_json::json!("en"));

        // Plane B CRDT tombstone merge
        let mut d_local = VaultSyncDocument::default();
        d_local.bookmarks.insert(
            "h1".into(),
            VaultSyncBookmarkItem {
                bookmark: SavedHostBookmark {
                    host_id: "h1".into(),
                    host_name: "Office".into(),
                    addr: "10.0.0.5:17580".into(),
                    security_pin: Some("9988".into()),
                    host_identity_pubkey_hex: None,
                },
                updated_at_ms: 100,
                deleted_at_ms: Some(100), // deleted locally at 100
            },
        );
        let mut d_remote = VaultSyncDocument::default();
        d_remote.bookmarks.insert(
            "h2".into(),
            VaultSyncBookmarkItem {
                bookmark: SavedHostBookmark {
                    host_id: "h2".into(),
                    host_name: "Home Mac".into(),
                    addr: "10.0.0.9:17580".into(),
                    security_pin: Some("1122".into()),
                    host_identity_pubkey_hex: None,
                },
                updated_at_ms: 200,
                deleted_at_ms: None,
            },
        );
        let d_merged = merge_vault_sync_documents(&d_local, &d_remote);
        assert_eq!(d_merged.bookmarks["h1"].deleted_at_ms, Some(100));
        assert_eq!(d_merged.bookmarks["h2"].bookmark.host_name, "Home Mac");

        // Keyring piv_or_passphrase + rotation forward secrecy
        let mut card_primary = MockPivCard::new("Primary", "111222");
        select_piv_applet(&mut card_primary).unwrap();
        verify_pin(&mut card_primary, "111222", 2, false).unwrap();
        let km1 = generate_p256_keypair(&mut card_primary, PivSlot::Slot9D).unwrap();

        let mut card_backup = MockPivCard::new("Backup", "333444");
        select_piv_applet(&mut card_backup).unwrap();
        verify_pin(&mut card_backup, "333444", 2, false).unwrap();
        let km2 = generate_p256_keypair(&mut card_backup, PivSlot::Slot9D).unwrap();

        let dek1 = new_random_32();
        let keyring1 = build_sync_keyring(
            1,
            SyncPolicy::PivOrPassphrase,
            &dek1,
            &[
                ("piv_1".into(), PivSlot::Slot9D, km1),
                ("piv_2".into(), PivSlot::Slot9D, km2.clone()),
            ],
            Some("PhoneSyncPass#1"),
            1000,
        )
        .unwrap();

        assert_eq!(
            unwrap_sync_dek_with_piv(&mut card_primary, "piv_1", PivSlot::Slot9D, &keyring1).unwrap(),
            dek1
        );
        assert_eq!(
            unwrap_sync_dek_with_passphrase("PhoneSyncPass#1", &keyring1).unwrap(),
            dek1
        );

        let sealed_v1 = seal_sync_vault(&dek1, keyring1.keyring_version, 1, &d_merged, 1000).unwrap();
        let reopened_v1 = open_sync_vault(&dek1, &sealed_v1).unwrap();
        assert_eq!(reopened_v1, d_merged);

        // Revoke piv_1 -> rotate to dek2 for piv_2 only
        let (dek2, keyring2) = rotate_sync_dek_for_remaining_slots(
            &keyring1,
            &[("piv_2".into(), PivSlot::Slot9D, km2)],
            Some("PhoneSyncPass#1"),
            2000,
        )
        .unwrap();
        assert_ne!(dek1, dek2);
        assert!(unwrap_sync_dek_with_piv(&mut card_primary, "piv_1", PivSlot::Slot9D, &keyring2).is_err());
        assert_eq!(
            unwrap_sync_dek_with_piv(&mut card_backup, "piv_2", PivSlot::Slot9D, &keyring2).unwrap(),
            dek2
        );
    }
}
