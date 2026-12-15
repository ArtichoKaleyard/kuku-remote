//! Pure-Rust ISO 7816-4 / NIST SP 800-73-4 PIV APDU codec, compact DER X.509 v3 KuKu
//! certificate parser/builder, PIN retry guard, and corporate-slot fallback (`docs/22` §4).

use std::fmt;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::zeroize_bytes;

pub const PIV_AID: [u8; 11] = [
    0xA0, 0x00, 0x00, 0x03, 0x08, 0x00, 0x00, 0x10, 0x00, 0x01, 0x00,
];

pub const PRINTED_INFO_OBJ: [u8; 3] = [0x5F, 0xC1, 0x09];
pub const PIV_ALG_ECC_P256: u8 = 0x11;
pub const PIV_KEY_PIN: u8 = 0x80;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum PivSlot {
    Slot9A,
    Slot9C,
    Slot9D,
    Slot82,
    Slot83,
    Slot84,
    Slot85,
}

impl PivSlot {
    pub fn key_ref(self) -> u8 {
        match self {
            Self::Slot9A => 0x9A,
            Self::Slot9C => 0x9C,
            Self::Slot9D => 0x9D,
            Self::Slot82 => 0x82,
            Self::Slot83 => 0x83,
            Self::Slot84 => 0x84,
            Self::Slot85 => 0x85,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Slot9A => "9A",
            Self::Slot9C => "9C",
            Self::Slot9D => "9D",
            Self::Slot82 => "82",
            Self::Slot83 => "83",
            Self::Slot84 => "84",
            Self::Slot85 => "85",
        }
    }

    pub fn parse_str(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "9A" => Some(Self::Slot9A),
            "9C" => Some(Self::Slot9C),
            "9D" => Some(Self::Slot9D),
            "82" => Some(Self::Slot82),
            "83" => Some(Self::Slot83),
            "84" => Some(Self::Slot84),
            "85" => Some(Self::Slot85),
            _ => None,
        }
    }

    pub fn cert_object_id(self) -> [u8; 3] {
        match self {
            Self::Slot9A => [0x5F, 0xC1, 0x05],
            Self::Slot9C => [0x5F, 0xC1, 0x0A],
            Self::Slot9D => [0x5F, 0xC1, 0x0B],
            Self::Slot82 => [0x5F, 0xC1, 0x0D],
            Self::Slot83 => [0x5F, 0xC1, 0x0E],
            Self::Slot84 => [0x5F, 0xC1, 0x0F],
            Self::Slot85 => [0x5F, 0xC1, 0x10],
        }
    }
}

impl fmt::Display for PivSlot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PivSlotPair {
    pub auth_slot: PivSlot,
    pub km_slot: PivSlot,
}

impl Default for PivSlotPair {
    fn default() -> Self {
        Self {
            auth_slot: PivSlot::Slot9A,
            km_slot: PivSlot::Slot9D,
        }
    }
}

pub const CANDIDATE_SLOT_PAIRS: [PivSlotPair; 3] = [
    PivSlotPair {
        auth_slot: PivSlot::Slot9A,
        km_slot: PivSlot::Slot9D,
    },
    PivSlotPair {
        auth_slot: PivSlot::Slot82,
        km_slot: PivSlot::Slot83,
    },
    PivSlotPair {
        auth_slot: PivSlot::Slot84,
        km_slot: PivSlot::Slot85,
    },
];

pub trait PivCardTransport {
    fn reader_name(&self) -> &str;
    fn atr_hex(&self) -> String;
    fn transmit_apdu(&mut self, apdu: &[u8]) -> Result<Vec<u8>, String>;

