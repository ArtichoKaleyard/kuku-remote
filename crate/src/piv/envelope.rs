//! Multi-Keyslot `KKV1` encrypted portable vault (`vault.enc`), `KKPB1` on-card bootstrap
//! envelope (`0x5FC109`), and P-256 ECDH / Argon2id key wrapping (`docs/22` §4.3 & §5.2).

use std::collections::BTreeMap;
use std::io::{Read, Write};

use argon2::{Algorithm, Argon2, Params, Version};
use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use kuku_proto::{
    DeviceMeshLease, SyncKeyslotEntry, SyncKeyslotKind, SyncPrefsV2Payload, hex_decode_vec,
    hex_encode,
};
use rand::RngCore;
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey};
use ring::agreement::{ECDH_P256, EphemeralPrivateKey, UnparsedPublicKey, agree_ephemeral};
use ring::hkdf::{HKDF_SHA256, KeyType, Salt};
use ring::rand::SystemRandom;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::apdu::{PivCardTransport, PivSlot, ecdh_agree_p256};
use crate::vault::SavedHostBookmark;
use crate::{StandbySelfHostedConfig, zeroize_bytes};

pub const VAULT_MAGIC: &[u8; 4] = b"KKV1";
pub const BOOTSTRAP_MAGIC: &[u8; 5] = b"KKPB1";
pub const MAX_BOOTSTRAP_BYTES: usize = 1536;

struct Hkdf32;
impl KeyType for Hkdf32 {
    fn len(&self) -> usize {
        32
    }
}

fn aead_seal_with_key(
    key_32: &[u8; 32],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<([u8; 12], Vec<u8>), String> {
    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill_bytes(&mut nonce_bytes);
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, key_32)
        .map_err(|_| "invalid ChaCha20-Poly1305 key".to_owned())?;
    let key = LessSafeKey::new(unbound);
    let mut buf = plaintext.to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce_bytes),
        Aad::from(aad),
        &mut buf,
    )
    .map_err(|_| "ChaCha20-Poly1305 seal failed".to_owned())?;
    Ok((nonce_bytes, buf))
}

fn aead_open_with_key(
    key_32: &[u8; 32],
    aad: &[u8],
    nonce_bytes: &[u8; 12],
    ciphertext_and_tag: &[u8],
) -> Result<Vec<u8>, String> {
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, key_32)
        .map_err(|_| "invalid ChaCha20-Poly1305 key".to_owned())?;
    let key = LessSafeKey::new(unbound);
    let mut buf = ciphertext_and_tag.to_vec();
    let plain = key
        .open_in_place(
            Nonce::assume_unique_for_key(*nonce_bytes),
            Aad::from(aad),
            &mut buf,
        )
        .map_err(|_| "ChaCha20-Poly1305 authentication failed".to_owned())?;
    Ok(plain.to_vec())
}

fn hkdf_derive_32(ikm: &[u8], salt: &[u8], info: &[u8]) -> Result<[u8; 32], String> {
    let s = Salt::new(HKDF_SHA256, salt);
    let prk = s.extract(ikm);
    let info_slice = [info];
    let okm = prk
        .expand(&info_slice, Hkdf32)
        .map_err(|_| "HKDF expand failed".to_owned())?;
    let mut out = [0u8; 32];
    okm.fill(&mut out)
        .map_err(|_| "HKDF fill failed".to_owned())?;
    Ok(out)
}

pub fn wrap_32_hex_key_piv_p256(
    km_pubkey_sec1: &[u8],
    context_info: &str,
    target_key_32: &[u8; 32],
) -> Result<(String, String), String> {
    if km_pubkey_sec1.len() != 65 || km_pubkey_sec1[0] != 0x04 {
        return Err("PIV 9D/83 public key must be 65-byte SEC1 uncompressed point".into());
    }
    let rng = SystemRandom::new();
    let epk = EphemeralPrivateKey::generate(&ECDH_P256, &rng)
        .map_err(|_| "failed to generate ephemeral P-256 key".to_owned())?;
    let epk_pub = epk
        .compute_public_key()
        .map_err(|_| "failed to compute ephemeral P-256 public key".to_owned())?;
    let epk_pub_hex = hex_encode(epk_pub.as_ref());
    let peer = UnparsedPublicKey::new(&ECDH_P256, km_pubkey_sec1);
    let mut kek = agree_ephemeral(epk, &peer, |shared| {
        hkdf_derive_32(shared, epk_pub.as_ref(), context_info.as_bytes())
    })
    .map_err(|_| "P-256 ECDH key wrap failed".to_owned())??;

    let (nonce, ct) = aead_seal_with_key(&kek, context_info.as_bytes(), target_key_32)?;
    zeroize_bytes(&mut kek);
    let wrapped = format!("enc:v1:{}:{}", hex_encode(&nonce), hex_encode(&ct));
    Ok((epk_pub_hex, wrapped))
}

