//! Hardware Security Key PIV (NIST SP 800-73-4) Authentication, `9D`/`83` ECDH Envelope
//! Encryption, `0x5FC109` Bootstrap Storage, and PC/SC Removal Watchdog (`docs/22` §4).

pub mod apdu;
pub mod envelope;
pub mod transport;
pub mod watcher;

pub use apdu::{
    CANDIDATE_SLOT_PAIRS, PRINTED_INFO_OBJ, ParsedKukuPivCert, PivCardTransport, PivSlot,
    PivSlotPair, SlotOccupancy, build_compact_kuku_x509_cert, ecdh_agree_p256,
    find_enrolled_kuku_slot, generate_p256_keypair, parse_kuku_x509_cert, probe_pin_retries,
    read_printed_info, read_slot_cert_der, select_available_piv_slot_pair, select_piv_applet,
    sign_digest_p256, verify_pin, write_printed_info, write_slot_cert_der,
};
pub use envelope::{
    BOOTSTRAP_MAGIC, MAX_BOOTSTRAP_BYTES, PivBootstrapSecretPayload,
    PortableVaultHeader, PortableVaultPayload, VAULT_MAGIC, build_passphrase_keyslot,
    build_piv_keyslot, open_piv_bootstrap_envelope, open_portable_vault_with_piv,
    open_portable_vault_with_vmk, parse_portable_vault_header, seal_piv_bootstrap_envelope,
    seal_portable_vault_bytes, sha256_hex_bytes, unwrap_32_hex_key_piv_ecdh,
    unwrap_32_key_argon2id, wrap_32_hex_key_piv_p256, wrap_32_key_argon2id,
};
pub use transport::{
    MockPivCard, PcscCard, PcscContext, connect_first_piv_card, list_piv_readers,
};
pub use watcher::PivPresenceWatcher;

#[cfg(test)]
mod tests {
    use super::*;
    use kuku_proto::{canonical_piv_auth_message, derive_piv_portable_device_id};
    use rand::RngCore;
    use ring::signature::{ECDSA_P256_SHA256_ASN1, UnparsedPublicKey};

    #[test]
    fn mock_piv_pin_guard_blocks_at_threshold_and_allows_valid_pin() {
        let mut card = MockPivCard::new("Mock YubiKey 5C", "654321");
        select_piv_applet(&mut card).unwrap();

        card.set_pin_retries_for_test(2);
        let err = verify_pin(&mut card, "654321", 2, false).unwrap_err();
        assert!(err.contains("防锁卡保护"), "unexpected err: {err}");

        // Force retry succeeds and resets retries to 3
        let rem = verify_pin(&mut card, "654321", 2, true).unwrap();
        assert_eq!(rem, 3);
        assert_eq!(probe_pin_retries(&mut card).unwrap(), Some(3));
    }

    #[test]
    fn corporate_smartcard_occupancy_falls_back_to_retired_82_83() {
        let mut card = MockPivCard::new("Corp YubiKey", "112233");
        select_piv_applet(&mut card).unwrap();
        card.seed_foreign_corporate_cert(PivSlot::Slot9A);

        let (pair, skipped_corp) = select_available_piv_slot_pair(&mut card).unwrap();
        assert!(skipped_corp);
        assert_eq!(pair.auth_slot, PivSlot::Slot82);
        assert_eq!(pair.km_slot, PivSlot::Slot83);
    }

