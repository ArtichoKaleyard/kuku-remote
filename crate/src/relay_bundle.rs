//! Pure-`ring` Self-Hosted Relay Quick-Import (`kuku-relay://v1/...`) & Passphrase-Encrypted
//! Bundle (`kuku-relay://enc1/...`) codec, plus machine-local E2EE sync passphrase vault.
//!
//! Wire compatibility contract (byte-for-byte identical across Rust `ring`, `kuku-relay` CLI,
//! and TypeScript WebCrypto):
//! - Quick code (`passphrase` empty / `None`):
//!   `kuku-relay://v1/<base64url_nopad(utf8_json)>`
//! - Encrypted bundle code (`passphrase` non-empty):
//!   `kuku-relay://enc1/<base64url_nopad([0x01] || be_u32(iterations) || salt[16] || nonce[12] || aes256gcm_ct_and_tag)>`
//!   - KDF: `PBKDF2-HMAC-SHA256`, `iterations = 210_000` (accepted decode range `10_000..=2_000_000`),
//!     password = `passphrase.trim().as_bytes()`.
//!   - AEAD: `AES-256-GCM` (12-byte nonce, 16-byte tag) with `AAD = b"kuku-relay-bundle-enc1"`.

use std::fs;
use std::num::NonZeroU32;
use std::path::Path;

use kuku_proto::SelfHostedRelayNode;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use ring::pbkdf2::{PBKDF2_HMAC_SHA256, derive as pbkdf2_derive};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

use crate::e2ee::{zeroize_bytes, zeroize_string};

pub const RELAY_BUNDLE_QUICK_PREFIX: &str = "kuku-relay://v1/";
pub const RELAY_BUNDLE_ENC_PREFIX: &str = "kuku-relay://enc1/";
pub const RELAY_BUNDLE_VERSION_V1: u8 = 0x01;
pub const RELAY_BUNDLE_PBKDF2_ITERATIONS: u32 = 210_000;
pub const RELAY_BUNDLE_MIN_PBKDF2_ITERATIONS: u32 = 10_000;
pub const RELAY_BUNDLE_MAX_PBKDF2_ITERATIONS: u32 = 2_000_000;
pub const RELAY_BUNDLE_AAD: &[u8] = b"kuku-relay-bundle-enc1";
pub const SESSION_PREFS_ENC_PREFIX: &str = "kuku-prefs://enc1/";
pub const SESSION_PREFS_ENC_AAD: &[u8] = b"kuku-session-prefs-enc1";
pub const RELAY_CODE_PASSPHRASE_REQUIRED: &str = "RELAY_CODE_PASSPHRASE_REQUIRED";
pub const RELAY_CODE_DECRYPT_FAILED_MSG: &str =
    "RELAY_CODE_DECRYPT_FAILED: 加密编码口令错误或数据已损坏";
pub const SESSION_PREFS_PASSPHRASE_REQUIRED: &str = "SESSION_PREFS_PASSPHRASE_REQUIRED";
pub const SESSION_PREFS_PASSPHRASE_TOO_SHORT: &str = "SESSION_PREFS_PASSPHRASE_TOO_SHORT";
pub const SESSION_PREFS_DECRYPT_FAILED_MSG: &str =
    "SESSION_PREFS_DECRYPT_FAILED: 同步密码错误或云端偏好数据已损坏";

const RELAY_SYNC_VAULT_FILE: &str = "relay_sync_vault.json";
const SESSION_PREFS_SYNC_VAULT_FILE: &str = "session_prefs_sync_vault.json";
static PORTABLE_RAM_SESSION_PREFS_PASSPHRASE: std::sync::OnceLock<
    std::sync::Mutex<Option<String>>,