pub fn unwrap_32_hex_key_piv_ecdh(
    card: &mut dyn PivCardTransport,
    km_slot: PivSlot,
    context_info: &str,
    epk_pub_hex: &str,
    wrapped: &str,
) -> Result<[u8; 32], String> {
    let epk_pub = hex_decode_vec(epk_pub_hex.trim())
        .map_err(|e| format!("invalid ephemeral pubkey hex: {e}"))?;
    let mut shared = ecdh_agree_p256(card, km_slot, &epk_pub)?;
    let mut kek = hkdf_derive_32(&shared, &epk_pub, context_info.as_bytes())?;
    zeroize_bytes(&mut shared);

    let (nonce, ct) = parse_enc_v1(wrapped)?;
    let mut plain = aead_open_with_key(&kek, context_info.as_bytes(), &nonce, &ct)?;
    zeroize_bytes(&mut kek);
    if plain.len() != 32 {
        zeroize_bytes(&mut plain);
        return Err("unwrapped key is not 32 bytes".into());
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&plain);
    zeroize_bytes(&mut plain);
    Ok(out)
}

pub fn wrap_32_key_argon2id(
    passphrase: &str,
    context_info: &str,
    target_key_32: &[u8; 32],
) -> Result<(u32, u32, u32, String, String), String> {
    if passphrase.trim().len() < 6 {
        return Err("同步恢复口令长度至少 6 位".into());
    }
    let mut salt = [0u8; 16];
    rand::rng().fill_bytes(&mut salt);
    let (m_kib, t, p) = (65_536u32, 3u32, 1u32);
    let mut kek = derive_argon2id_key(passphrase, &salt, m_kib, t, p)?;
    let (nonce, ct) = aead_seal_with_key(&kek, context_info.as_bytes(), target_key_32)?;
    zeroize_bytes(&mut kek);
    let wrapped = format!("enc:v1:{}:{}", hex_encode(&nonce), hex_encode(&ct));
    Ok((m_kib, t, p, hex_encode(&salt), wrapped))
}

pub fn unwrap_32_key_argon2id(
    passphrase: &str,
    context_info: &str,
    salt_hex: &str,
    m_kib: u32,
    t: u32,
    p: u32,
    wrapped: &str,
) -> Result<[u8; 32], String> {
    let salt = hex_decode_vec(salt_hex.trim())
        .map_err(|e| format!("invalid argon2 salt hex: {e}"))?;
    let mut kek = derive_argon2id_key(passphrase, &salt, m_kib, t, p)?;
    let (nonce, ct) = parse_enc_v1(wrapped)?;
    let mut plain = aead_open_with_key(&kek, context_info.as_bytes(), &nonce, &ct)?;
    zeroize_bytes(&mut kek);
    if plain.len() != 32 {
        zeroize_bytes(&mut plain);
        return Err("unwrapped Argon2id key is not 32 bytes".into());
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&plain);
    zeroize_bytes(&mut plain);
    Ok(out)
}

fn derive_argon2id_key(
    passphrase: &str,
    salt: &[u8],
    m_kib: u32,
    t: u32,
    p: u32,
) -> Result<[u8; 32], String> {
    let params = Params::new(m_kib.clamp(1024, 262_144), t.clamp(1, 10), p.clamp(1, 8), Some(32))
        .map_err(|e| format!("invalid Argon2id params: {e}"))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; 32];
    argon2
        .hash_password_into(passphrase.as_bytes(), salt, &mut out)
        .map_err(|e| format!("Argon2id key derivation failed: {e}"))?;
    Ok(out)
}

fn parse_enc_v1(wrapped: &str) -> Result<([u8; 12], Vec<u8>), String> {
    let rest = wrapped
        .trim()
        .strip_prefix("enc:v1:")
        .ok_or_else(|| "missing enc:v1 prefix".to_owned())?;
    let (nonce_hex, ct_hex) = rest
        .split_once(':')
        .ok_or_else(|| "malformed enc:v1 ciphertext".to_owned())?;
    let nonce_vec = hex_decode_vec(nonce_hex).map_err(|e| format!("invalid nonce hex: {e}"))?;
    if nonce_vec.len() != 12 {
        return Err("nonce must be 12 bytes".into());
    }
    let mut nonce = [0u8; 12];
    nonce.copy_from_slice(&nonce_vec);
    let ct = hex_decode_vec(ct_hex).map_err(|e| format!("invalid ct hex: {e}"))?;
    Ok((nonce, ct))
}

