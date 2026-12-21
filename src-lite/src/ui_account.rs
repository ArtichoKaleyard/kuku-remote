//! Account, QR/App-SSO login, and Mesh Devices view for `kuku-remote-lite`.

use std::sync::Arc;

use cpui::{Color, IconName, Rect, Ui};
use kuku_remote_backend::ops;
use qrcode::QrCode;

use crate::state::{localize_lite_error, qr_status_label, LiteAppState, LiteMsg, Tab};
use crate::ui_remote::{classify_mesh_device, render_grouped_mesh_devices, DeviceStatus};

pub fn render_account_tab(state: &mut LiteAppState, ui: &mut Ui<'_>) {
    let lang = state.lang;
    let backend = Arc::clone(&state.backend);
    let account = state.account.clone();
    let connecting = state.is_busy("remote_connect");
    let theme = ui.theme();

    ui.column().w_fill().gap(14).children(|ui| {
        if account.signed_in {
            ui.card().w_fill().children(|ui| {
                ui.column().w_fill().gap(10).children(|ui| {
                    ui.row().w_fill().gap(8).items_center().children(|ui| {
                        ui.icon(IconName::User).size(18).text_color(theme.accent);
                        ui.heading(lang.pick("账号已登录", "Signed In"));
                        ui.spacer();
                        ui.badge(&account.policy.plan_id).primary();
                        if account.cloud_online {
                            ui.badge(lang.pick("云信令在线", "Cloud Online")).success();
                        } else {
                            ui.badge(lang.pick("离线/重连中", "Cloud Offline")).warning();
                        }
                    });
                    ui.row()
                        .w_fill()
                        .p(12)
                        .gap(12)
                        .bg_muted()
                        .rounded_md()
                        .items_center()
                        .children(|ui| {
                            ui.column().w_fill().min_w(0).gap(3).children(|ui| {
                                ui.text(format!(
                                    "{} ({})",
                                    account.display_name.as_deref().unwrap_or("User"),
                                    account.email.as_deref().unwrap_or("-")
                                ))
                                .font_semibold()
                                .truncate();
                                ui.text(format!(
                                    "{}: {}",
                                    lang.pick("云端服务器", "Cloud URL"),
                                    account
                                        .cloud_url
                                        .as_deref()
                                        .unwrap_or(kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL)
                                ))
                                .text_sm()
                                .muted()
                                .mono()
                                .truncate();
                            });
                            ui.row().gap(8).items_center().children(|ui| {
                                if ui
                                    .button(lang.pick("刷新权限", "Refresh Policy"))
                                    .icon(IconName::Refresh)
                                    .outline()
                                    .small()
                                    .clicked()
                                {
                                    let b = Arc::clone(&backend);
                                    state.spawn_backend(async move {
                                        LiteMsg::AccountUpdated(
                                            ops::refresh_cloud_policy(&b).await,
                                        )
                                    });
                                }
                                if ui
                                    .button(lang.pick("退出登录", "Sign Out"))
                                    .icon(IconName::LogOut)
                                    .danger()
                                    .small()
                                    .clicked()
                                {
                                    let b = Arc::clone(&backend);
                                    state.spawn_backend(async move {
                                        LiteMsg::AccountUpdated(ops::sign_out_account(&b).await)
                                    });
                                }
                            });
                        });
                    if let Some(ref err) = account.cloud_error {
                        let localized_err = localize_lite_error(lang, err);
                        ui.text(format!(
                            "{}: {localized_err}",
                            lang.pick("云端提示", "Cloud note")
                        ))
                        .text_sm()
                        .muted();
                    }
                });
            });
            #[cfg(feature = "cloud")]
            if account.trust_mode != "temporary" {
                render_session_prefs_cloud_sync_card(state, ui);
            }
        } else {
            if !state.auth_context_loaded {
                state.auth_context_loaded = true;
                let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                let b = Arc::clone(&backend);
                state.spawn_backend(async move {
                    LiteMsg::AuthContextLoaded(ops::get_cloud_auth_context(Some(cloud), &b).await)
                });
            }
            let auth_ctx = state.auth_context.clone();
            let turnstile_on = auth_ctx.as_ref().is_some_and(|c| c.turnstile_enabled);
            let reg_needs_otp = auth_ctx
                .as_ref()
                .is_some_and(|c| c.require_email_code_for_register);
            let login_otp_enabled = auth_ctx
                .as_ref()
                .is_some_and(|c| c.enable_email_code_login);
            let otp_needs_captcha = auth_ctx
                .as_ref()
                .is_some_and(|c| c.require_captcha_for_email_code);
            let now_ms = kuku_remote::now_epoch_ms();
            let cooldown_left_s = state
                .email_code_cooldown_until_ms
                .saturating_sub(now_ms)
                .div_ceil(1000);
            let can_direct_email_otp = !turnstile_on && !otp_needs_captcha;

            // Login / Register / QR / App-SSO Card (clean stacked fields, zero overflow)
            ui.card().w_fill().children(|ui| {
                ui.column().w_fill().gap(10).children(|ui| {
                    ui.row().w_fill().gap(8).items_center().children(|ui| {
                        ui.icon(IconName::LogIn).size(18).text_color(theme.accent);
                        ui.heading(lang.pick("登录 KuKu 远控账号", "Sign In to KuKu Remote"));
                    });

                    if turnstile_on {
                        ui.column()
                            .w_fill()
                            .p(10)
                            .gap(4)
                            .bg_muted()
                            .rounded_md()
                            .children(|ui| {
                                ui.text(lang.pick(
                                    "服务端已启用 Cloudflare 人机安全验证（CF盾）",
                                    "Cloudflare Turnstile human verification is enabled",
                                ))
                                .text_sm()
                                .font_semibold()
                                .text_color(theme.accent);
                                ui.text(lang.pick(
                                    "Lite 精简版为纯 CPU 渲染（无内嵌浏览器），请点击下方「浏览器 SSO 登录」或「扫码登录」完成 CF 盾与邮箱验证。",
                                    "KuKu Remote Lite has no embedded WebView. Use 'App SSO' or 'QR Login' below to complete Cloudflare Turnstile and email verification.",
                                ))
                                .text_sm()
                                .muted();
                            });
                    } else if otp_needs_captcha && (reg_needs_otp || login_otp_enabled) {
                        ui.column()
                            .w_fill()
                            .p(10)
                            .gap(4)
                            .bg_muted()
                            .rounded_md()
                            .children(|ui| {
                                ui.text(lang.pick(
                                    "发送邮箱验证码需图形验证码校验，请使用「浏览器 SSO 登录」或「扫码登录」完成验证。",
                                    "Email OTP requires a graphic CAPTCHA. Use 'App SSO' or 'QR Login' below to complete verification.",
                                ))
                                .text_sm()
                                .muted();
                            });
                    }

                    ui.column().w_fill().gap(8).children(|ui| {
                        ui.row().w_fill().gap(10).children(|ui| {
                            ui.column().w_fill().min_w(0).gap(4).children(|ui| {
                                ui.text(lang.pick("账号邮箱", "Email")).text_sm().muted();
                                ui.text_input(&mut state.email_input)
                                    .placeholder("name@example.com")
                                    .w_fill();
                            });
                            ui.column().w_fill().min_w(0).gap(4).children(|ui| {
                                ui.text(lang.pick("登录密码", "Password")).text_sm().muted();
                                ui.text_input(&mut state.password_input)
                                    .placeholder("••••••")
                                    .password()
                                    .revealable()
                                    .w_fill();
                            });
                        });
                        ui.row().w_fill().gap(12).items_center().flex_wrap().children(|ui| {
                            ui.row().w(240).gap(6).items_center().children(|ui| {
                                ui.text(lang.pick("昵称:", "Name:")).text_sm().muted();
                                ui.text_input(&mut state.display_name_input)
                                    .placeholder(lang.pick("注册时可选", "Optional on sign up"))
                                    .w_fill();
                            });
                            if login_otp_enabled && can_direct_email_otp {
                                ui.switch(
                                    &mut state.login_with_email_code,
                                    lang.pick("邮箱验证码登录", "Email code login"),
                                );
                            }
                            ui.switch(
                                &mut state.temporary_trust_toggle,
                                lang.pick("临时借用设备(退出不落盘)", "Temporary session"),
                            );
                        });
                        if can_direct_email_otp
                            && (reg_needs_otp || (login_otp_enabled && state.login_with_email_code))
                        {
                            ui.row().w_fill().gap(8).items_center().flex_wrap().children(|ui| {
                                ui.text(lang.pick("邮箱验证码:", "Email Code:"))
                                    .text_sm()
                                    .muted();
                                ui.text_input(&mut state.email_code_input)
                                    .placeholder("000000")
                                    .w(140);
                                let send_lbl = if cooldown_left_s > 0 {
                                    format!(
                                        "{}s",
                                        cooldown_left_s
                                    )
                                } else {
                                    lang.pick("获取验证码", "Send Code").to_owned()
                                };
                                if reg_needs_otp
                                    && ui
                                        .button(lang.pick(
                                            "发送注册码",
                                            "Send Register Code",
                                        ))
                                        .outline()
                                        .small()
                                        .disabled(cooldown_left_s > 0)
                                        .clicked()
                                {
                                    let email = state.email_input.clone();
                                    let loc = match lang {
                                        crate::state::Lang::Zh => "zh-CN",
                                        crate::state::Lang::En => "en-US",
                                    }
                                    .to_owned();
                                    let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                                    let b = Arc::clone(&backend);
                                    state.spawn_backend(async move {
                                        LiteMsg::EmailCodeSent(
                                            ops::send_cloud_auth_email_code(
                                                "register".to_owned(),
                                                email,
                                                None,
                                                None,
                                                None,
                                                Some(loc),
                                                Some(cloud),
                                                &b,
                                            )
                                            .await,
                                        )
                                    });
                                }
                                if login_otp_enabled
                                    && ui
                                        .button(&send_lbl)
                                        .outline()
                                        .small()
                                        .disabled(cooldown_left_s > 0)
                                        .clicked()
                                {
                                    let email = state.email_input.clone();
                                    let loc = match lang {
                                        crate::state::Lang::Zh => "zh-CN",
                                        crate::state::Lang::En => "en-US",
                                    }
                                    .to_owned();
                                    let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                                    let b = Arc::clone(&backend);
                                    state.spawn_backend(async move {
                                        LiteMsg::EmailCodeSent(
                                            ops::send_cloud_auth_email_code(
                                                "login".to_owned(),
                                                email,
                                                None,
                                                None,
                                                None,
                                                Some(loc),
                                                Some(cloud),
                                                &b,
                                            )
                                            .await,
                                        )
                                    });
                                }
                            });
                        }
                    });

                    if let Some(mfa_token) = state.mfa_challenge_token.clone() {
                        ui.card().w_fill().children(|ui| {
                            ui.column().w_fill().gap(8).children(|ui| {
                                ui.text(lang.pick("两步验证（TOTP 2FA）", "Two-Factor Verification (TOTP)"))
                                    .text_sm()
                                    .text_color(theme.accent);
                                ui.text(format!(
                                    "{}: {}",
                                    lang.pick("账号", "Account"),
                                    state.mfa_email_hint
                                ))
                                .text_sm()
                                .muted();
                                let placeholder = if state.mfa_use_recovery {
                                    "XXXX-XXXX"
                                } else {
                                    "000000"
                                };
                                ui.row().w_fill().gap(8).items_center().flex_wrap().children(|ui| {
                                    ui.text_input(&mut state.mfa_code_input)
                                        .placeholder(placeholder)
                                        .w(180);
                                    if ui
                                        .button(lang.pick("验证并登录", "Verify & Sign In"))
                                        .primary()
                                        .small()
                                        .clicked()
                                    {
                                        let raw_code = state.mfa_code_input.trim().to_owned();
                                        let use_rec = state.mfa_use_recovery;
                                        let cloud = if state.mfa_cloud_url.trim().is_empty() {
                                            kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned()
                                        } else {
                                            state.mfa_cloud_url.clone()
                                        };
                                        let b = Arc::clone(&backend);
                                        state.spawn_backend(async move {
                                            let res = kuku_remote_backend::totp_ops::totp_verify_login(
                                                &cloud,
                                                mfa_token,
                                                if use_rec { None } else { Some(raw_code.clone()) },
                                                if use_rec { Some(raw_code) } else { None },
                                            )
                                            .await
                                            .map(|login| {
                                                let tm = if login.access_token.starts_with("ku_piv_") {
                                                    kuku_proto::DeviceTrustMode::PivPortable
                                                } else {
                                                    kuku_proto::DeviceTrustMode::Trusted
                                                };
                                                ops::activate_logged_in_session(&b, login, Some(cloud), tm, 30)
                                            });
                                            LiteMsg::AccountUpdated(res)
                                        });
                                    }
                                    let toggle_label = if state.mfa_use_recovery {
                                        lang.pick("改用动态码", "Use 6-digit code")
                                    } else {
                                        lang.pick("使用恢复码", "Use recovery code")
                                    };
                                    if ui.button(toggle_label).outline().small().clicked() {
                                        state.mfa_use_recovery = !state.mfa_use_recovery;
                                        state.mfa_code_input.clear();
                                    }
                                    if ui.button(lang.pick("取消", "Cancel")).outline().small().clicked() {
                                        state.mfa_challenge_token = None;
                                        state.mfa_code_input.clear();
                                        state.mfa_use_recovery = false;
                                    }
                                });
                            });
                        });
                    }

                    ui.row().w_fill().gap(8).flex_wrap().children(|ui| {
                        let use_code_login =
                            can_direct_email_otp && login_otp_enabled && state.login_with_email_code;
                        let sign_in_label = if use_code_login {
                            lang.pick("验证码登录", "Sign In with Code")
                        } else {
                            lang.pick("密码登录", "Sign In")
                        };
                        if ui
                            .button(sign_in_label)
                            .icon(IconName::LogIn)
                            .primary()
                            .clicked()
                        {
                            let email = state.email_input.clone();
                            let pwd = state.password_input.clone();
                            let name = state.display_name_input.clone();
                            let code = state.email_code_input.clone();
                            let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                            let b = Arc::clone(&backend);
                            state.spawn_backend(async move {
                                LiteMsg::AccountUpdated(
                                    ops::sign_in_pioneer_account_with_verification(
                                        email,
                                        if use_code_login { None } else { Some(pwd) },
                                        Some(name),
                                        Some("login".to_owned()),
                                        Some(cloud),
                                        if use_code_login { Some(code) } else { None },
                                        None,
                                        Some(
                                            if use_code_login {
                                                "email_code"
                                            } else {
                                                "password"
                                            }
                                            .to_owned(),
                                        ),
                                        &b,
                                    )
                                    .await,
                                )
                            });
                        }
                        if ui
                            .button(lang.pick("注册新账号", "Register"))
                            .outline()
                            .clicked()
                        {
                            let email = state.email_input.clone();
                            let pwd = state.password_input.clone();
                            let name = state.display_name_input.clone();
                            let code = state.email_code_input.clone();
                            let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                            let b = Arc::clone(&backend);
                            state.spawn_backend(async move {
                                LiteMsg::AccountUpdated(
                                    ops::sign_in_pioneer_account_with_verification(
                                        email,
                                        Some(pwd),
                                        Some(name),
                                        Some("register".to_owned()),
                                        Some(cloud),
                                        if reg_needs_otp { Some(code) } else { None },
                                        None,
                                        None,
                                        &b,
                                    )
                                    .await,
                                )
                            });
                        }
                        if ui
                            .button(lang.pick("扫码登录", "QR Login"))
                            .outline()
                            .clicked()
                        {
                            let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                            let b = Arc::clone(&backend);
                            state.stop_qr_poller();
                            state.spawn_backend(async move {
                                LiteMsg::QrChallenge(
                                    ops::start_desktop_qr_login(Some(cloud), &b).await,
                                )
                            });
                        }
                        if ui
                            .button(lang.pick("浏览器 SSO 登录", "App SSO"))
                            .outline()
                            .clicked()
                        {
                            let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                            let b = Arc::clone(&backend);
                            state.spawn_backend(async move {
                                LiteMsg::AppSsoChallenge(
                                    ops::start_control_app_sso_login(
                                        None,
                                        Some(cloud),
                                        None,
                                        &b,
                                    )
                                    .await,
                                )
                            });
                        }
                        if ui
                            .button(lang.pick("免登录？前往配置自建中继", "No Account? Self-Hosted Relay"))
                            .outline()
                            .clicked()
                        {
                            state.tab = crate::state::Tab::Relay;
                        }
                    });

                    // Live QR code matrix canvas
                    if let Some(qr) = state.qr_challenge.clone() {
                        ui.separator();
                        ui.row().gap(16).items_center().children(|ui| {
                            if let Ok(code) = QrCode::new(qr.qr_uri.as_bytes()) {
                                let width = code.width();
                                let modules = code.to_colors();
                                ui.canvas(148, 148).paint(|p| {
                                    let (cw, ch) = p.size();
                                    p.rect(Rect::new(0.0, 0.0, cw, ch), Color::hex(0xffffff));
                                    let margin = 8.0_f32;
                                    let cell = ((cw.min(ch) - margin * 2.0) / width as f32).max(1.0);
                                    for (idx, color) in modules.iter().enumerate() {
                                        if matches!(color, qrcode::Color::Dark) {
                                            let r = idx / width;
                                            let c = idx % width;
                                            p.rect(
                                                Rect::new(
                                                    margin + c as f32 * cell,
                                                    margin + r as f32 * cell,
                                                    cell,
                                                    cell,
                                                ),
                                                Color::hex(0x000000),
                                            );
                                        }
                                    }
                                });
                            }
                            ui.column().gap(6).children(|ui| {
                                ui.row().gap(8).items_center().flex_wrap().children(|ui| {
                                    ui.text(format!(
                                        "{}: {}",
                                        lang.pick("二维码状态", "QR Status"),
                                        qr_status_label(lang, &qr.status)
                                    ))
                                    .font_semibold();
                                    if qr.lan_only {
                                        ui.badge(lang.pick("仅局域网模式", "LAN-Only Mode"))
                                            .warning();
                                    }
                                });
                                if qr.lan_only {
                                    ui.text(lang.pick(
                                        "当前无法连接云端，已降级为仅局域网二维码（手机与本机需在同一 Wi-Fi / 局域网）。",
                                        "Cloud unreachable; phone and PC must be on the same LAN to scan.",
                                    ))
                                    .text_sm()
                                    .muted();
                                } else {
                                    ui.text(lang.pick(
                                        "请使用已登录的 KuKu 远控手机端扫描此二维码。",
                                        "Scan with an authenticated KuKu Remote mobile client.",
                                    ))
                                    .text_sm()
                                    .muted();
                                }
                                ui.row().gap(8).items_center().children(|ui| {
                                    if qr.lan_only
                                        && ui
                                            .button(lang.pick("重试云端二维码", "Retry Cloud QR"))
                                            .outline()
                                            .small()
                                            .clicked()
                                    {
                                        let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                                        let b = Arc::clone(&backend);
                                        state.stop_qr_poller();
                                        state.spawn_backend(async move {
                                            LiteMsg::QrChallenge(
                                                ops::start_desktop_qr_login(Some(cloud), &b).await,
                                            )
                                        });
                                    }
                                    if ui
                                        .button(lang.pick("关闭二维码", "Dismiss QR"))
                                        .outline()
                                        .small()
                                        .clicked()
                                    {
                                        state.stop_qr_poller();
                                        state.qr_challenge = None;
                                    }
                                });
                            });
                        });
                    }

                    // Active App SSO status
                    if let Some(sso) = state.app_sso_challenge.clone() {
                        ui.separator();
                        ui.row().gap(10).items_center().flex_wrap().children(|ui| {
                            ui.badge(format!("SSO: {}", sso.status)).primary();
                            ui.text(format!(
                                "{}: {}",
                                lang.pick("确认码", "Verification code"),
                                sso.verification_code
                            ));
                            if ui
                                .button(lang.pick("复制授权链接", "Copy URL"))
                                .outline()
                                .small()
                                .clicked()
                            {
                                ui.copy_text(&sso.authorize_url);
                                state.toast(lang.pick("已复制 SSO 链接", "SSO URL copied"), false);
                            }
                            if ui
                                .button(lang.pick("取消", "Cancel"))
                                .outline()
                                .small()
                                .clicked()
                            {
                                ops::cancel_control_app_sso_login();
                                state.app_sso_challenge = None;
                            }
                        });
                    }
                });
            });
        }

        // Mesh Devices List Card (every device includes a Connect button!)
        ui.card().w_fill().children(|ui| {
            ui.column().w_fill().gap(10).children(|ui| {
                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.icon(IconName::Monitor)
                        .size(18)
                        .text_color(theme.accent);
                    ui.heading(format!(
                        "{} ({})",
                        lang.pick("账号下设备清单", "Account Mesh Devices"),
                        state.mesh_nodes.len()
                    ));
                    ui.spacer();
                    if ui
                        .button(lang.pick("设备工作台", "Open Devices"))
                        .icon(IconName::ArrowRight)
                        .outline()
                        .small()
                        .clicked()
                    {
                        state.tab = Tab::Remote;
                    }
                    if ui
                        .button(lang.pick("刷新设备", "Refresh Devices"))
                        .icon(IconName::Refresh)
                        .outline()
                        .small()
                        .clicked()
                    {
                        state.refresh_devices();
                    }
                });

                if state.mesh_nodes.is_empty() {
                    ui.text(lang.pick(
                        "暂无已同步设备（登录后自动同步并可在此直接点击「连接控制」）。",
                        "No mesh devices yet. Sign in to view and connect to your devices.",
                    ))
                    .text_sm()
                    .muted();
                } else {
                    let mut nodes = state.mesh_nodes.clone();
                    nodes.sort_by(|a, b| {
                        let a_self = a.device_id == backend.device_id;
                        let b_self = b.device_id == backend.device_id;
                        let (a_st, _) = classify_mesh_device(a, a_self, &state.lan_peers);
                        let (b_st, _) = classify_mesh_device(b, b_self, &state.lan_peers);
                        let tier = |s: DeviceStatus| match s {
                            DeviceStatus::OnlineReady => 0u8,
                            DeviceStatus::LocalSelf => 1u8,
                            DeviceStatus::OnlineHostPaused => 2u8,
                            DeviceStatus::Offline => 3u8,
                        };
                        tier(a_st)
                            .cmp(&tier(b_st))
                            .then_with(|| b.last_seen_ms.cmp(&a.last_seen_ms))
                            .then_with(|| a.display_name.cmp(&b.display_name))
                    });
                    render_grouped_mesh_devices(state, ui, nodes, connecting);
                }
            });
        });

        crate::ui_piv::render_piv_portable_panel(state, ui);
    });
}

