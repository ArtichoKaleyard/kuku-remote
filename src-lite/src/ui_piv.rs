//! USB Portable Mode, Hardware PIV Lock Screen Gate, Two-Plane Sync & Provisioning UI
//! for `kuku-remote-lite` (`docs/22` §3–§6).

use std::sync::Arc;

use cpui::{IconName, Ui};
use kuku_proto::SyncPolicy;
use kuku_remote_backend::piv_auth::{
    self, PivProvisionRequest, PivUnlockRequest,
};

use crate::state::{LiteAppState, LiteMsg};

pub fn render_piv_lock_screen(state: &mut LiteAppState, ui: &mut Ui<'_>) {
    let lang = state.lang;
    let theme = ui.theme();
    let backend = Arc::clone(&state.backend);
    let piv_st = state.piv_status.clone();
    let card_opt = state.piv_card.clone();
    let busy = state.is_busy("piv_unlock") || state.is_busy("piv_detect");

    ui.column()
        .fill()
        .p(28)
        .items_center()
        .justify_center()
        .children(|ui| {
            ui.card().w(520).p(24).children(|ui| {
                ui.column().w_fill().gap(12).children(|ui| {
                    ui.row().w_fill().gap(10).items_center().children(|ui| {
                        ui.icon(IconName::ShieldCheck).size(24).text_color(theme.accent);
                        ui.heading(lang.pick(
                            "KuKu 远程绿色便携版 · 硬件安全密钥锁屏",
                            "KuKu Remote Portable · Hardware PIV Lock",
                        ));
                        ui.spacer();
                        if piv_st.read_only_ram {
                            ui.badge(lang.pick("只读内存态", "Read-Only RAM")).warning();
                        } else {
                            ui.badge(lang.pick("便携同目录", "USB Portable")).primary();
                        }
                    });

                    if let Some(ref reason) = piv_st.lock_reason {
                        ui.text(reason).text_sm().muted();
                    }

                    ui.row()
                        .w_fill()
                        .p(10)
                        .bg_muted()
                        .rounded_md()
                        .items_center()
                        .gap(10)
                        .children(|ui| {
                            if let Some(ref card) = card_opt {
                                if card.present {
                                    ui.column().w_fill().min_w(0).gap(2).children(|ui| {
                                        ui.text(format!(
                                            "{}: {}",
                                            lang.pick("已连接安全密钥", "Security Key"),
                                            card.reader_name.as_deref().unwrap_or("PC/SC")
                                        ))
                                        .font_semibold()
                                        .truncate();
                                        let slot_info = format!(
                                            "Key={} · Slot {}/{} · PIN 剩余={}",
                                            card.enrolled_key_id.as_deref().unwrap_or("-"),
                                            card.auth_slot,
                                            card.km_slot,
                                            card.pin_retries_remaining
                                                .map(|n| n.to_string())
                                                .unwrap_or_else(|| "?".into())
                                        );
                                        ui.text(slot_info).text_sm().muted().mono().truncate();
                                    });
                                } else {
                                    ui.text(
                                        card.error.as_deref().unwrap_or(lang.pick(
                                            "未检测到硬件安全密钥，请插入 YubiKey / CanoKey / Nitrokey",
                                            "No security key detected. Please insert your PIV key.",
                                        )),
                                    )
                                    .text_sm()
                                    .muted();
                                }
                            } else {
                                ui.text(lang.pick(
                                    "点击右侧按钮检测硬件安全密钥...",
                                    "Click Detect to scan PC/SC readers...",
                                ))
                                .text_sm()
                                .muted();
                            }
                            ui.spacer();
                            if ui
                                .button(lang.pick("检测读卡器", "Detect"))
                                .outline()
                                .small()
                                .disabled(busy)
                                .clicked()
                            {
                                state.set_busy("piv_detect", true);
                                state.spawn_backend(async move {
                                    LiteMsg::PivCard(piv_auth::detect_piv_card())
                                });
                            }
                        });

                    ui.text(lang.pick("PIV PIN 码（仅在安全芯片内验证，绝不落盘）", "PIV PIN (verified on hardware token only)"))
                        .text_sm()
                        .font_medium();
                    ui.text_input(&mut state.piv_pin_input)
                        .password()
                        .revealable()
                        .placeholder(lang.pick("输入 6–8 位安全密钥 PIN", "Enter 6–8 digit PIV PIN"))
                        .w_fill();

                    ui.switch(
                        &mut state.piv_force_retry,
                        lang.pick(
                            "强制重试（当剩余重试次数 <= 2 时由本人确认继续）",
                            "Force retry when remaining attempts <= 2",
                        ),
                    );

                    ui.row().w_fill().gap(8).items_center().children(|ui| {
                        if ui
                            .button(if busy {
                                lang.pick("正在鉴权与解封...", "Unlocking...")
                            } else {
                                lang.pick("安全密钥解锁并登录", "Unlock with PIV Key")
                            })
                            .primary()
                            .icon(IconName::ShieldCheck)
                            .disabled(busy || state.piv_pin_input.trim().is_empty())
                            .clicked()
                        {
                            let pin = state.piv_pin_input.clone();
                            state.piv_pin_input.clear();
                            let force_retry = state.piv_force_retry;
                            let pass = (!state.piv_sync_passphrase.trim().is_empty())
                                .then(|| state.piv_sync_passphrase.clone());
                            let b = Arc::clone(&backend);
                            state.set_busy("piv_unlock", true);
                            state.spawn_backend(async move {
                                let res = piv_auth::unlock_with_piv(
                                    &b,
                                    Arc::clone(&b) as Arc<dyn piv_auth::PivStateHost>,
                                    PivUnlockRequest {
                                        pin,
                                        force_retry,
                                        passphrase_opt: pass,
                                        cloud_url_override: None,
                                    },
                                )
                                .await;
                                LiteMsg::PivUnlocked(res)
                            });
                        }

                        if ui
                            .button(lang.pick("切换语言", "Language"))
                            .outline()
                            .clicked()
                        {
                            state.lang = if lang == crate::state::Lang::Zh {
                                crate::state::Lang::En
                            } else {
                                crate::state::Lang::Zh
                            };
                        }
                    });
                });
            });
        });
}

