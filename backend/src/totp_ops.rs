//! Shared Authenticator TOTP 2FA operations for `kuku-remote-backend`, `kuku-remote-lite`,
//! and desktop shells (`docs/30-AUTHENTICATOR-TOTP-2FA-ARCHITECTURE.md`, Issue #39).

#[cfg(feature = "cloud")]
use kuku_proto::cloud::{
    CloudLoginOrMfaResponse, TotpConfirmRequest, TotpConfirmResponse, TotpDisableRequest,
    TotpPolicyRequest, TotpPolicyResponse, TotpRecoveryCodesResponse,
    TotpRegenerateRecoveryRequest, TotpSetupRequest, TotpSetupResponse, TotpStatusResponse,
    TotpStepUpVerifyResponse, TotpVerifyRequest,
};
#[cfg(feature = "cloud")]
use kuku_proto::{CloudLoginRequest, CloudLoginResponse};
#[cfg(feature = "cloud")]
use kuku_remote::CloudClient;

#[cfg(feature = "cloud")]
use crate::RemoteAppState;

#[cfg(feature = "cloud")]
fn active_session(state: &RemoteAppState) -> Result<(String, String), String> {
    let (url_opt, tok_opt) = state
        .account
        .read()
        .map(|a| (a.cloud_url.clone(), a.access_token.clone()))
        .unwrap_or((None, None));
    match (url_opt, tok_opt) {
        (Some(url), Some(tok)) if !url.trim().is_empty() && !tok.trim().is_empty() => Ok((url, tok)),
        _ => Err("请先登录 KuKu 云端账号".into()),
    }
}

#[cfg(feature = "cloud")]
pub async fn cloud_login_mfa(
    cloud_url: &str,
    req: &CloudLoginRequest,
) -> Result<CloudLoginOrMfaResponse, String> {
    CloudClient::new(cloud_url).login_mfa(req).await
}

#[cfg(feature = "cloud")]
pub async fn totp_status(state: &RemoteAppState) -> Result<TotpStatusResponse, String> {
    let (url, tok) = active_session(state)?;
    CloudClient::new(&url).totp_status(&tok).await
}

#[cfg(feature = "cloud")]
pub async fn totp_setup(
    state: &RemoteAppState,
    password: Option<String>,
    piv_step_up_token: Option<String>,
) -> Result<TotpSetupResponse, String> {
    let (url, tok) = active_session(state)?;
    CloudClient::new(&url)
        .totp_setup(
            &tok,
            &TotpSetupRequest {
                password,
                piv_step_up_token,
            },
        )
        .await
}

#[cfg(feature = "cloud")]
pub async fn totp_confirm(
    state: &RemoteAppState,
    code: String,
) -> Result<TotpConfirmResponse, String> {
    let (url, tok) = active_session(state)?;
    CloudClient::new(&url)
        .totp_confirm(&tok, &TotpConfirmRequest { code })
        .await
}

#[cfg(feature = "cloud")]
pub async fn totp_verify_login(
    cloud_url: &str,
    mfa_challenge_token: String,
    code: Option<String>,
    recovery_code: Option<String>,
) -> Result<CloudLoginResponse, String> {
    CloudClient::new(cloud_url)
        .totp_verify_login(&TotpVerifyRequest {
            mfa_challenge_token: Some(mfa_challenge_token),
            code,
            recovery_code,
        })
        .await
}

#[cfg(feature = "cloud")]
pub async fn totp_verify_step_up(
    state: &RemoteAppState,
    code: Option<String>,
    recovery_code: Option<String>,
) -> Result<TotpStepUpVerifyResponse, String> {
    let (url, tok) = active_session(state)?;
    CloudClient::new(&url)
        .totp_verify_step_up(
            &tok,
            &TotpVerifyRequest {
                mfa_challenge_token: None,
                code,
                recovery_code,
            },
        )
        .await
}

#[cfg(feature = "cloud")]
pub async fn totp_disable(
    state: &RemoteAppState,
    req: TotpDisableRequest,
) -> Result<(), String> {
    let (url, tok) = active_session(state)?;
    CloudClient::new(&url).totp_disable(&tok, &req).await
}

#[cfg(feature = "cloud")]
pub async fn totp_regenerate_recovery(
    state: &RemoteAppState,
    code: String,
) -> Result<TotpRecoveryCodesResponse, String> {
    let (url, tok) = active_session(state)?;
    CloudClient::new(&url)
        .totp_regenerate_recovery(&tok, &TotpRegenerateRecoveryRequest { code })
        .await
}

#[cfg(feature = "cloud")]
pub async fn totp_set_policy(
    state: &RemoteAppState,
    require_totp_even_with_piv: bool,
) -> Result<TotpPolicyResponse, String> {
    let (url, tok) = active_session(state)?;
    CloudClient::new(&url)
        .totp_set_policy(
            &tok,
            &TotpPolicyRequest {
                require_totp_even_with_piv,
            },
        )
        .await
}