// ============================================================================
// Portable Vault Container (`vault.enc`, `KKV1`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortableVaultHeader {
    pub vault_id: String,
    pub revision: u64,
    pub cipher: String,
    pub keyslots: Vec<SyncKeyslotEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PortableVaultPayload {
    #[serde(default)]
    pub bookmarks: Vec<SavedHostBookmark>,
    #[serde(default)]
    pub self_hosted_relays: Vec<kuku_proto::SelfHostedRelayNode>,
    #[serde(default)]
    pub standby_self_hosted: Option<StandbySelfHostedConfig>,
    #[serde(default)]
    pub network_proxy: crate::system_proxy::NetworkProxySettings,
    #[serde(default)]
    pub port_mapping_rules_json: Option<String>,
    #[serde(default)]
    pub ui_preferences_json: Option<String>,
    #[serde(default)]
    pub cached_lease: Option<DeviceMeshLease>,
    #[serde(default)]
    pub cloud_base_url: Option<String>,
    #[serde(default)]
    pub prefs_v2: SyncPrefsV2Payload,
    #[serde(default)]
    pub sync_dek_hex: Option<String>,
    #[serde(default)]
    pub sync_revision: u64,
    #[serde(default)]
    pub deleted_tombstones: BTreeMap<String, u64>,
    #[serde(default)]
    pub updated_at_ms: u64,
}

pub fn build_piv_keyslot(
    slot_id: &str,
    piv_key_id: &str,
    piv_slot: PivSlot,
    km_pubkey_sec1: &[u8],
    context_info: &str,
    key_32: &[u8; 32],
) -> Result<SyncKeyslotEntry, String> {
    let (ephemeral_pub_hex, wrapped_sync_dek) =
        wrap_32_hex_key_piv_p256(km_pubkey_sec1, context_info, key_32)?;
    Ok(SyncKeyslotEntry {
        slot_id: slot_id.to_owned(),
        kind: SyncKeyslotKind::PivEcdhP256,
        piv_key_id: Some(piv_key_id.to_owned()),
        piv_slot: Some(piv_slot.as_str().to_owned()),
        ephemeral_pub_hex: Some(ephemeral_pub_hex),
        kdf_m_kib: None,
        kdf_t: None,
        kdf_p: None,
        kdf_salt_hex: None,
        wrapped_sync_dek,
    })
}

pub fn build_passphrase_keyslot(
    slot_id: &str,
    passphrase: &str,
    context_info: &str,
    key_32: &[u8; 32],
) -> Result<SyncKeyslotEntry, String> {
    let (m_kib, t, p, salt_hex, wrapped_sync_dek) =
        wrap_32_key_argon2id(passphrase, context_info, key_32)?;
    Ok(SyncKeyslotEntry {
        slot_id: slot_id.to_owned(),
        kind: SyncKeyslotKind::Argon2idPassphrase,
        piv_key_id: None,
        piv_slot: None,
        ephemeral_pub_hex: None,
        kdf_m_kib: Some(m_kib),
        kdf_t: Some(t),
        kdf_p: Some(p),
        kdf_salt_hex: Some(salt_hex),
        wrapped_sync_dek,
    })
}

pub fn seal_portable_vault_bytes(
    vault_id: &str,
    revision: u64,
    keyslots: Vec<SyncKeyslotEntry>,
    vmk: &[u8; 32],
    payload: &PortableVaultPayload,
) -> Result<Vec<u8>, String> {
    let header = PortableVaultHeader {
        vault_id: vault_id.to_owned(),
        revision,
        cipher: "chacha20-poly1305".to_owned(),
        keyslots,
    };
    let header_json = serde_json::to_vec(&header)
        .map_err(|e| format!("failed to serialize KKV1 header: {e}"))?;
    let mut prefix = Vec::with_capacity(8 + header_json.len());
    prefix.extend_from_slice(VAULT_MAGIC);
    prefix.extend_from_slice(&(header_json.len() as u32).to_le_bytes());
    prefix.extend_from_slice(&header_json);

    let json_bytes = serde_json::to_vec(payload)
        .map_err(|e| format!("failed to serialize PortableVaultPayload: {e}"))?;
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&json_bytes)
        .map_err(|e| format!("zlib compress vault failed: {e}"))?;
    let compressed = encoder
        .finish()
        .map_err(|e| format!("zlib finish vault failed: {e}"))?;

    let (nonce, ct) = aead_seal_with_key(vmk, &prefix, &compressed)?;
    let mut out = Vec::with_capacity(prefix.len() + 12 + ct.len());
    out.extend_from_slice(&prefix);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    Ok(out)
}

