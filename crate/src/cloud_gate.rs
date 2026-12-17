//! Compile-time Cloud Feature Gate for `kuku-remote`.
//!
//! When `feature = "cloud"` is enabled (the default for official builds), all KuKu Cloud account,
//! signaling mesh, official relay pool, and OTA functions are active.
//! When compiled with `--no-default-features` (without `cloud`), cloud account & official service
//! code is completely excluded from the binary while LAN discovery, direct P2P/IP connections,
//! self-hosted relays (`kuku-relay`), E2EE, terminal, file transfer, and MCP remain 100% functional.

/// Compile-time flag indicating whether KuKu Cloud account & official relay support is compiled in.
pub const CLOUD_ENABLED: bool = cfg!(feature = "cloud");

/// Standard error message returned by cloud-gated stubs when compiled without `feature = "cloud"`.
pub const CLOUD_DISABLED_ERR: &str =
    "cloud_feature_disabled: this build was compiled without KuKu Cloud support";

/// Returns `true` if KuKu Cloud account & official service support was compiled in.
#[inline]
pub const fn is_cloud_enabled() -> bool {
    CLOUD_ENABLED
}

/// Returns the active signed Cloud `DeviceMeshLease` if `feature = "cloud"` is enabled;
/// always `None` in cloud-free self-compiled builds.
#[inline]
pub fn active_cloud_lease() -> Option<kuku_proto::DeviceMeshLease> {
    crate::cloud::active_cloud_lease()
}

/// Returns the pinned Cloud authority Ed25519 public key if `feature = "cloud"` is enabled;
/// always `None` in cloud-free self-compiled builds.
#[inline]
pub fn trusted_cloud_authority_pubkey() -> Option<String> {
    crate::cloud::trusted_cloud_authority_pubkey()
}

/// Returns whether official Cloud relay scheduling restricts to `OfficialManaged` nodes;
/// always `false` in cloud-free self-compiled builds.
#[inline]
pub fn prefer_official_relay_only() -> bool {
    crate::cloud::prefer_official_relay_only()
}