    /// Signs `message` using the card's PIV private key (default hashes with SHA-256 and
    /// issues `GENERAL AUTHENTICATE 0x87`; software test mocks may override to sign `message`
    /// directly via `ring::signature::EcdsaKeyPair`).
    fn sign_piv_message(&mut self, slot: PivSlot, message: &[u8]) -> Result<Vec<u8>, String> {
        let d = Sha256::digest(message);
        let mut digest_32 = [0u8; 32];
        digest_32.copy_from_slice(&d);
        sign_digest_p256(self, slot, &digest_32)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedKukuPivCert {
    pub cloud_url: String,
    pub key_id: String,
    pub user_hash_hex: String,
    pub km_slot: String,
    pub subject_pub_sec1_hex: String,
    pub pub_fp_hex: String,
    pub der_len: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SlotOccupancy {
    Empty,
    KukuManaged(ParsedKukuPivCert),
    ForeignCorporateCert,
}

pub fn split_sw(resp: &[u8]) -> Result<(&[u8], u8, u8), String> {
    if resp.len() < 2 {
        return Err("PIV APDU response shorter than 2 status bytes".into());
    }
    let n = resp.len();
    Ok((&resp[..n - 2], resp[n - 2], resp[n - 1]))
}

pub fn transmit_chained_get_response<T: PivCardTransport + ?Sized>(
    card: &mut T,
    cla: u8,
    ins: u8,
    p1: u8,
    p2: u8,
    data: &[u8],
) -> Result<Vec<u8>, String> {
    const MAX_CHUNK: usize = 240;
    let mut full_resp = Vec::new();
    let chunks: Vec<&[u8]> = if data.is_empty() {
        vec![&[][..]]
    } else {
        data.chunks(MAX_CHUNK).collect()
    };

    for (idx, chunk) in chunks.iter().enumerate() {
        let is_last = idx + 1 == chunks.len();
        let cmd_cla = if is_last { cla } else { cla | 0x10 };
        let mut apdu = Vec::with_capacity(6 + chunk.len());
        apdu.extend_from_slice(&[cmd_cla, ins, p1, p2]);
        if !chunk.is_empty() {
            apdu.push(chunk.len() as u8);
            apdu.extend_from_slice(chunk);
        }
        if is_last {
            apdu.push(0x00); // Le = 256
        }
        let raw = card.transmit_apdu(&apdu)?;
        let (body, sw1, sw2) = split_sw(&raw)?;
        if !is_last {
            if sw1 != 0x90 || sw2 != 0x00 {
                return Err(format!("PIV chained command failed: SW={sw1:02X}{sw2:02X}"));
            }
            continue;
        }
        full_resp.extend_from_slice(body);
        let mut cur_sw1 = sw1;
        let mut cur_sw2 = sw2;
        while cur_sw1 == 0x61 {
            let le = if cur_sw2 == 0 { 0x00 } else { cur_sw2 };
            let next_raw = card.transmit_apdu(&[0x00, 0xC0, 0x00, 0x00, le])?;
            let (next_body, n1, n2) = split_sw(&next_raw)?;
            full_resp.extend_from_slice(next_body);
            cur_sw1 = n1;
            cur_sw2 = n2;
        }
        if cur_sw1 != 0x90 || cur_sw2 != 0x00 {
            return Err(format!(
                "PIV APDU {ins:02X} failed: SW={cur_sw1:02X}{cur_sw2:02X}"
            ));
        }
    }
    Ok(full_resp)
}

pub fn select_piv_applet(card: &mut dyn PivCardTransport) -> Result<Vec<u8>, String> {
    transmit_chained_get_response(card, 0x00, 0xA4, 0x04, 0x00, &PIV_AID)
}

/// Probes remaining PIN retries (`0x00 0x20 0x00 0x80`) without consuming an attempt.
/// Returns `Some(retries)` when the card reports `63 Cx` or `69 83` (`0`).
pub fn probe_pin_retries(card: &mut dyn PivCardTransport) -> Result<Option<u8>, String> {
    let raw = card.transmit_apdu(&[0x00, 0x20, 0x00, PIV_KEY_PIN])?;
    let (_, sw1, sw2) = split_sw(&raw)?;
    if sw1 == 0x63 && (sw2 & 0xF0) == 0xC0 {
        Ok(Some(sw2 & 0x0F))
    } else if sw1 == 0x69 && sw2 == 0x83 {
        Ok(Some(0))
    } else if sw1 == 0x90 && sw2 == 0x00 {
        Ok(Some(3))
    } else {
        Ok(None)
    }
}

/// Verifies the user PIV PIN inside the hardware token, enforcing the anti-lockout threshold
/// (`retries <= guard_threshold` refuses automatic attempts unless `force` is set).
pub fn verify_pin(
    card: &mut dyn PivCardTransport,
    pin: &str,
    guard_threshold: u8,
    force: bool,
) -> Result<u8, String> {
    let trimmed = pin.trim();
    if trimmed.is_empty() || trimmed.len() > 8 {
        return Err("PIV PIN 长度必须为 1–8 个字符".into());
    }
    if !force && let Some(rem) = probe_pin_retries(card)? {
        if rem == 0 {
            return Err("安全密钥 PIV PIN 已被锁定，请使用 PUK 解锁后再试".into());
        }
        if rem <= guard_threshold {
            return Err(format!(
                "安全密钥 PIN 仅剩 {rem} 次重试机会（触发防锁卡保护 <= {guard_threshold}），请确认无误后手动强制重试"
            ));
        }
    }
    let mut padded = [0xFFu8; 8];
    let bytes = trimmed.as_bytes();
    padded[..bytes.len()].copy_from_slice(bytes);
    let mut apdu = Vec::with_capacity(13);
    apdu.extend_from_slice(&[0x00, 0x20, 0x00, PIV_KEY_PIN, 0x08]);
    apdu.extend_from_slice(&padded);
    zeroize_bytes(&mut padded);

    let raw = card.transmit_apdu(&apdu)?;
    zeroize_bytes(&mut apdu);
    let (_, sw1, sw2) = split_sw(&raw)?;
    if sw1 == 0x90 && sw2 == 0x00 {
        return Ok(3);
    }
    if sw1 == 0x63 && (sw2 & 0xF0) == 0xC0 {
        let rem = sw2 & 0x0F;
        return Err(format!("安全密钥 PIN 错误，剩余 {rem} 次重试机会"));
    }
    if sw1 == 0x69 && sw2 == 0x83 {
        return Err("安全密钥 PIN 重试次数耗尽，已被锁定".into());
    }
    Err(format!("PIV VERIFY PIN 失败: SW={sw1:02X}{sw2:02X}"))
}

pub fn encode_tlv(tag: u8, val: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + val.len());
    out.push(tag);
    push_der_len(&mut out, val.len());
    out.extend_from_slice(val);
    out
}

pub fn push_der_len(out: &mut Vec<u8>, len: usize) {
    if len < 0x80 {
        out.push(len as u8);
    } else if len <= 0xFF {
        out.push(0x81);
        out.push(len as u8);
    } else {
        out.push(0x82);
        out.push((len >> 8) as u8);
        out.push(len as u8);
    }
}

pub fn parse_tlv_len(buf: &[u8], offset: usize) -> Result<(usize, usize), String> {
    let first = *buf.get(offset).ok_or_else(|| "TLV truncated length".to_owned())?;
    if first < 0x80 {
        Ok((first as usize, offset + 1))
    } else if first == 0x81 {
        let b = *buf.get(offset + 1).ok_or_else(|| "TLV truncated 0x81".to_owned())?;
        Ok((b as usize, offset + 2))
    } else if first == 0x82 {
        let hi = *buf.get(offset + 1).ok_or_else(|| "TLV truncated 0x82 hi".to_owned())?;
        let lo = *buf.get(offset + 2).ok_or_else(|| "TLV truncated 0x82 lo".to_owned())?;
        Ok((((hi as usize) << 8) | (lo as usize), offset + 3))
    } else {
        Err("unsupported DER/BER length".into())
    }
}

pub fn parse_ber_tlv_find(buf: &[u8], target_tag: u8) -> Option<Vec<u8>> {
    let mut i = 0usize;
    while i < buf.len() {
        let tag = buf[i];
        i += 1;
        let (len, next) = parse_tlv_len(buf, i).ok()?;
        if next + len > buf.len() {
            return None;
        }
        let val = &buf[next..next + len];
        if tag == target_tag {
            return Some(val.to_vec());
        }
        i = next + len;
    }
    None
}

pub fn get_piv_data_object(
    card: &mut dyn PivCardTransport,
    obj_id: [u8; 3],
) -> Result<Option<Vec<u8>>, String> {
    let tag_list = encode_tlv(0x5C, &obj_id);
    match transmit_chained_get_response(card, 0x00, 0xCB, 0x3F, 0xFF, &tag_list) {
        Ok(raw) => Ok(parse_ber_tlv_find(&raw, 0x53).or(Some(raw))),
        Err(err) if err.contains("6A82") => Ok(None),
        Err(err) => Err(err),
    }
}

pub fn put_piv_data_object(
    card: &mut dyn PivCardTransport,
    obj_id: [u8; 3],
    payload: &[u8],
) -> Result<(), String> {
    let mut data = encode_tlv(0x5C, &obj_id);
    data.extend_from_slice(&encode_tlv(0x53, payload));
    let _ = transmit_chained_get_response(card, 0x00, 0xDB, 0x3F, 0xFF, &data)?;
    Ok(())
}

/// Reads the certificate stored in a PIV slot (`0x70` certificate inside `0x53` wrapper).
pub fn read_slot_cert_der(
    card: &mut dyn PivCardTransport,
    slot: PivSlot,
) -> Result<Option<Vec<u8>>, String> {
    let Some(obj) = get_piv_data_object(card, slot.cert_object_id())? else {
        return Ok(None);
    };
    if let Some(cert_bytes) = parse_ber_tlv_find(&obj, 0x70) {
        if cert_bytes.is_empty() {
            Ok(None)
        } else {
            Ok(Some(cert_bytes))
        }
    } else if obj.first() == Some(&0x30) {
        Ok(Some(obj))
    } else {
        Ok(None)
    }
}

pub fn write_slot_cert_der(
    card: &mut dyn PivCardTransport,
    slot: PivSlot,
    cert_der: &[u8],
) -> Result<(), String> {
    let mut inner = encode_tlv(0x70, cert_der);
    inner.extend_from_slice(&[0x71, 0x01, 0x00]); // CertInfo: uncompressed
    inner.extend_from_slice(&[0xFE, 0x00]); // LRC
    put_piv_data_object(card, slot.cert_object_id(), &inner)
}

/// Generates an on-chip P-256 keypair inside `slot`, returning the 65-byte SEC1 uncompressed public key.
pub fn generate_p256_keypair(
    card: &mut dyn PivCardTransport,
    slot: PivSlot,
) -> Result<Vec<u8>, String> {
    let tmpl = encode_tlv(0xAC, &[0x80, 0x01, PIV_ALG_ECC_P256]);
    let resp = transmit_chained_get_response(card, 0x00, 0x47, 0x00, slot.key_ref(), &tmpl)?;
    let outer = parse_ber_tlv_find(&resp, 0x7F)
        .or_else(|| {
            if resp.starts_with(&[0x7F, 0x49]) {
                let (_, next) = parse_tlv_len(&resp, 2).ok()?;
                Some(resp[next..].to_vec())
            } else {
                None
            }
        })
        .unwrap_or(resp);
    let pub_point = parse_ber_tlv_find(&outer, 0x86)
        .ok_or_else(|| "PIV GENERATE ASYMMETRIC KEY PAIR missing 0x86 public point".to_owned())?;
    if pub_point.len() != 65 || pub_point[0] != 0x04 {
        return Err(format!(
            "unexpected PIV P-256 public key length {}",
            pub_point.len()
        ));
    }
    Ok(pub_point)
}

/// Signs a 32-byte SHA-256 digest using PIV `GENERAL AUTHENTICATE` on `slot`, returning ASN.1 DER ECDSA signature.
pub fn sign_digest_p256<T: PivCardTransport + ?Sized>(
    card: &mut T,
    slot: PivSlot,
    digest_32: &[u8; 32],
) -> Result<Vec<u8>, String> {
    let mut inner = Vec::with_capacity(4 + 34);
    inner.extend_from_slice(&[0x82, 0x00]); // Empty response field
    inner.extend_from_slice(&encode_tlv(0x81, digest_32));
    let body = encode_tlv(0x7C, &inner);
    let resp = transmit_chained_get_response(
        card,
        0x00,
        0x87,
        PIV_ALG_ECC_P256,
        slot.key_ref(),
        &body,
    )?;
    let dyn_auth = parse_ber_tlv_find(&resp, 0x7C).unwrap_or(resp);
    parse_ber_tlv_find(&dyn_auth, 0x82)
        .ok_or_else(|| "PIV GENERAL AUTHENTICATE sign response missing 0x82".to_owned())
}

/// Performs hardware ECDH P-256 key agreement on `slot` (`9D`/`83`) against a 65-byte SEC1 peer ephemeral public key.
pub fn ecdh_agree_p256(
    card: &mut dyn PivCardTransport,
    slot: PivSlot,
    ephemeral_pub_sec1: &[u8],
) -> Result<[u8; 32], String> {
    if ephemeral_pub_sec1.len() != 65 || ephemeral_pub_sec1[0] != 0x04 {
        return Err("invalid SEC1 P-256 ephemeral public key".into());
    }
    let mut inner = Vec::with_capacity(4 + 67);
    inner.extend_from_slice(&[0x82, 0x00]);
    inner.extend_from_slice(&encode_tlv(0x85, ephemeral_pub_sec1));
    let body = encode_tlv(0x7C, &inner);
    let resp = transmit_chained_get_response(
        card,
        0x00,
        0x87,
        PIV_ALG_ECC_P256,
        slot.key_ref(),
        &body,
    )?;
    let dyn_auth = parse_ber_tlv_find(&resp, 0x7C).unwrap_or(resp);
    let shared = parse_ber_tlv_find(&dyn_auth, 0x82)
        .ok_or_else(|| "PIV ECDH response missing 0x82 shared secret".to_owned())?;
    if shared.len() != 32 {
        return Err(format!("unexpected P-256 ECDH secret length {}", shared.len()));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&shared);
    Ok(out)
}

pub fn read_printed_info(card: &mut dyn PivCardTransport) -> Result<Option<Vec<u8>>, String> {
    let Some(obj) = get_piv_data_object(card, PRINTED_INFO_OBJ)? else {
        return Ok(None);
    };
    Ok(parse_ber_tlv_find(&obj, 0x01).or(Some(obj)))
}

pub fn write_printed_info(card: &mut dyn PivCardTransport, data: &[u8]) -> Result<(), String> {
    if data.len() > 1536 {
        return Err(format!(
            "0x5FC109 Printed Info payload {} bytes exceeds 1536 byte cap",
            data.len()
        ));
    }
    let inner = encode_tlv(0x01, data);
    put_piv_data_object(card, PRINTED_INFO_OBJ, &inner)
}

// ============================================================================
// Compact KuKu X.509 v3 Certificate Codec (OIDs 1.3.6.1.4.1.62990.1.1..4)
// ============================================================================

const OID_KUKU_CLOUD_URL: [u8; 10] = [0x2B, 0x06, 0x01, 0x04, 0x01, 0x83, 0xEC, 0x1E, 0x01, 0x01];
const OID_KUKU_KEY_ID: [u8; 10] = [0x2B, 0x06, 0x01, 0x04, 0x01, 0x83, 0xEC, 0x1E, 0x01, 0x02];
const OID_KUKU_USER_HASH: [u8; 10] = [0x2B, 0x06, 0x01, 0x04, 0x01, 0x83, 0xEC, 0x1E, 0x01, 0x03];
const OID_KUKU_KM_SLOT: [u8; 10] = [0x2B, 0x06, 0x01, 0x04, 0x01, 0x83, 0xEC, 0x1E, 0x01, 0x04];

fn der_wrap(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + body.len());
    out.push(tag);
    push_der_len(&mut out, body.len());
    out.extend_from_slice(body);
    out
}

fn der_extension(oid: &[u8], raw_extn_value: &[u8]) -> Vec<u8> {
    let mut body = der_wrap(0x06, oid);
    body.extend_from_slice(&der_wrap(0x04, raw_extn_value));
    der_wrap(0x30, &body)
}

/// Builds a compact DER-encoded X.509 v3 KuKu PIV Identity certificate (`<= 650 bytes`)
/// embedding `cloud_url`, `key_id`, `user_id_hash`, and paired key-management slot.
pub fn build_compact_kuku_x509_cert(
    cloud_url: &str,
    key_id: &str,
    user_id: &str,
    km_slot: PivSlot,
    subject_pub_sec1: &[u8],
    serial_bytes: &[u8],
) -> Result<Vec<u8>, String> {
    if subject_pub_sec1.len() != 65 || subject_pub_sec1[0] != 0x04 {
        return Err("subject P-256 public key must be 65-byte uncompressed SEC1".into());
    }
    let user_hash = Sha256::digest(format!("{}|{}", user_id.trim(), key_id.trim()).as_bytes());
    let cn_val = format!("kuku-piv:{}", key_id.trim());

    let mut serial = serial_bytes.to_vec();
    if serial.is_empty() {
        serial.push(0x01);
    }
    if serial[0] & 0x80 != 0 {
        serial.insert(0, 0x00);
    }

    // Version [0] EXPLICIT INTEGER 2 (v3)
    let version = der_wrap(0xA0, &der_wrap(0x02, &[0x02]));
    let serial_der = der_wrap(0x02, &serial);
    // AlgId: ecdsa-with-SHA256 (1.2.840.10045.4.3.2)
    let ecdsa_sha256_oid = [0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02];
    let sig_alg = der_wrap(0x30, &der_wrap(0x06, &ecdsa_sha256_oid));
    // Name: CN=<cn_val>
    let cn_oid = [0x55, 0x04, 0x03];
    let mut atv = der_wrap(0x06, &cn_oid);
    atv.extend_from_slice(&der_wrap(0x0C, cn_val.as_bytes()));
    let rdn = der_wrap(0x31, &der_wrap(0x30, &atv));
    let name = der_wrap(0x30, &rdn);
    // Validity: 2026-01-01 to 2046-01-01 UTCTime
    let mut val_body = der_wrap(0x17, b"260101000000Z");
    val_body.extend_from_slice(&der_wrap(0x17, b"460101000000Z"));
    let validity = der_wrap(0x30, &val_body);

    // SubjectPublicKeyInfo: ecPublicKey (1.2.840.10045.2.1) + prime256v1 (1.2.840.10045.3.1.7)
    let ec_pub_oid = [0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01];
    let p256_oid = [0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
    let mut spki_alg_body = der_wrap(0x06, &ec_pub_oid);
    spki_alg_body.extend_from_slice(&der_wrap(0x06, &p256_oid));
    let spki_alg = der_wrap(0x30, &spki_alg_body);
    let mut bit_str = Vec::with_capacity(66);
    bit_str.push(0x00);
    bit_str.extend_from_slice(subject_pub_sec1);
    let mut spki_body = spki_alg;
    spki_body.extend_from_slice(&der_wrap(0x03, &bit_str));
    let spki = der_wrap(0x30, &spki_body);

    // Extensions [3] EXPLICIT SEQUENCE OF Extension
    let mut exts_body = Vec::new();
    exts_body.extend_from_slice(&der_extension(
        &OID_KUKU_CLOUD_URL,
        &der_wrap(0x0C, cloud_url.trim().as_bytes()),
    ));
    exts_body.extend_from_slice(&der_extension(
        &OID_KUKU_KEY_ID,
        &der_wrap(0x0C, key_id.trim().as_bytes()),
    ));
    exts_body.extend_from_slice(&der_extension(
        &OID_KUKU_USER_HASH,
        &der_wrap(0x04, &user_hash[..16]),
    ));
    exts_body.extend_from_slice(&der_extension(
        &OID_KUKU_KM_SLOT,
        &der_wrap(0x02, &[km_slot.key_ref()]),
    ));
    let extensions = der_wrap(0xA3, &der_wrap(0x30, &exts_body));

    let mut tbs_body = Vec::new();
    tbs_body.extend_from_slice(&version);
    tbs_body.extend_from_slice(&serial_der);
    tbs_body.extend_from_slice(&sig_alg);
    tbs_body.extend_from_slice(&name);
    tbs_body.extend_from_slice(&validity);
    tbs_body.extend_from_slice(&name);
    tbs_body.extend_from_slice(&spki);
    tbs_body.extend_from_slice(&extensions);
    let tbs = der_wrap(0x30, &tbs_body);

    // Self-contained structural signature placeholder (integrity checked by cloud key registry & PIV hardware)
    let sig_digest = Sha256::digest(&tbs);
    let mut sig_bits = Vec::with_capacity(33);
    sig_bits.push(0x00);
    sig_bits.extend_from_slice(&sig_digest);

    let mut cert_body = tbs;
    cert_body.extend_from_slice(&sig_alg);
    cert_body.extend_from_slice(&der_wrap(0x03, &sig_bits));
    Ok(der_wrap(0x30, &cert_body))
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn read_der_tlv_at(buf: &[u8], offset: usize) -> Option<(u8, &[u8], usize)> {
    let tag = *buf.get(offset)?;
    let (len, start) = parse_tlv_len(buf, offset + 1).ok()?;
    let end = start.checked_add(len)?;
    if end > buf.len() {
        return None;
    }
    Some((tag, &buf[start..end], end))
}

fn extract_extension_value<'a>(cert_der: &'a [u8], oid: &[u8]) -> Option<&'a [u8]> {
    let needle = der_wrap(0x06, oid);
    let pos = find_subslice(cert_der, &needle)?;
    let after_oid = pos + needle.len();
    let (tag, ext_val, _) = read_der_tlv_at(cert_der, after_oid)?;
    if tag == 0x04 {
        Some(ext_val)
    } else {
        // Skip optional `BOOLEAN critical`
        let (_, _, next) = read_der_tlv_at(cert_der, after_oid)?;
        let (tag2, ext_val2, _) = read_der_tlv_at(cert_der, next)?;
        if tag2 == 0x04 { Some(ext_val2) } else { None }
    }
}

pub fn parse_kuku_x509_cert(cert_der: &[u8]) -> Option<ParsedKukuPivCert> {
    let url_der = extract_extension_value(cert_der, &OID_KUKU_CLOUD_URL)?;
    let (_, url_bytes, _) = read_der_tlv_at(url_der, 0)?;
    let cloud_url = std::str::from_utf8(url_bytes).ok()?.to_owned();

    let kid_der = extract_extension_value(cert_der, &OID_KUKU_KEY_ID)?;
    let (_, kid_bytes, _) = read_der_tlv_at(kid_der, 0)?;
    let key_id = std::str::from_utf8(kid_bytes).ok()?.to_owned();

    let uh_der = extract_extension_value(cert_der, &OID_KUKU_USER_HASH)?;
    let (_, uh_bytes, _) = read_der_tlv_at(uh_der, 0)?;
    let user_hash_hex = kuku_proto::hex_encode(uh_bytes);

    let km_slot = if let Some(km_der) = extract_extension_value(cert_der, &OID_KUKU_KM_SLOT)
        && let Some((_, km_bytes, _)) = read_der_tlv_at(km_der, 0)
        && let Some(&b) = km_bytes.first()
    {
        format!("{b:02X}")
    } else {
        "9D".to_owned()
    };

    // Extract uncompressed P-256 BIT STRING `[0x00, 0x04, ... 64B]`
    let p256_oid_der = der_wrap(0x06, &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07]);
    let subject_pub_sec1_hex = if let Some(oid_pos) = find_subslice(cert_der, &p256_oid_der) {
        let mut cursor = oid_pos + p256_oid_der.len();
        let mut found_hex = String::new();
        while cursor < cert_der.len().min(oid_pos + 128) {
            if let Some((tag, val, next)) = read_der_tlv_at(cert_der, cursor) {
                if tag == 0x03 && val.len() == 66 && val[0] == 0x00 && val[1] == 0x04 {
                    found_hex = kuku_proto::hex_encode(&val[1..]);
                    break;
                }
                cursor = next;
            } else {
                break;
            }
        }
        found_hex
    } else {
        String::new()
    };