pub fn render_piv_portable_panel(state: &mut LiteAppState, ui: &mut Ui<'_>) {
    let lang = state.lang;
    let theme = ui.theme();
    let backend = Arc::clone(&state.backend);
    let piv_st = state.piv_status.clone();
    let busy_sync = state.is_busy("piv_sync");
    let busy_prov = state.is_busy("piv_provision");

    ui.card().w_fill().children(|ui| {
        ui.column().w_fill().gap(10).children(|ui| {
            ui.row().w_fill().gap(8).items_center().children(|ui| {
                ui.icon(IconName::ShieldCheck).size(18).text_color(theme.accent);
                ui.heading(lang.pick(
                    "便携模式 · 硬件安全密钥 (PIV) 与双平面 E2EE 同步",
                    "Portable Mode · Hardware PIV & Two-Plane E2EE Sync",
                ));
                ui.spacer();
                if piv_st.portable_mode {
                    if piv_st.read_only_ram {
                        ui.badge(lang.pick("只读内存态", "Read-Only RAM")).warning();
                    } else {
                        ui.badge(lang.pick("绿色便携版", "Portable")).success();
                    }
                } else {
                    ui.badge(lang.pick("标准安装版", "Standard")).primary();
                }
            });

            if let Some(ref kid) = piv_st.unlocked_key_id {
                ui.text(format!(
                    "{}: {} ({}/{}) · {}: {}",
                    lang.pick("当前硬件密钥", "Active PIV Key"),
                    kid,
                    piv_st.auth_slot.as_deref().unwrap_or("9A"),
                    piv_st.km_slot.as_deref().unwrap_or("9D"),
                    lang.pick("同步策略", "Sync Policy"),
                    match piv_st.sync_policy {
                        SyncPolicy::PivOrPassphrase => "piv_or_passphrase",
                        SyncPolicy::HardwareOnly => "hardware_only",
                    }
                ))
                .text_sm()
                .mono()
                .muted();
            }

            if let Some(ref err) = piv_st.last_sync_error {
                ui.text(format!("{}: {err}", lang.pick("同步提示", "Sync note")))
                    .text_sm()
                    .muted();
            }

            ui.row().w_fill().gap(8).items_center().children(|ui| {
                ui.text_input(&mut state.piv_sync_passphrase)
                    .password()
                    .revealable()
                    .placeholder(lang.pick(
                        "可选：云同步恢复口令（无安全密钥端互通 Plane B 用）",
                        "Optional sync passphrase (for non-PIV devices)",
                    ))
                    .w_fill();

                if ui
                    .button(if busy_sync {
                        lang.pick("同步中...", "Syncing...")
                    } else {
                        lang.pick("双向加密同步", "Sync Now")
                    })
                    .primary()
                    .small()
                    .disabled(busy_sync || !state.account.signed_in)
                    .clicked()
                {
                    let b = Arc::clone(&backend);
                    let pass = (!state.piv_sync_passphrase.trim().is_empty())
                        .then(|| state.piv_sync_passphrase.clone());
                    state.set_busy("piv_sync", true);
                    state.spawn_backend(async move {
                        LiteMsg::PivSyncDone(
                            piv_auth::trigger_two_plane_sync(&b, pass.as_deref()).await,
                        )
                    });
                }

                if piv_st.unlocked_key_id.is_some()
                    && ui
                        .button(lang.pick("立即锁屏", "Lock Now"))
                        .danger()
                        .small()
                        .clicked()
                {
                    piv_auth::lock_and_zeroize(
                        &backend,
                        lang.pick("用户手动锁定便携工作台", "Locked manually by user"),
                    );
                    state.piv_status = backend.piv.status();
                    state.account = kuku_remote_backend::ops::get_account_session(&backend);
                    state.bookmarks.clear();
                }
            });

            if state.account.signed_in {
                ui.separator();
                ui.text(lang.pick(
                    "制作安全便携 U 盘（检测企业卡冲突自动回退 82/83 槽位）",
                    "Provision USB Portable Edition (auto-fallback 82/83 on corporate cert conflict)",
                ))
                .text_sm()
                .font_semibold();

                ui.row().w_fill().gap(8).children(|ui| {
                    ui.text_input(&mut state.piv_provision_dir)
                        .placeholder(lang.pick("U 盘目标目录 (如 E:\\KuKu-Portable)", "USB target dir"))
                        .w_fill();
                    ui.text_input(&mut state.piv_provision_label)
                        .placeholder(lang.pick("钥匙别名 (如 办公YubiKey)", "Key label"))
                        .w(180);
                });
                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.text_input(&mut state.piv_pin_input)
                        .password()
                        .revealable()
                        .placeholder(lang.pick("硬件 PIV PIN（严禁 123456）", "PIV PIN (non-default)"))
                        .w_fill();
                    if ui
                        .button(if busy_prov {
                            lang.pick("写入芯片中...", "Provisioning...")
                        } else {
                            lang.pick("生成便携 U 盘并写卡", "Provision USB + PIV")
                        })
                        .outline()
                        .small()
                        .disabled(
                            busy_prov
                                || state.piv_provision_dir.trim().is_empty()
                                || state.piv_pin_input.trim().is_empty(),
                        )
                        .clicked()
                    {
                        let b = Arc::clone(&backend);
                        let req = PivProvisionRequest {
                            target_dir: state.piv_provision_dir.clone(),
                            label: state.piv_provision_label.clone(),
                            pin: state.piv_pin_input.clone(),
                            sync_passphrase: (!state.piv_sync_passphrase.trim().is_empty())
                                .then(|| state.piv_sync_passphrase.clone()),
                            recovery_passphrase: (!state.piv_sync_passphrase.trim().is_empty())
                                .then(|| state.piv_sync_passphrase.clone()),
                            require_piv_to_unlock: true,
                            touch_policy: "cached_15s".into(),
                            removal_policy: "lock_and_disconnect".into(),
                        };
                        state.piv_pin_input.clear();
                        state.set_busy("piv_provision", true);
                        state.spawn_backend(async move {
                            LiteMsg::PivProvisioned(piv_auth::provision_portable_usb(&b, req).await)
                        });
                    }
                });
            }
        });
    });
}