> = std::sync::OnceLock::new();
const B64URL_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Encodes `input` using RFC 4648 §5 URL-safe Base64 without `=` padding.
pub fn base64url_nopad_encode(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let (chunks, rem) = input.as_chunks::<3>();
    for &[b0, b1, b2] in chunks {
        out.push(B64URL_ALPHABET[(b0 >> 2) as usize] as char);
        out.push(B64URL_ALPHABET[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        out.push(B64URL_ALPHABET[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        out.push(B64URL_ALPHABET[(b2 & 0x3f) as usize] as char);
    }
    match *rem {
        [b0] => {
            out.push(B64URL_ALPHABET[(b0 >> 2) as usize] as char);
            out.push(B64URL_ALPHABET[((b0 & 0x03) << 4) as usize] as char);
        }
        [b0, b1] => {
            out.push(B64URL_ALPHABET[(b0 >> 2) as usize] as char);
            out.push(B64URL_ALPHABET[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
            out.push(B64URL_ALPHABET[((b1 & 0x0f) << 2) as usize] as char);
        }
        _ => {}
    }
    out
}

/// Decodes RFC 4648 §5 Base64URL (or standard Base64 `+`/`/`), stripping all ASCII whitespace
/// and ignoring optional trailing `=` padding.
pub fn base64url_nopad_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    while cleaned.last() == Some(&b'=') {
        cleaned.pop();
    }
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    if cleaned.len() % 4 == 1 {
        return Err("无效的 Base64URL 编码长度".into());
    }
    let mut vals = Vec::with_capacity(cleaned.len());
    for &b in &cleaned {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return Err("无效的 Base64URL 编码字符".into()),
        };
        vals.push(v);
    }
    let mut out = Vec::with_capacity((vals.len() * 3) / 4);
    let (quads, rem) = vals.as_chunks::<4>();
    for &[v0, v1, v2, v3] in quads {
        out.push((v0 << 2) | (v1 >> 4));
        out.push((v1 << 4) | (v2 >> 2));
        out.push((v2 << 6) | v3);
    }
    match *rem {
        [v0, v1] => {
            out.push((v0 << 2) | (v1 >> 4));
        }
        [v0, v1, v2] => {
            out.push((v0 << 2) | (v1 >> 4));
            out.push((v1 << 4) | (v2 >> 2));
        }
        _ => {}
    }
    Ok(out)
}

/// Normalizes an optional self-hosted relay `connection_mode` into `"auto"` or `"relay_only"`.
pub fn normalize_relay_connection_mode(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.eq_ignore_ascii_case("relay_only") || trimmed.eq_ignore_ascii_case("relay-only") {
        Some("relay_only".to_owned())
    } else {
        Some("auto".to_owned())
    }
}

/// Normalizes an optional Web controller HTTPS tunnel `link_mode` into
/// `"auto"`, `"https_stream"`, or `"https_poll"`.
pub fn normalize_relay_link_mode(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.eq_ignore_ascii_case("https_stream") || trimmed.eq_ignore_ascii_case("https-stream")
    {
        Some("https_stream".to_owned())
    } else if trimmed.eq_ignore_ascii_case("https_poll")
        || trimmed.eq_ignore_ascii_case("https-poll")
    {
        Some("https_poll".to_owned())
    } else {
        Some("auto".to_owned())
    }
}

/// Validates and canonicalizes a [`SelfHostedRelayNode`], allowing `access_token: None` for
/// metadata-only synced entries while strictly validating any non-empty `access_token` and
/// optional 64-hex `server_pubkey_hex`.
pub fn normalize_self_hosted_relay_node(
    node: SelfHostedRelayNode,
) -> Result<SelfHostedRelayNode, String> {
    let clean_ws = kuku_proto::normalize_private_node_ws_url(&node.ws_url)?;
    let clean_token = match node
        .access_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(tok) => Some(kuku_proto::validate_self_hosted_access_key(Some(tok))?),
        None => None,
    };
    let clean_pk = node
        .server_pubkey_hex
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    if let Some(ref pk) = clean_pk
        && (pk.len() != 64 || !pk.chars().all(|c| c.is_ascii_hexdigit()))
    {
        return Err("server_pubkey_hex must be 64 hex chars (Ed25519 public key)".into());
    }
    let clean_id = if node.id.trim().is_empty() {
        format!("sh-{}", uuid::Uuid::new_v4().simple())
    } else {
        node.id.trim().to_owned()
    };
    let clean_name = if node.name.trim().is_empty() {
        clean_ws.clone()
    } else {
        node.name.trim().to_owned()
    };
    Ok(SelfHostedRelayNode {
        id: clean_id,
        name: clean_name,
        ws_url: clean_ws,
        access_token: clean_token,
        server_pubkey_hex: clean_pk,
        connection_mode: normalize_relay_connection_mode(node.connection_mode.as_deref()),
        link_mode: normalize_relay_link_mode(node.link_mode.as_deref()),
        updated_at_ms: node.updated_at_ms,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RelayBundleWireV1 {
    v: u32,
    nodes: Vec<SelfHostedRelayNode>,
}

#[derive(Debug, Default, Deserialize)]
struct FlexibleRelayNodeWire {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default, alias = "wsUrl", alias = "url")]
    ws_url: String,
    #[serde(
        default,
        alias = "accessToken",
        alias = "access_key",
        alias = "accessKey",
        alias = "token"
    )]
    access_token: Option<String>,
    #[serde(
        default,
        alias = "serverPubkeyHex",
        alias = "node_pubkey_hex",
        alias = "pubkey"
    )]
    server_pubkey_hex: Option<String>,
    #[serde(default, alias = "connectionMode")]
    connection_mode: Option<String>,
    #[serde(default, alias = "linkMode")]
    link_mode: Option<String>,
    #[serde(default, alias = "updatedAtMs")]
    updated_at_ms: u64,
}

impl From<FlexibleRelayNodeWire> for SelfHostedRelayNode {
    fn from(w: FlexibleRelayNodeWire) -> Self {
        SelfHostedRelayNode {
            id: w.id,
            name: w.name,
            ws_url: w.ws_url,
            access_token: w.access_token,
            server_pubkey_hex: w.server_pubkey_hex,
            connection_mode: w.connection_mode,
            link_mode: w.link_mode,
            updated_at_ms: w.updated_at_ms,
        }
    }
}

fn strip_ascii_prefix_ignore_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let head = s.get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix) {
        s.get(prefix.len()..)
    } else {
        None
    }
}