pub fn parse_portable_vault_header(raw: &[u8]) -> Result<(PortableVaultHeader, usize), String> {
    if raw.len() < 8 || &raw[..4] != VAULT_MAGIC {
        return Err("invalid vault.enc KKV1 magic".into());
    }
    let hdr_len = u32::from_le_bytes(raw[4..8].try_into().unwrap()) as usize;
    let body_start = 8usize
        .checked_add(hdr_len)
        .ok_or_else(|| "vault header length overflow".to_owned())?;
    if body_start > raw.len() {
        return Err("truncated vault.enc header".into());
    }
    let hdr: PortableVaultHeader = serde_json::from_slice(&raw[8..body_start])
        .map_err(|e| format!("malformed KKV1 header JSON: {e}"))?;
    Ok((hdr, body_start))
}

pub fn open_portable_vault_with_piv(
    card: &mut dyn PivCardTransport,
    key_id: &str,
    default_km_slot: PivSlot,
    raw: &[u8],
) -> Result<([u8; 32], PortableVaultHeader, PortableVaultPayload), String> {
    let (hdr, body_start) = parse_portable_vault_header(raw)?;
    let context_info = format!("kuku-vmk-v1|{}", hdr.vault_id);
    let slot_entry = hdr
        .keyslots
        .iter()
        .find(|ks| {
            ks.kind == SyncKeyslotKind::PivEcdhP256
                && (ks.piv_key_id.as_deref() == Some(key_id) || key_id.is_empty())
        })
        .ok_or_else(|| "vault.enc 中没有匹配当前安全密钥的 PIV 密钥槽".to_owned())?;

    let km_slot = slot_entry
        .piv_slot
        .as_deref()
        .and_then(PivSlot::parse_str)
        .unwrap_or(default_km_slot);
    let epk_hex = slot_entry
        .ephemeral_pub_hex
        .as_deref()
        .ok_or_else(|| "PIV keyslot missing ephemeral_pub_hex".to_owned())?;
    let vmk = unwrap_32_hex_key_piv_ecdh(
        card,
        km_slot,
        &context_info,
        epk_hex,
        &slot_entry.wrapped_sync_dek,
    )?;

    let payload = open_portable_vault_with_vmk(&vmk, raw, body_start)?;
    Ok((vmk, hdr, payload))
}

pub fn open_portable_vault_with_vmk(
    vmk: &[u8; 32],
    raw: &[u8],
    body_start: usize,
) -> Result<PortableVaultPayload, String> {
    if raw.len() < body_start + 12 + 16 {
        return Err("truncated vault.enc ciphertext".into());
    }
    let aad = &raw[..body_start];
    let nonce: [u8; 12] = raw[body_start..body_start + 12].try_into().unwrap();
    let ct = &raw[body_start + 12..];
    let compressed = aead_open_with_key(vmk, aad, &nonce, ct)?;
    let mut decoder = ZlibDecoder::new(&compressed[..]);
    let mut json_bytes = Vec::new();
    decoder
        .read_to_end(&mut json_bytes)
        .map_err(|e| format!("zlib decompress vault failed: {e}"))?;
    serde_json::from_slice(&json_bytes)
        .map_err(|e| format!("failed to parse decrypted PortableVaultPayload: {e}"))
}

// ============================================================================
// On-Card `0x5FC109` Bootstrap Envelope (`KKPB1`, <= 1536 bytes)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PivBootstrapSecretPayload {
    pub cloud_base_url: String,
    #[serde(default)]
    pub fallback_cloud_urls: Vec<String>,
    #[serde(default)]
    pub fallback_relay_ws_urls: Vec<String>,
    #[serde(default)]
    pub sync_root_hint: String,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PivBootstrapWireEnvelope {
    magic: String,
    key_id: String,
    km_slot: String,
    ephemeral_pub_hex: String,
    nonce_hex: String,
    ct_hex: String,
}