#[cfg(feature = "cloud")]
fn render_session_prefs_cloud_sync_card(state: &mut LiteAppState, ui: &mut Ui<'_>) {
    let lang = state.lang;
    let backend = Arc::clone(&state.backend);
    let theme = ui.theme();
    let existing_json = state.account.client_prefs_json.clone();
    let env = crate::host_display_prefs::inspect_cloud_session_prefs_envelope(
        existing_json.as_deref(),
    );
    let env_enabled = env.as_ref().is_some_and(|e| e.enabled);
    let env_auth_mode = env
        .as_ref()
        .map(|e| e.auth_mode.as_str())
        .unwrap_or("passphrase");
    let totp_enabled = state.account_totp_enabled == Some(true);
    let local_paused = crate::host_display_prefs::load_lite_cloud_sync_opt_out(&backend.data_dir);

    ui.card().w_fill().children(|ui| {
        ui.column().w_fill().gap(10).children(|ui| {
            ui.row().w_fill().gap(8).items_center().flex_wrap().children(|ui| {
                ui.icon(IconName::Shield).size(18).text_color(theme.accent);
                ui.heading(lang.pick(
                    "远控显示与画质偏好云同步",
                    "Remote Display & Quality Cloud Sync",
                ));
                ui.spacer();
                if totp_enabled {
                    ui.badge(lang.pick("TOTP 免密保护", "TOTP Protected")).success();
                } else {
                    ui.badge(lang.pick("同步密码加密", "Sync Password E2EE")).primary();
                }
                if local_paused && env_enabled {
                    ui.badge(lang.pick("本机已暂停", "Paused")).warning();
                } else if env_enabled && !state.session_prefs_sync_needs_unlock {
                    ui.badge(lang.pick("已开启", "Enabled")).success();
                } else if state.session_prefs_sync_needs_unlock {
                    ui.badge(lang.pick("待解锁", "Locked")).warning();
                } else {
                    ui.badge(lang.pick("默认关闭", "Off"));
                }
            });

            ui.text(lang.pick(
                "在您的不同设备间同步每台被控端的清晰度、帧率上限、编码偏好、4:4:4、省流模式、画面缩放、上次所选显示器与每次连接分辨率（默认关闭，仅账号所有者可开启）。",
                "Sync per-host quality, FPS cap, codec, 4:4:4, data saver, scaling, last selected monitor, and on-connect resolution across devices (off by default, opt-in by owner).",
            ))
            .text_sm()
            .muted();

            if totp_enabled {
                ui.text(lang.pick(
                    "当前账号已启用 TOTP 双因素认证：验证一次动态码即可开启，无需设置额外同步密码；其他已登录受信任设备自动同步。",
                    "TOTP 2FA is enabled: verify a one-time code to enable sync with no separate sync password required.",
                ))
                .text_sm()
                .muted();

                if !env_enabled || env_auth_mode != "totp" {
                    let placeholder = if state.session_prefs_sync_totp_use_recovery {
                        "XXXX-XXXX"
                    } else {
                        "000000"
                    };
                    ui.row().w_fill().gap(8).items_center().flex_wrap().children(|ui| {
                        ui.text_input(&mut state.session_prefs_sync_totp_code_input)
                            .placeholder(placeholder)
                            .w(180);
                        if ui
                            .button(lang.pick("验证 TOTP 并开启云同步", "Verify TOTP & Enable"))
                            .primary()
                            .small()
                            .clicked()
                        {
                            let raw_code = state.session_prefs_sync_totp_code_input.trim().to_owned();
                            let use_rec = state.session_prefs_sync_totp_use_recovery;
                            if raw_code.is_empty() {
                                state.toast(
                                    lang.pick("请输入 6 位验证码或恢复码", "Enter a 6-digit or recovery code"),
                                    true,
                                );
                            } else {
                                let b = Arc::clone(&backend);
                                let prev_json = existing_json.clone();
                                let existing_totp_bundle = env
                                    .as_ref()
                                    .filter(|e| e.enabled && e.auth_mode == "totp")
                                    .and_then(|e| e.bundle.clone());
                                let existing_enc_bundle = env
                                    .as_ref()
                                    .filter(|e| e.enabled && e.auth_mode == "passphrase")
                                    .and_then(|e| e.encrypted_bundle.clone());
                                let ok_msg = lang
                                    .pick("已开启远控偏好云同步（TOTP 免密模式）", "Remote preference sync enabled (TOTP)")
                                    .to_owned();
                                state.spawn_backend(async move {
                                    let step = ops::verify_account_totp_2fa_step_up(
                                        if use_rec { None } else { Some(raw_code.clone()) },
                                        if use_rec { Some(raw_code) } else { None },
                                        &b,
                                    )
                                    .await;
                                    if let Err(err) = step {
                                        return LiteMsg::SessionPrefsCloudSynced(Err(err));
                                    }
                                    let b_work = Arc::clone(&b);
                                    let built = tokio::task::spawn_blocking(move || {
                                        if let Some(ref enc_str) = existing_enc_bundle
                                            && let Some(old_pass) =
                                                ops::get_session_prefs_sync_passphrase(&b_work)
                                            && let Ok(plain) =
                                                kuku_remote::decrypt_session_prefs_bundle(
                                                    enc_str, &old_pass,
                                                )
                                            && let Ok(bundle) = serde_json::from_str::<
                                                crate::host_display_prefs::SyncedSessionPrefsBundleV1,
                                            >(
                                                &plain
                                            )
                                        {
                                            let _ = crate::host_display_prefs::merge_cloud_session_prefs_into_lite(
                                                &b_work.data_dir,
                                                &bundle,
                                            );
                                        }
                                        let _ = ops::set_session_prefs_sync_passphrase(None, &b_work);
                                        crate::host_display_prefs::set_lite_cloud_sync_opt_out(
                                            &b_work.data_dir,
                                            false,
                                        );
                                        if let Some(bundle) = existing_totp_bundle {
                                            let _ = crate::host_display_prefs::merge_cloud_session_prefs_into_lite(
                                                &b_work.data_dir,
                                                &bundle,
                                            );
                                        }
                                        crate::host_display_prefs::build_updated_client_prefs_json_with_session_sync(
                                            prev_json.as_deref(),
                                            &b_work.data_dir,
                                            true,
                                            "totp",
                                            None,
                                            false,
                                        )
                                    })
                                    .await;
                                    let next_json = match built {
                                        Ok(Ok(j)) => j,
                                        Ok(Err(e)) => return LiteMsg::SessionPrefsCloudSynced(Err(e)),
                                        Err(_) => {
                                            return LiteMsg::SessionPrefsCloudSynced(Err(
                                                "偏好打包任务失败".to_owned(),
                                            ));
                                        }
                                    };
                                    LiteMsg::SessionPrefsCloudSynced(
                                        ops::update_account_client_prefs_json(next_json, &b)
                                            .await
                                            .map(|acc| (acc, ok_msg)),
                                    )
                                });
                            }
                        }
                        let toggle_lbl = if state.session_prefs_sync_totp_use_recovery {
                            lang.pick("改用动态码", "Use TOTP code")
                        } else {
                            lang.pick("改用恢复码", "Use recovery code")
                        };
                        if ui.button(toggle_lbl).outline().small().clicked() {
                            state.session_prefs_sync_totp_use_recovery =
                                !state.session_prefs_sync_totp_use_recovery;
                            state.session_prefs_sync_totp_code_input.clear();
                        }
                    });
                } else {
                    ui.row().w_fill().gap(8).items_center().flex_wrap().children(|ui| {
                        if local_paused {
                            if ui
                                .button(lang.pick("恢复本设备同步", "Resume Sync"))
                                .primary()
                                .small()
                                .clicked()
                            {
                                crate::host_display_prefs::set_lite_cloud_sync_opt_out(
                                    &backend.data_dir,
                                    false,
                                );
                                state.handle_account_session_prefs_sync_updated();
                                state.toast(
                                    lang.pick("已恢复本设备偏好同步", "Preference sync resumed"),
                                    false,
                                );
                            }
                        } else {
                            if ui
                                .button(lang.pick("立即同步", "Sync Now"))
                                .icon(IconName::Refresh)
                                .outline()
                                .small()
                                .clicked()
                            {
                                state.schedule_lite_session_prefs_cloud_push();
                                state.toast(lang.pick("已触发偏好同步", "Preference sync triggered"), false);
                            }
                            if ui
                                .button(lang.pick("暂停本设备同步", "Pause on Device"))
                                .outline()
                                .small()
                                .clicked()
                            {
                                crate::host_display_prefs::set_lite_cloud_sync_opt_out(
                                    &backend.data_dir,
                                    true,
                                );
                                state.toast(
                                    lang.pick(
                                        "已暂停本设备同步（云端副本保留供其他设备使用）",
                                        "Paused on this device (cloud copy kept for other devices)",
                                    ),
                                    false,
                                );
                            }
                        }
                        if ui
                            .button(lang.pick("停用并清除云端副本", "Disable & Wipe Cloud"))
                            .danger()
                            .small()
                            .clicked()
                        {
                            let b = Arc::clone(&backend);
                            let prev_json = existing_json.clone();
                            let ok_msg = lang.pick("已停用并清除云端偏好副本", "Cloud preferences copy wiped").to_owned();
                            state.spawn_backend(async move {
                                let next_json = match crate::host_display_prefs::build_updated_client_prefs_json_with_session_sync(
                                    prev_json.as_deref(),
                                    &b.data_dir,
                                    false,
                                    "totp",
                                    None,
                                    true,
                                ) {
                                    Ok(j) => j,
                                    Err(e) => return LiteMsg::SessionPrefsCloudSynced(Err(e)),
                                };
                                LiteMsg::SessionPrefsCloudSynced(
                                    ops::update_account_client_prefs_json(next_json, &b)
                                        .await
                                        .map(|acc| (acc, ok_msg)),
                                )
                            });
                        }
                    });
                }
            } else {
                ui.text(lang.pick(
                    "未启用 TOTP 双因素认证时，需设置并验证独立同步密码（PBKDF2 + AES-256-GCM 端到端加密）；启用 TOTP 后可免设同步密码。",
                    "Without TOTP 2FA, set and verify a dedicated Sync Password (PBKDF2 + AES-256-GCM E2EE). Enable TOTP 2FA for passwordless sync.",
                ))
                .text_sm()
                .muted();

                ui.row().w_fill().gap(8).items_center().flex_wrap().children(|ui| {
                    ui.text_input(&mut state.session_prefs_sync_passphrase_input)
                        .placeholder(lang.pick("同步密码（至少 6 位）", "Sync password (min 6 chars)"))
                        .password()
                        .revealable()
                        .w(220);
                    let is_rekey = env_enabled && !state.session_prefs_sync_needs_unlock;
                    let action_lbl = if state.session_prefs_sync_needs_unlock {
                        lang.pick("验证并合并", "Verify & Merge")
                    } else if env_enabled {
                        lang.pick("更新同步密码并同步", "Update & Sync")
                    } else {
                        lang.pick("验证同步密码并开启", "Verify & Enable")
                    };
                    if ui.button(action_lbl).primary().small().clicked() {
                        let pass = state.session_prefs_sync_passphrase_input.trim().to_owned();
                        if pass.chars().count() < 6 {
                            state.toast(
                                lang.pick("同步密码至少需要 6 个字符", "Sync password must be at least 6 characters"),
                                true,
                            );
                        } else {
                            let b = Arc::clone(&backend);
                            let prev_json = existing_json.clone();
                            let existing_enc = env
                                .as_ref()
                                .filter(|e| e.enabled && e.auth_mode == "passphrase")
                                .and_then(|e| e.encrypted_bundle.clone());
                            let ok_msg = lang
                                .pick("同步密码验证成功，已同步远控偏好", "Sync password verified and preferences synced")
                                .to_owned();
                            state.spawn_backend(async move {
                                let b_work = Arc::clone(&b);
                                let built = tokio::task::spawn_blocking(move || {
                                    if let Some(ref enc_str) = existing_enc {
                                        let old_pass = if is_rekey {
                                            ops::get_session_prefs_sync_passphrase(&b_work)
                                                .unwrap_or_else(|| pass.clone())
                                        } else {
                                            pass.clone()
                                        };
                                        let plain =
                                            kuku_remote::decrypt_session_prefs_bundle(
                                                enc_str, &old_pass,
                                            )?;
                                        if let Ok(bundle) = serde_json::from_str::<
                                            crate::host_display_prefs::SyncedSessionPrefsBundleV1,
                                        >(
                                            &plain
                                        ) {
                                            let _ = crate::host_display_prefs::merge_cloud_session_prefs_into_lite(
                                                &b_work.data_dir,
                                                &bundle,
                                            );
                                        }
                                    }
                                    ops::set_session_prefs_sync_passphrase(
                                        Some(pass.clone()),
                                        &b_work,
                                    )?;
                                    crate::host_display_prefs::set_lite_cloud_sync_opt_out(
                                        &b_work.data_dir,
                                        false,
                                    );
                                    crate::host_display_prefs::build_updated_client_prefs_json_with_session_sync(
                                        prev_json.as_deref(),
                                        &b_work.data_dir,
                                        true,
                                        "passphrase",
                                        Some(&pass),
                                        false,
                                    )
                                })
                                .await;
                                let next_json = match built {
                                    Ok(Ok(j)) => j,
                                    Ok(Err(e)) => return LiteMsg::SessionPrefsCloudSynced(Err(e)),
                                    Err(_) => {
                                        return LiteMsg::SessionPrefsCloudSynced(Err(
                                            "偏好加密任务失败".to_owned(),
                                        ));
                                    }
                                };
                                LiteMsg::SessionPrefsCloudSynced(
                                    ops::update_account_client_prefs_json(next_json, &b)
                                        .await
                                        .map(|acc| (acc, ok_msg)),
                                )
                            });
                        }
                    }
                    if env_enabled {
                        if local_paused {
                            if ui
                                .button(lang.pick("恢复本设备同步", "Resume Sync"))
                                .outline()
                                .small()
                                .clicked()
                            {
                                crate::host_display_prefs::set_lite_cloud_sync_opt_out(
                                    &backend.data_dir,
                                    false,
                                );
                                state.handle_account_session_prefs_sync_updated();
                                state.toast(
                                    lang.pick("已恢复本设备偏好同步", "Preference sync resumed"),
                                    false,
                                );
                            }
                        } else if ui
                            .button(lang.pick("暂停本设备同步", "Pause on Device"))
                            .outline()
                            .small()
                            .clicked()
                        {
                            crate::host_display_prefs::set_lite_cloud_sync_opt_out(
                                &backend.data_dir,
                                true,
                            );
                            state.toast(
                                lang.pick(
                                    "已暂停本设备同步（云端副本保留供其他设备使用）",
                                    "Paused on this device (cloud copy kept for other devices)",
                                ),
                                false,
                            );
                        }
                        if ui
                            .button(lang.pick("停用并清除云端副本", "Disable & Wipe Cloud"))
                            .danger()
                            .small()
                            .clicked()
                        {
                            let b = Arc::clone(&backend);
                            let prev_json = existing_json.clone();
                            let ok_msg = lang.pick("已停用并清除云端偏好副本", "Cloud preferences copy wiped").to_owned();
                            state.spawn_backend(async move {
                                let _ = ops::set_session_prefs_sync_passphrase(None, &b);
                                let next_json = match crate::host_display_prefs::build_updated_client_prefs_json_with_session_sync(
                                    prev_json.as_deref(),
                                    &b.data_dir,
                                    false,
                                    "passphrase",
                                    None,
                                    true,
                                ) {
                                    Ok(j) => j,
                                    Err(e) => return LiteMsg::SessionPrefsCloudSynced(Err(e)),
                                };
                                LiteMsg::SessionPrefsCloudSynced(
                                    ops::update_account_client_prefs_json(next_json, &b)
                                        .await
                                        .map(|acc| (acc, ok_msg)),
                                )
                            });
                        }
                    }
                });
            }
        });
    });
}