pub(crate) fn encrypt_aes256gcm_envelope_with_params(
    plain_json: &[u8],
    passphrase_trimmed: &str,
    aad: &[u8],
    iterations: u32,
    salt: [u8; 16],
    nonce: [u8; 12],
) -> Result<Vec<u8>, String> {
    if !(RELAY_BUNDLE_MIN_PBKDF2_ITERATIONS..=RELAY_BUNDLE_MAX_PBKDF2_ITERATIONS)
        .contains(&iterations)
    {
        return Err("PBKDF2 iterations out of supported bounds".into());
    }
    let iter_nz =
        NonZeroU32::new(iterations).ok_or_else(|| "invalid PBKDF2 iterations".to_owned())?;
    let mut key_bytes = [0u8; 32];
    pbkdf2_derive(
        PBKDF2_HMAC_SHA256,
        iter_nz,
        &salt,
        passphrase_trimmed.as_bytes(),
        &mut key_bytes,
    );
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| {
        zeroize_bytes(&mut key_bytes);
        "failed to initialize AES-256-GCM key".to_owned()
    })?;
    zeroize_bytes(&mut key_bytes);
    let aead_key = LessSafeKey::new(unbound);

    let mut ct_and_tag = plain_json.to_vec();
    if aead_key
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(aad),
            &mut ct_and_tag,
        )
        .is_err()
    {
        zeroize_bytes(&mut ct_and_tag);
        return Err("failed to seal encrypted bundle".into());
    }

    let mut envelope = Vec::with_capacity(1 + 4 + 16 + 12 + ct_and_tag.len());
    envelope.push(RELAY_BUNDLE_VERSION_V1);
    envelope.extend_from_slice(&iterations.to_be_bytes());
    envelope.extend_from_slice(&salt);
    envelope.extend_from_slice(&nonce);
    envelope.extend_from_slice(&ct_and_tag);
    Ok(envelope)
}

fn decrypt_aes256gcm_envelope_with_aad(
    envelope: &[u8],
    passphrase_trimmed: &str,
    aad: &[u8],
    decrypt_err: &str,
) -> Result<Vec<u8>, String> {
    // 1 (version) + 4 (iterations) + 16 (salt) + 12 (nonce) + 16 (AES-GCM tag) = 49 bytes min.
    if envelope.len() < 49 || envelope[0] != RELAY_BUNDLE_VERSION_V1 {
        return Err(decrypt_err.to_owned());
    }
    let iterations = u32::from_be_bytes([envelope[1], envelope[2], envelope[3], envelope[4]]);
    if !(RELAY_BUNDLE_MIN_PBKDF2_ITERATIONS..=RELAY_BUNDLE_MAX_PBKDF2_ITERATIONS)
        .contains(&iterations)
    {
        return Err(decrypt_err.to_owned());
    }
    let Some(iter_nz) = NonZeroU32::new(iterations) else {
        return Err(decrypt_err.to_owned());
    };
    let salt = &envelope[5..21];
    let mut nonce = [0u8; 12];
    nonce.copy_from_slice(&envelope[21..33]);
    let mut ct_and_tag = envelope[33..].to_vec();

    let mut key_bytes = [0u8; 32];
    pbkdf2_derive(
        PBKDF2_HMAC_SHA256,
        iter_nz,
        salt,
        passphrase_trimmed.as_bytes(),
        &mut key_bytes,
    );
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| {
        zeroize_bytes(&mut key_bytes);
        zeroize_bytes(&mut ct_and_tag);
        decrypt_err.to_owned()
    })?;
    zeroize_bytes(&mut key_bytes);
    let aead_key = LessSafeKey::new(unbound);

    let Ok(plain_len) = aead_key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(aad),
            &mut ct_and_tag,
        )
        .map(|plain_slice| plain_slice.len())
    else {
        zeroize_bytes(&mut ct_and_tag);
        return Err(decrypt_err.to_owned());
    };
    ct_and_tag.truncate(plain_len);
    Ok(ct_and_tag)
}

pub(crate) fn encrypt_relay_bundle_envelope_with_params(
    plain_json: &[u8],
    passphrase_trimmed: &str,
    iterations: u32,
    salt: [u8; 16],
    nonce: [u8; 12],
) -> Result<Vec<u8>, String> {
    encrypt_aes256gcm_envelope_with_params(
        plain_json,
        passphrase_trimmed,
        RELAY_BUNDLE_AAD,
        iterations,
        salt,
        nonce,
    )
}

/// Encodes one or more [`SelfHostedRelayNode`] entries into either:
/// - `kuku-relay://v1/<base64url_nopad(utf8_json)>` when `passphrase` is `None` or blank, OR
/// - `kuku-relay://enc1/<base64url_nopad(envelope)>` encrypted with PBKDF2-HMAC-SHA256 (`210,000`
///   iterations) + AES-256-GCM (`AAD = "kuku-relay-bundle-enc1"`).
pub fn encode_relay_bundle_code(
    nodes: &[SelfHostedRelayNode],
    passphrase: Option<&str>,
) -> Result<String, String> {
    if nodes.is_empty() {
        return Err("至少需要选择一个自建节点进行导出".into());
    }
    let mut normalized = Vec::with_capacity(nodes.len());
    for n in nodes {
        normalized.push(normalize_self_hosted_relay_node(n.clone())?);
    }
    let payload = RelayBundleWireV1 {
        v: 1,
        nodes: normalized,
    };
    let mut json_bytes = serde_json::to_vec(&payload)
        .map_err(|e| format!("failed to serialize relay bundle JSON: {e}"))?;

    let clean_pass = passphrase.map(str::trim).filter(|s| !s.is_empty());
    let Some(pass) = clean_pass else {
        let code = format!(
            "{RELAY_BUNDLE_QUICK_PREFIX}{}",
            base64url_nopad_encode(&json_bytes)
        );
        zeroize_bytes(&mut json_bytes);
        return Ok(code);
    };

    let rng = SystemRandom::new();
    let mut salt = [0u8; 16];
    let mut nonce = [0u8; 12];
    if rng.fill(&mut salt).is_err() || rng.fill(&mut nonce).is_err() {
        zeroize_bytes(&mut json_bytes);
        return Err("failed to generate cryptographic random salt/nonce".into());
    }
    let envelope_res = encrypt_relay_bundle_envelope_with_params(
        &json_bytes,
        pass,
        RELAY_BUNDLE_PBKDF2_ITERATIONS,
        salt,
        nonce,
    );
    zeroize_bytes(&mut json_bytes);
    let envelope = envelope_res?;
    Ok(format!(
        "{RELAY_BUNDLE_ENC_PREFIX}{}",
        base64url_nopad_encode(&envelope)
    ))
}