    let pub_fp_hex = if !subject_pub_sec1_hex.is_empty()
        && let Ok(raw_pub) = kuku_proto::hex_decode_vec(&subject_pub_sec1_hex)
    {
        kuku_proto::hex_encode(&Sha256::digest(&raw_pub))
    } else {
        String::new()
    };

    Some(ParsedKukuPivCert {
        cloud_url,
        key_id,
        user_hash_hex,
        km_slot,
        subject_pub_sec1_hex,
        pub_fp_hex,
        der_len: cert_der.len(),
    })
}

pub fn inspect_slot_occupancy(
    card: &mut dyn PivCardTransport,
    slot: PivSlot,
) -> Result<SlotOccupancy, String> {
    let Some(der) = read_slot_cert_der(card, slot)? else {
        return Ok(SlotOccupancy::Empty);
    };
    if let Some(parsed) = parse_kuku_x509_cert(&der) {
        Ok(SlotOccupancy::KukuManaged(parsed))
    } else {
        Ok(SlotOccupancy::ForeignCorporateCert)
    }
}

/// Inspects candidate PIV slot pairs (`9A/9D` -> `82/83` -> `84/85`), automatically avoiding
/// overwriting foreign corporate smartcard certificates (`docs/22` §1.1 & §4.2).
pub fn select_available_piv_slot_pair(
    card: &mut dyn PivCardTransport,
) -> Result<(PivSlotPair, bool), String> {
    let mut skipped_corporate = false;
    for pair in CANDIDATE_SLOT_PAIRS {
        let auth_occ = inspect_slot_occupancy(card, pair.auth_slot)?;
        let km_occ = inspect_slot_occupancy(card, pair.km_slot)?;
        if matches!(auth_occ, SlotOccupancy::ForeignCorporateCert)
            || matches!(km_occ, SlotOccupancy::ForeignCorporateCert)
        {
            skipped_corporate = true;
            continue;
        }
        return Ok((pair, skipped_corporate));
    }
    Err("安全密钥上可用 PIV 槽位（9A/9D、82/83、84/85）均已被非 KuKu 证书占用".into())
}

/// Scans `9A`, `82`, `84` for an existing KuKu PIV Identity certificate.
pub fn find_enrolled_kuku_slot(
    card: &mut dyn PivCardTransport,
) -> Result<Option<(PivSlotPair, ParsedKukuPivCert)>, String> {
    for pair in CANDIDATE_SLOT_PAIRS {
        if let SlotOccupancy::KukuManaged(parsed) = inspect_slot_occupancy(card, pair.auth_slot)? {
            let km_slot = PivSlot::parse_str(&parsed.km_slot).unwrap_or(pair.km_slot);
            return Ok(Some((
                PivSlotPair {
                    auth_slot: pair.auth_slot,
                    km_slot,
                },
                parsed,
            )));
        }
    }
    Ok(None)
}
