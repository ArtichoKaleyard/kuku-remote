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
        } else {
            // Login / Register / QR / App-SSO Card (clean stacked fields, zero overflow)
            ui.card().w_fill().children(|ui| {
                ui.column().w_fill().gap(10).children(|ui| {
                    ui.row().w_fill().gap(8).items_center().children(|ui| {
                        ui.icon(IconName::LogIn).size(18).text_color(theme.accent);
                        ui.heading(lang.pick("登录 KuKu 远控账号", "Sign In to KuKu Remote"));
                    });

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
                            ui.switch(
                                &mut state.temporary_trust_toggle,
                                lang.pick("临时借用设备(退出不落盘)", "Temporary session"),
                            );
                        });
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
                        if ui
                            .button(lang.pick("密码登录", "Sign In"))
                            .icon(IconName::LogIn)
                            .primary()
                            .clicked()
                        {
                            let email = state.email_input.clone();
                            let pwd = state.password_input.clone();
                            let name = state.display_name_input.clone();
                            let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                            let b = Arc::clone(&backend);
                            state.spawn_backend(async move {
                                LiteMsg::AccountUpdated(
                                    ops::sign_in_pioneer_account(
                                        email,
                                        Some(pwd),
                                        Some(name),
                                        Some("login".to_owned()),
                                        Some(cloud),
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
                            let cloud = kuku_proto::DEFAULT_OFFICIAL_CLOUD_URL.to_owned();
                            let b = Arc::clone(&backend);
                            state.spawn_backend(async move {
                                LiteMsg::AccountUpdated(
                                    ops::sign_in_pioneer_account(
                                        email,
                                        Some(pwd),
                                        Some(name),
                                        Some("register".to_owned()),
                                        Some(cloud),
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