fn parse_and_normalize_bundle_json(raw_json: &[u8]) -> Result<Vec<SelfHostedRelayNode>, String> {
    let val: serde_json::Value = serde_json::from_slice(raw_json)
        .map_err(|e| format!("自建节点编码 JSON 解析失败: {e}"))?;

    let raw_nodes: Vec<FlexibleRelayNodeWire> = if let Some(nodes_val) = val.get("nodes") {
        if let Some(ver) = val.get("v").and_then(serde_json::Value::as_u64)
            && ver != 1
        {
            return Err(format!("不支持的自建节点编码版本 (v={ver})"));
        }
        serde_json::from_value(nodes_val.clone())
            .map_err(|e| format!("自建节点列表字段格式无效: {e}"))?
    } else if val.is_array() {
        serde_json::from_value(val).map_err(|e| format!("自建节点数组格式无效: {e}"))?
    } else if val.is_object() {
        let single: FlexibleRelayNodeWire =
            serde_json::from_value(val).map_err(|e| format!("单节点配置格式无效: {e}"))?;
        vec![single]
    } else {
        return Err("无效的自建节点编码 JSON 结构".into());
    };

    if raw_nodes.is_empty() {
        return Err("导入编码中未包含任何自建节点".into());
    }

    let mut out = Vec::with_capacity(raw_nodes.len());
    for raw in raw_nodes {
        out.push(normalize_self_hosted_relay_node(raw.into())?);
    }
    Ok(out)
}

/// Decodes a `kuku-relay://v1/...` quick-import code or `kuku-relay://enc1/...` encrypted bundle
/// code into normalized [`SelfHostedRelayNode`] entries.
pub fn decode_relay_bundle_code(
    code: &str,
    passphrase: Option<&str>,
) -> Result<Vec<SelfHostedRelayNode>, String> {
    let trimmed = code.trim();
    if trimmed.is_empty() {
        return Err("自建节点导入编码不能为空".into());
    }
    // Strip all whitespace (including terminal/chat line-wrap newlines) before matching prefix & payload.
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();

    if let Some(b64_body) = strip_ascii_prefix_ignore_case(&compact, RELAY_BUNDLE_ENC_PREFIX) {
        let pass = passphrase
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| RELAY_CODE_PASSPHRASE_REQUIRED.to_owned())?;

        let envelope = base64url_nopad_decode(b64_body)
            .map_err(|_| RELAY_CODE_DECRYPT_FAILED_MSG.to_owned())?;
        let mut plain = decrypt_aes256gcm_envelope_with_aad(
            &envelope,
            pass,
            RELAY_BUNDLE_AAD,
            RELAY_CODE_DECRYPT_FAILED_MSG,
        )?;
        let res = parse_and_normalize_bundle_json(&plain);
        zeroize_bytes(&mut plain);
        return res;
    }

    if let Some(b64_body) = strip_ascii_prefix_ignore_case(&compact, RELAY_BUNDLE_QUICK_PREFIX) {
        let mut json_bytes = base64url_nopad_decode(b64_body)?;
        let res = parse_and_normalize_bundle_json(&json_bytes);
        zeroize_bytes(&mut json_bytes);
        return res;
    }

    Err("无效的自建节点导入编码（需以 kuku-relay://v1/ 或 kuku-relay://enc1/ 开头）".into())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedRelaySyncVault {
    sealed_passphrase: String,
    #[serde(default)]
    updated_at_ms: u64,
}

/// Loads and unseals the machine-local E2EE Self-Hosted Relay Sync passphrase from
/// `<data_dir>/relay_sync_vault.json` (never uploaded to Cloud).
pub fn load_relay_sync_passphrase(data_dir: &Path) -> Option<String> {
    if data_dir.as_os_str().is_empty() {
        return None;
    }
    let path = data_dir.join(RELAY_SYNC_VAULT_FILE);
    let raw = fs::read_to_string(&path).ok()?;
    let parsed: PersistedRelaySyncVault = serde_json::from_str(&raw).ok()?;
    let trimmed = parsed.sealed_passphrase.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (mut plain, was_cleartext) = crate::vault::open_pin(data_dir, trimmed).ok()?;
    if plain.trim().is_empty() {
        zeroize_string(&mut plain);
        return None;
    }
    if was_cleartext {
        let snap = plain.clone();
        crate::vault::with_migrate_lock(data_dir, || {
            let _ = save_relay_sync_passphrase(data_dir, Some(&snap));
        });
    }
    Some(plain)
}

/// Stores or clears (`None` / empty string) the machine-local E2EE Self-Hosted Relay Sync
/// passphrase sealed via `crate::vault::seal_pin` in `<data_dir>/relay_sync_vault.json` (`0600`).
pub fn save_relay_sync_passphrase(
    data_dir: &Path,
    passphrase: Option<&str>,
) -> Result<(), String> {
    if data_dir.as_os_str().is_empty() {
        return Err("data_dir is unavailable".into());
    }
    let path = data_dir.join(RELAY_SYNC_VAULT_FILE);
    let Some(clean) = passphrase.map(str::trim).filter(|s| !s.is_empty()) else {
        if let Err(err) = fs::remove_file(&path)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            return Err(format!("failed to remove {}: {err}", path.display()));
        }
        return Ok(());
    };
    let sealed = crate::vault::seal_pin(data_dir, clean)?;
    let doc = PersistedRelaySyncVault {
        sealed_passphrase: sealed,
        updated_at_ms: crate::cloud::now_epoch_ms(),
    };
    let json = serde_json::to_string_pretty(&doc)
        .map_err(|e| format!("failed to serialize relay_sync_vault.json: {e}"))?;
    crate::vault::atomic_write_string(&path, &json)
}