    #[test]
    fn full_piv_provision_ecdh_vault_bootstrap_and_auth_signature_roundtrip() {
        let mut card = MockPivCard::new("YubiKey 5 Nano", "887766");
        select_piv_applet(&mut card).unwrap();
        verify_pin(&mut card, "887766", 2, false).unwrap();

        let (pair, skipped) = select_available_piv_slot_pair(&mut card).unwrap();
        assert!(!skipped);
        assert_eq!(pair.auth_slot, PivSlot::Slot9A);
        assert_eq!(pair.km_slot, PivSlot::Slot9D);

        let auth_pub = generate_p256_keypair(&mut card, pair.auth_slot).unwrap();
        let km_pub = generate_p256_keypair(&mut card, pair.km_slot).unwrap();

        let key_id = "pivk_01JTESTKEY99";
        let cert_der = build_compact_kuku_x509_cert(
            "https://api.kukuvm.com",
            key_id,
            "usr_test_1",
            pair.km_slot,
            &auth_pub,
            &[0x12, 0x34, 0x56],
        )
        .unwrap();
        assert!(cert_der.len() <= 650, "cert_der too large: {}", cert_der.len());
        write_slot_cert_der(&mut card, pair.auth_slot, &cert_der).unwrap();

        let (found_pair, parsed) = find_enrolled_kuku_slot(&mut card).unwrap().unwrap();
        assert_eq!(found_pair, pair);
        assert_eq!(parsed.key_id, key_id);
        assert_eq!(parsed.cloud_url, "https://api.kukuvm.com");
        assert_eq!(parsed.km_slot, "9D");

        // 0x5FC109 PIN-protected bootstrap envelope roundtrip
        let boot_secret = PivBootstrapSecretPayload {
            cloud_base_url: "https://api.kukuvm.com".into(),
            fallback_cloud_urls: vec!["https://cloud.kukuvm.com".into()],
            fallback_relay_ws_urls: vec![],
            sync_root_hint: "sr_01".into(),
            updated_at_ms: 1_760_000_000_000,
        };
        let sealed_boot =
            seal_piv_bootstrap_envelope(key_id, pair.km_slot, &km_pub, &boot_secret).unwrap();
        assert!(sealed_boot.len() <= MAX_BOOTSTRAP_BYTES);
        write_printed_info(&mut card, &sealed_boot).unwrap();
        let raw_boot = read_printed_info(&mut card).unwrap().unwrap();
        let (boot_kid, opened_boot) = open_piv_bootstrap_envelope(&mut card, &raw_boot).unwrap();
        assert_eq!(boot_kid, key_id);
        assert_eq!(opened_boot, boot_secret);

        // KKV1 Multi-Keyslot vault.enc roundtrip via PIV 9D ECDH + Argon2id fallback
        let mut vmk = [0u8; 32];
        rand::rng().fill_bytes(&mut vmk);
        let ks_piv = build_piv_keyslot(
            "ks_piv_primary",
            key_id,
            pair.km_slot,
            &km_pub,
            "kuku-vmk-v1|vlt_1",
            &vmk,
        )
        .unwrap();
        let ks_pass = build_passphrase_keyslot(
            "ks_recovery",
            "MyBackupPhrase#2026",
            "kuku-vmk-v1|vlt_1",
            &vmk,
        )
        .unwrap();
        let payload = PortableVaultPayload {
            cloud_base_url: Some("https://api.kukuvm.com".into()),
            sync_dek_hex: Some("aa".repeat(32)),
            updated_at_ms: 12345,
            ..Default::default()
        };
        let vault_bytes =
            seal_portable_vault_bytes("vlt_1", 1, vec![ks_piv, ks_pass], &vmk, &payload).unwrap();

        let (opened_vmk, hdr, opened_payload) =
            open_portable_vault_with_piv(&mut card, key_id, pair.km_slot, &vault_bytes).unwrap();
        assert_eq!(opened_vmk, vmk);
        assert_eq!(hdr.revision, 1);
        assert_eq!(opened_payload.sync_dek_hex.as_deref(), payload.sync_dek_hex.as_deref());

        // Verify domain-bound login signature matches ring's UnparsedPublicKey
        let dev_id = derive_piv_portable_device_id(key_id);
        let msg = canonical_piv_auth_message(
            "https://api.kukuvm.com",
            "ch_1",
            "sn_1",
            "cn_1",
            &dev_id,
            &parsed.pub_fp_hex,
        );
        let sig = card.sign_piv_message(pair.auth_slot, msg.as_bytes()).unwrap();
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, &auth_pub)
            .verify(msg.as_bytes(), &sig)
            .expect("ring must verify PIV signature");
    }
}