pub fn seal_piv_bootstrap_envelope(
    key_id: &str,
    km_slot: PivSlot,
    km_pubkey_sec1: &[u8],
    secret: &PivBootstrapSecretPayload,
) -> Result<Vec<u8>, String> {
    if km_pubkey_sec1.len() != 65 || km_pubkey_sec1[0] != 0x04 {
        return Err("invalid 9D/83 public key for bootstrap envelope".into());
    }
    let aad_str = format!("kuku-piv-bootstrap-v1|{key_id}");
    let rng = SystemRandom::new();
    let epk = EphemeralPrivateKey::generate(&ECDH_P256, &rng)
        .map_err(|_| "failed to generate ephemeral key".to_owned())?;
    let epk_pub = epk
        .compute_public_key()
        .map_err(|_| "failed to get ephemeral pubkey".to_owned())?;
    let mut kek = agree_ephemeral(epk, &UnparsedPublicKey::new(&ECDH_P256, km_pubkey_sec1), |shared| {
        hkdf_derive_32(shared, epk_pub.as_ref(), aad_str.as_bytes())
    })
    .map_err(|_| "ECDH bootstrap wrap failed".to_owned())??;

    let plain = serde_json::to_vec(secret)
        .map_err(|e| format!("serialize PivBootstrapSecretPayload failed: {e}"))?;
    let (nonce, ct) = aead_seal_with_key(&kek, aad_str.as_bytes(), &plain)?;
    zeroize_bytes(&mut kek);

    let env = PivBootstrapWireEnvelope {
        magic: String::from_utf8_lossy(BOOTSTRAP_MAGIC).into_owned(),
        key_id: key_id.to_owned(),
        km_slot: km_slot.as_str().to_owned(),
        ephemeral_pub_hex: hex_encode(epk_pub.as_ref()),
        nonce_hex: hex_encode(&nonce),
        ct_hex: hex_encode(&ct),
    };
    let encoded = serde_json::to_vec(&env)
        .map_err(|e| format!("serialize PivBootstrapWireEnvelope failed: {e}"))?;
    if encoded.len() > MAX_BOOTSTRAP_BYTES {
        return Err(format!(
            "bootstrap envelope {} bytes exceeds {} byte hardware cap",
            encoded.len(),
            MAX_BOOTSTRAP_BYTES
        ));
    }
    Ok(encoded)
}

pub fn open_piv_bootstrap_envelope(
    card: &mut dyn PivCardTransport,
    raw: &[u8],
) -> Result<(String, PivBootstrapSecretPayload), String> {
    let env: PivBootstrapWireEnvelope = serde_json::from_slice(raw)
        .map_err(|e| format!("malformed KKPB1 bootstrap envelope: {e}"))?;
    if env.magic != "KKPB1" {
        return Err("unexpected bootstrap envelope magic".into());
    }
    let km_slot = PivSlot::parse_str(&env.km_slot).unwrap_or(PivSlot::Slot9D);
    let epk_pub = hex_decode_vec(&env.ephemeral_pub_hex)
        .map_err(|e| format!("invalid bootstrap epk hex: {e}"))?;
    let nonce_vec = hex_decode_vec(&env.nonce_hex)
        .map_err(|e| format!("invalid bootstrap nonce hex: {e}"))?;
    if nonce_vec.len() != 12 {
        return Err("invalid bootstrap nonce length".into());
    }
    let mut nonce = [0u8; 12];
    nonce.copy_from_slice(&nonce_vec);
    let ct = hex_decode_vec(&env.ct_hex)
        .map_err(|e| format!("invalid bootstrap ct hex: {e}"))?;

    let aad_str = format!("kuku-piv-bootstrap-v1|{}", env.key_id);
    let mut shared = ecdh_agree_p256(card, km_slot, &epk_pub)?;
    let mut kek = hkdf_derive_32(&shared, &epk_pub, aad_str.as_bytes())?;
    zeroize_bytes(&mut shared);
    let plain = aead_open_with_key(&kek, aad_str.as_bytes(), &nonce, &ct)?;
    zeroize_bytes(&mut kek);
    let secret: PivBootstrapSecretPayload = serde_json::from_slice(&plain)
        .map_err(|e| format!("failed to parse decrypted bootstrap secret: {e}"))?;
    Ok((env.key_id, secret))
}

pub fn sha256_hex_bytes(data: &[u8]) -> String {
    hex_encode(&Sha256::digest(data))
}