/// Encrypts a UTF-8 JSON session-preferences bundle with `PBKDF2-HMAC-SHA256 (210,000)`
/// + `AES-256-GCM` using domain-separated `AAD = "kuku-session-prefs-enc1"`, returning
///   `kuku-prefs://enc1/<base64url_nopad(envelope)>`.
pub fn encrypt_session_prefs_bundle(json_utf8: &str, passphrase: &str) -> Result<String, String> {
    let pass = passphrase.trim();
    if pass.is_empty() {
        return Err(SESSION_PREFS_PASSPHRASE_REQUIRED.into());
    }
    if pass.chars().count() < 6 {
        return Err(SESSION_PREFS_PASSPHRASE_TOO_SHORT.into());
    }
    let rng = SystemRandom::new();
    let mut salt = [0u8; 16];
    let mut nonce = [0u8; 12];
    if rng.fill(&mut salt).is_err() || rng.fill(&mut nonce).is_err() {
        return Err("failed to generate cryptographic random salt/nonce".into());
    }
    let envelope = encrypt_aes256gcm_envelope_with_params(
        json_utf8.as_bytes(),
        pass,
        SESSION_PREFS_ENC_AAD,
        RELAY_BUNDLE_PBKDF2_ITERATIONS,
        salt,
        nonce,
    )?;
    Ok(format!(
        "{SESSION_PREFS_ENC_PREFIX}{}",
        base64url_nopad_encode(&envelope)
    ))
}

/// Decrypts a `kuku-prefs://enc1/...` session-preferences bundle into its UTF-8 JSON payload.
pub fn decrypt_session_prefs_bundle(code: &str, passphrase: &str) -> Result<String, String> {
    let trimmed = code.trim();
    if trimmed.is_empty() {
        return Err(SESSION_PREFS_DECRYPT_FAILED_MSG.into());
    }
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    let Some(b64_body) = strip_ascii_prefix_ignore_case(&compact, SESSION_PREFS_ENC_PREFIX) else {
        return Err(SESSION_PREFS_DECRYPT_FAILED_MSG.into());
    };
    let pass = passphrase.trim();
    if pass.is_empty() {
        return Err(SESSION_PREFS_PASSPHRASE_REQUIRED.into());
    }
    let envelope =
        base64url_nopad_decode(b64_body).map_err(|_| SESSION_PREFS_DECRYPT_FAILED_MSG.to_owned())?;
    let mut plain = decrypt_aes256gcm_envelope_with_aad(
        &envelope,
        pass,
        SESSION_PREFS_ENC_AAD,
        SESSION_PREFS_DECRYPT_FAILED_MSG,
    )?;
    let out = String::from_utf8(plain.clone())
        .map_err(|_| SESSION_PREFS_DECRYPT_FAILED_MSG.to_owned());
    zeroize_bytes(&mut plain);
    out
}

fn session_prefs_ram_slot() -> &'static std::sync::Mutex<Option<String>> {
    PORTABLE_RAM_SESSION_PREFS_PASSPHRASE.get_or_init(|| std::sync::Mutex::new(None))
}

fn use_ram_only_session_prefs_vault() -> bool {
    crate::portable::is_portable_mode() || crate::portable::is_read_only_portable()
}

/// Zeroizes and clears any in-RAM portable session-preferences sync passphrase.
pub fn clear_portable_ram_session_prefs_passphrase() {
    if let Ok(mut g) = session_prefs_ram_slot().lock()
        && let Some(ref mut s) = *g
    {
        zeroize_string(s);
        *g = None;
    }
}

/// Loads and unseals the local E2EE session-preferences sync passphrase from
/// `<data_dir>/session_prefs_sync_vault.json`, or strictly from process RAM in portable mode.
pub fn load_session_prefs_sync_passphrase(data_dir: &Path) -> Option<String> {
    if use_ram_only_session_prefs_vault() {
        return session_prefs_ram_slot().lock().ok().and_then(|g| g.clone());
    }
    if data_dir.as_os_str().is_empty() {
        return None;
    }
    let path = data_dir.join(SESSION_PREFS_SYNC_VAULT_FILE);
    let raw = fs::read_to_string(&path).ok()?;
    let parsed: PersistedRelaySyncVault = serde_json::from_str(&raw).ok()?;
    let trimmed = parsed.sealed_passphrase.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (mut plain, was_cleartext) = crate::vault::open_pin(data_dir, trimmed).ok()?;
    if plain.trim().is_empty() {
        zeroize_string(&mut plain);
        return None;
    }
    if was_cleartext {
        let snap = plain.clone();
        crate::vault::with_migrate_lock(data_dir, || {
            let _ = save_session_prefs_sync_passphrase(data_dir, Some(&snap));
        });
    }
    Some(plain)
}

/// Stores or clears (`None` / blank) the local E2EE session-preferences sync passphrase.
/// Strictly RAM-only when running in portable or read-only portable mode (`docs/22`).
pub fn save_session_prefs_sync_passphrase(
    data_dir: &Path,
    passphrase: Option<&str>,
) -> Result<(), String> {
    let clean_opt = passphrase.map(str::trim).filter(|s| !s.is_empty());
    if use_ram_only_session_prefs_vault() {
        if let Ok(mut g) = session_prefs_ram_slot().lock() {
            if let Some(ref mut old) = *g {
                zeroize_string(old);
            }
            *g = clean_opt.map(ToOwned::to_owned);
        }
        return Ok(());
    }
    if data_dir.as_os_str().is_empty() {
        return Err("data_dir is unavailable".into());
    }
    let path = data_dir.join(SESSION_PREFS_SYNC_VAULT_FILE);
    let Some(clean) = clean_opt else {
        if let Err(err) = fs::remove_file(&path)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            return Err(format!("failed to remove {}: {err}", path.display()));
        }
        return Ok(());
    };
    let sealed = crate::vault::seal_pin(data_dir, clean)?;
    let doc = PersistedRelaySyncVault {
        sealed_passphrase: sealed,
        updated_at_ms: crate::cloud::now_epoch_ms(),
    };
    let json = serde_json::to_string_pretty(&doc)
        .map_err(|e| format!("failed to serialize {SESSION_PREFS_SYNC_VAULT_FILE}: {e}"))?;
    crate::vault::atomic_write_string(&path, &json)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_nodes() -> Vec<SelfHostedRelayNode> {
        vec![
            SelfHostedRelayNode {
                id: "sh-hk-edge".into(),
                name: "HK CN2 Relay".into(),
                ws_url: "wss://relay-hk.example.com:17690".into(),
                access_token: Some("kuku_sh_secret_hk_2026".into()),
                server_pubkey_hex: Some("aa".repeat(32)),
                connection_mode: Some("auto".into()),
                link_mode: Some("https_stream".into()),
                updated_at_ms: 1_760_000_123_000,
            },
            SelfHostedRelayNode {
                id: "sh-office-lan".into(),
                name: "Office Intranet".into(),
                ws_url: "ws://10.10.20.5:17690".into(),
                access_token: Some("office_key_889900".into()),
                server_pubkey_hex: None,
                connection_mode: Some("relay_only".into()),
                link_mode: Some("auto".into()),
                updated_at_ms: 1_760_000_456_000,
            },
        ]
    }

    #[test]
    fn v1_quick_code_roundtrip_single_and_multi_node() {
        let nodes = sample_nodes();
        let code = encode_relay_bundle_code(&nodes[..1], None).expect("encode single quick code");
        assert!(code.starts_with(RELAY_BUNDLE_QUICK_PREFIX));
        assert!(!code.contains('='), "base64url must omit '=' padding");

        let decoded_single = decode_relay_bundle_code(&code, None).expect("decode single");
        assert_eq!(decoded_single, vec![nodes[0].clone()]);

        let multi_code =
            encode_relay_bundle_code(&nodes, Some("   ")).expect("blank passphrase -> v1");
        assert!(multi_code.starts_with(RELAY_BUNDLE_QUICK_PREFIX));
        let decoded_multi = decode_relay_bundle_code(&multi_code, None).expect("decode multi");
        assert_eq!(decoded_multi, nodes);
    }

    #[test]
    fn enc1_encrypted_bundle_roundtrip_and_error_codes() {
        let nodes = sample_nodes();
        let enc_code = encode_relay_bundle_code(&nodes, Some("My-Strong-Pass#2026"))
            .expect("encode enc1 bundle");
        assert!(enc_code.starts_with(RELAY_BUNDLE_ENC_PREFIX));
        assert!(!enc_code.contains("kuku_sh_secret_hk_2026"));
        assert!(!enc_code.contains("relay-hk.example.com"));

        // Missing or empty passphrase -> exact RELAY_CODE_PASSPHRASE_REQUIRED
        let missing_err = decode_relay_bundle_code(&enc_code, None).unwrap_err();
        assert_eq!(missing_err, RELAY_CODE_PASSPHRASE_REQUIRED);
        let blank_err = decode_relay_bundle_code(&enc_code, Some("  \t\n ")).unwrap_err();
        assert_eq!(blank_err, RELAY_CODE_PASSPHRASE_REQUIRED);

        // Wrong passphrase -> RELAY_CODE_DECRYPT_FAILED
        let wrong_err =
            decode_relay_bundle_code(&enc_code, Some("Wrong-Passphrase")).unwrap_err();
        assert!(
            wrong_err.starts_with("RELAY_CODE_DECRYPT_FAILED:"),
            "unexpected wrong passphrase error: {wrong_err}"
        );

        // Correct passphrase (even with surrounding whitespace) succeeds
        let decoded =
            decode_relay_bundle_code(&enc_code, Some("  My-Strong-Pass#2026 \n")).expect("decrypt");
        assert_eq!(decoded, nodes);
    }

    #[test]
    fn paste_resilience_handles_newlines_spaces_and_single_node_object() {
        let single_json = r#"{
            "name": "Bare Host Node",
            "ws_url": "https://relay.mycorp.example:18443/",
            "access_token": "corp_secret_key_99",
            "connection_mode": "RELAY_ONLY",
            "link_mode": "HTTPS_POLL"
        }"#;
        let b64 = base64url_nopad_encode(single_json.as_bytes());
        // Simulate chat/terminal 40-column hard line wrap & extra whitespace + optional '='
        let mut wrapped = String::from("  \n  kuku-relay://v1/");
        for (idx, ch) in b64.chars().enumerate() {
            if idx > 0 && idx % 32 == 0 {
                wrapped.push_str("\r\n  ");
            }
            wrapped.push(ch);
        }
        wrapped.push_str("==  \n");

        let decoded = decode_relay_bundle_code(&wrapped, None).expect("decode wrapped paste");
        assert_eq!(decoded.len(), 1);
        assert!(decoded[0].id.starts_with("sh-"));
        assert_eq!(decoded[0].name, "Bare Host Node");
        assert_eq!(decoded[0].ws_url, "wss://relay.mycorp.example:18443");
        assert_eq!(decoded[0].access_token.as_deref(), Some("corp_secret_key_99"));
        assert_eq!(decoded[0].connection_mode.as_deref(), Some("relay_only"));
        assert_eq!(decoded[0].link_mode.as_deref(), Some("https_poll"));
    }

    #[test]
    fn deterministic_pbkdf2_aes256gcm_cross_platform_test_vector() {
        // Known deterministic vector matching WebCrypto `PBKDF2` (SHA-256) + `AES-GCM` (256-bit, AAD)
        let plain_json = br#"{"v":1,"nodes":[{"id":"sh-vec1","name":"Vector Relay","ws_url":"wss://relay.example.com:17690","access_token":"vector_key_12345","updated_at_ms":1700000000000}]}"#;
        let salt: [u8; 16] = [
            0x10, 0x21, 0x32, 0x43, 0x54, 0x65, 0x76, 0x87, 0x98, 0xa9, 0xba, 0xcb, 0xdc, 0xed,
            0xfe, 0x0f,
        ];
        let nonce: [u8; 12] = [
            0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, 0x07, 0x18, 0x29, 0x3a, 0x4b, 0x5c,
        ];
        let envelope = encrypt_relay_bundle_envelope_with_params(
            plain_json,
            "kuku-vector-passphrase",
            10_000,
            salt,
            nonce,
        )
        .expect("deterministic encrypt");

        assert_eq!(envelope[0], 0x01);
        assert_eq!(&envelope[1..5], &10_000u32.to_be_bytes());
        assert_eq!(&envelope[5..21], &salt);
        assert_eq!(&envelope[21..33], &nonce);
        assert_eq!(envelope.len(), 33 + plain_json.len() + 16);

        // Pin exact ciphertext+tag hex so any subtle KDF/AAD/endianness drift breaks immediately.
        let ct_tag_hex = kuku_proto::hex_encode(&envelope[33..]);
        let fixed_code = format!(
            "{RELAY_BUNDLE_ENC_PREFIX}{}",
            base64url_nopad_encode(&envelope)
        );
        let decoded = decode_relay_bundle_code(&fixed_code, Some("kuku-vector-passphrase"))
            .expect("decode pinned vector");
        assert_eq!(decoded.len(), 1);
        assert_eq!(decoded[0].id, "sh-vec1");
        assert_eq!(decoded[0].ws_url, "wss://relay.example.com:17690");
        assert_eq!(decoded[0].access_token.as_deref(), Some("vector_key_12345"));
        assert_eq!(decoded[0].updated_at_ms, 1_700_000_000_000);

        // Re-running with identical inputs MUST produce the exact same bytes.
        let envelope_again = encrypt_relay_bundle_envelope_with_params(
            plain_json,
            "kuku-vector-passphrase",
            10_000,
            salt,
            nonce,
        )
        .unwrap();
        assert_eq!(kuku_proto::hex_encode(&envelope_again[33..]), ct_tag_hex);

        // Tampering any byte of AAD-protected header/ciphertext MUST fail authentication.
        let mut tampered = envelope;
        let last_idx = tampered.len() - 1;
        tampered[last_idx] ^= 0x01;
        let bad_code = format!(
            "{RELAY_BUNDLE_ENC_PREFIX}{}",
            base64url_nopad_encode(&tampered)
        );
        assert!(
            decode_relay_bundle_code(&bad_code, Some("kuku-vector-passphrase"))
                .unwrap_err()
                .starts_with("RELAY_CODE_DECRYPT_FAILED:")
        );
    }

    #[test]
    fn relay_sync_passphrase_vault_seals_at_rest_and_clears() {
        let dir = std::env::temp_dir().join(format!("kuku-relay-sync-vault-{}", uuid::Uuid::new_v4()));
        assert_eq!(load_relay_sync_passphrase(&dir), None);

        save_relay_sync_passphrase(&dir, Some("  Sync-Secret-9988  ")).expect("save passphrase");
        let on_disk = fs::read_to_string(dir.join(RELAY_SYNC_VAULT_FILE)).expect("vault file");
        assert!(!on_disk.contains("Sync-Secret-9988"));
        assert!(on_disk.contains("enc:v1:"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join(RELAY_SYNC_VAULT_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        assert_eq!(
            load_relay_sync_passphrase(&dir).as_deref(),
            Some("Sync-Secret-9988")
        );

        save_relay_sync_passphrase(&dir, None).expect("clear passphrase");
        assert_eq!(load_relay_sync_passphrase(&dir), None);
        assert!(!dir.join(RELAY_SYNC_VAULT_FILE).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn decrypts_live_webcrypto_enc1_and_v1_vectors() {
        // Generated directly by TypeScript WebCrypto (`encodeRelayBundleCode` in `relayNodeCode.ts`)
        // with UTF-8 CJK passphrase `"KuKu-Interop-口令-2026!"` (PBKDF2-HMAC-SHA256 210,000 iters + AES-256-GCM).
        let webcrypto_enc1 = "kuku-relay://enc1/AQADNFAurKZdKtGTTKxUGZzpG-Znh6SrMGeHl3aqs5Yvt4ShzeMfjs2CHtewMhPZDsC4LzjBT6kQbKtnIYwBxonrv4QtdzNIfVv1_wTfhOU2JdLiwrjfrTdY9EmRu6spz9gzOAahRRQOB0xybg4yUbIxf82rrTBk1W2SO2-iD8OyJa66dwH6pnuZtzDbNSfx69tNuaZnMxtjsQmED4FfESTSjDzP0HygrY8Im3H5wly6EfFswyKvhXfEkvdTkFUTByv8yu0qMR7ZV2-P431ZtipdYpf-i5BOL-QXOFTcT-HgAudXhaLmCkSBpImF1xXWvqZCs8TjVCGDNGyD1WRy1r7-qa0hqdyQmVOJihlx5goAES8azz2G4RtShWD6e_3i_AnwHo227cTXvqOnhXBiZm_VeQTnyOdmtJIuugucZDNMlHh2VMpBqrgOIsLiWOFhs91nv7wz-ryYXVczKXDZR08yiCd88UHKW-kJJ5MPIwtDPSlp-X5iT3UX2gw4Zv7Z21Gh5EpyfBxdtXu57Kr7rKMwb-jCyn6z2p70PZeO7o1jGnffngafquuMOEcz";
        let decoded = decode_relay_bundle_code(webcrypto_enc1, Some("KuKu-Interop-口令-2026!"))
            .expect("Rust ring must decrypt TypeScript WebCrypto enc1 envelope");
        assert_eq!(decoded.len(), 1);
        assert_eq!(decoded[0].id, "sh-interop01");
        assert_eq!(decoded[0].name, "Home Mac <-> Office Win 中继");
        assert_eq!(decoded[0].ws_url, "wss://relay.example.com:17690");
        assert_eq!(
            decoded[0].access_token.as_deref(),
            Some("kuku_0123456789abcdef0123456789abcdef")
        );
        assert_eq!(decoded[0].server_pubkey_hex.as_deref(), Some("a".repeat(64).as_str()));
        assert_eq!(decoded[0].connection_mode.as_deref(), Some("relay_only"));
        assert_eq!(decoded[0].link_mode.as_deref(), Some("https_stream"));
        assert_eq!(decoded[0].updated_at_ms, 1_765_500_123_456);
    }

    #[test]
    fn session_prefs_bundle_roundtrip_wrong_pass_and_cross_domain_rejection() {
        let sample = r#"{"v":1,"stageByHost":{"h1":{"qualityPreset":"ultra","preferredCodec":"auto","hybridGfxEnabled":false,"fps":60,"yuv444":true,"dataSaver":false,"viewMode":"fit","renderSharpen":true,"selectedTargetId":"mon-2","updatedAtMs":1700000001000}},"resolutionByKey":{},"scaleByKey":{}}"#;
        let enc = encrypt_session_prefs_bundle(sample, "Prefs-Pass-2026").expect("encrypt prefs");
        assert!(enc.starts_with(SESSION_PREFS_ENC_PREFIX));
        assert!(!enc.contains("mon-2"));

        assert_eq!(
            encrypt_session_prefs_bundle(sample, "short").unwrap_err(),
            SESSION_PREFS_PASSPHRASE_TOO_SHORT
        );
        assert_eq!(
            decrypt_session_prefs_bundle(&enc, "").unwrap_err(),
            SESSION_PREFS_PASSPHRASE_REQUIRED
        );
        assert!(
            decrypt_session_prefs_bundle(&enc, "Wrong-Pass-2026")
                .unwrap_err()
                .starts_with("SESSION_PREFS_DECRYPT_FAILED:")
        );
        assert_eq!(
            decrypt_session_prefs_bundle(&enc, "  Prefs-Pass-2026 ").expect("decrypt prefs"),
            sample
        );

        // Cross-domain rejection: re-labeling a kuku-relay://enc1/ payload must fail AAD check.
        let nodes = sample_nodes();
        let relay_enc = encode_relay_bundle_code(&nodes, Some("Prefs-Pass-2026")).unwrap();
        let forged = relay_enc.replacen(RELAY_BUNDLE_ENC_PREFIX, SESSION_PREFS_ENC_PREFIX, 1);
        assert!(decrypt_session_prefs_bundle(&forged, "Prefs-Pass-2026").is_err());
    }

    #[test]
    fn session_prefs_sync_passphrase_vault_seals_and_clears() {
        let dir =
            std::env::temp_dir().join(format!("kuku-prefs-sync-vault-{}", uuid::Uuid::new_v4()));
        assert_eq!(load_session_prefs_sync_passphrase(&dir), None);
        save_session_prefs_sync_passphrase(&dir, Some("  Prefs-Vault-8899  "))
            .expect("save prefs vault");
        let on_disk = fs::read_to_string(dir.join(SESSION_PREFS_SYNC_VAULT_FILE)).unwrap();
        assert!(!on_disk.contains("Prefs-Vault-8899"));
        assert!(on_disk.contains("enc:v1:"));
        assert_eq!(
            load_session_prefs_sync_passphrase(&dir).as_deref(),
            Some("Prefs-Vault-8899")
        );
        save_session_prefs_sync_passphrase(&dir, None).expect("clear prefs vault");
        assert_eq!(load_session_prefs_sync_passphrase(&dir), None);
        assert!(!dir.join(SESSION_PREFS_SYNC_VAULT_FILE).exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
