//! Official Relays, Self-Hosted Relays, Private Cloud & Network Proxy view for `kuku-remote-lite`.

use std::sync::Arc;

use cpui::{IconName, Ui};
use kuku_remote::system_proxy::NetworkProxyMode;
use kuku_remote_backend::ops;

use crate::state::{short_id, LiteAppState, LiteMsg};

pub fn render_relay_tab(state: &mut LiteAppState, ui: &mut Ui<'_>) {
    let lang = state.lang;
    let backend = Arc::clone(&state.backend);
    let theme = ui.theme();

    ui.column().w_fill().gap(14).children(|ui| {
        // Card 1: Self-Hosted Relay Nodes & Bundle Sync
        ui.card().w_fill().children(|ui| {
            ui.column().w_fill().gap(10).children(|ui| {
                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.icon(IconName::Server)
                        .size(18)
                        .text_color(theme.accent);
                    ui.heading(format!(
                        "{} ({})",
                        lang.pick("自建中继节点", "Self-Hosted Relays"),
                        state.self_hosted_relays.len()
                    ));
                    ui.spacer();
                    if ui
                        .button(lang.pick("刷新列表", "Refresh"))
                        .icon(IconName::Refresh)
                        .outline()
                        .small()
                        .clicked()
                    {
                        state.self_hosted_relays = ops::list_self_hosted_relays(&backend);
                    }
                });

                if state.self_hosted_relays.is_empty() {
                    ui.text(lang.pick(
                        "尚未配置自建中继节点。",
                        "No self-hosted relay nodes configured yet.",
                    ))
                    .text_sm()
                    .muted();
                } else {
                    let relays = state.self_hosted_relays.clone();
                    for node in relays {
                        ui.row()
                            .w_fill()
                            .px(12)
                            .py(10)
                            .gap(10)
                            .items_center()
                            .bg_muted()
                            .rounded_md()
                            .children(|ui| {
                                ui.column().w_fill().min_w(0).gap(3).children(|ui| {
                                    ui.row().w_fill().min_w(0).gap(6).items_center().children(
                                        |ui| {
                                            ui.text(&node.name).font_semibold().truncate();
                                            ui.badge(
                                                node.connection_mode.as_deref().unwrap_or("auto"),
                                            )
                                            .primary();
                                        },
                                    );
                                    ui.text(&node.ws_url)
                                        .text_sm()
                                        .muted()
                                        .mono()
                                        .truncate();
                                });
                                ui.row().gap(6).items_center().children(|ui| {
                                    let next_link = match node.link_mode.as_deref() {
                                        Some("https_stream") => "https_poll",
                                        Some("https_poll") => "auto",
                                        _ => "https_stream",
                                    };
                                    if ui
                                        .button(format!(
                                            "{}: {}",
                                            lang.pick("链路", "Link"),
                                            node.link_mode.as_deref().unwrap_or("auto")
                                        ))
                                        .outline()
                                        .small()
                                        .clicked()
                                    {
                                        match ops::update_self_hosted_relay_link_mode(
                                            node.id.clone(),
                                            next_link.to_owned(),
                                            &backend,
                                        ) {
                                            Ok(updated) => state.self_hosted_relays = updated,
                                            Err(err) => state.toast(err, true),
                                        }
                                    }
                                    if ui
                                        .button(lang.pick("删除", "Remove"))
                                        .icon(IconName::Trash)
                                        .icon_only()
                                        .tooltip(lang.pick("移除此节点", "Remove relay"))
                                        .danger()
                                        .small()
                                        .clicked()
                                    {
                                        match ops::remove_self_hosted_relay(
                                            node.id.clone(),
                                            &backend,
                                        ) {
                                            Ok(updated) => {
                                                state.self_hosted_relays = updated;
                                                state.toast(
                                                    lang.pick(
                                                        "已移除自建节点",
                                                        "Relay node removed",
                                                    ),
                                                    false,
                                                );
                                            }
                                            Err(err) => state.toast(err, true),
                                        }
                                    }
                                });
                            });
                    }
                }

                ui.separator();
                ui.text(lang.pick("添加自建中继节点", "Add Self-Hosted Relay Node"))
                    .text_sm()
                    .font_semibold();
                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.text_input(&mut state.new_relay_name)
                        .placeholder(lang.pick("节点名称", "Node name"))
                        .w(160);
                    ui.text_input(&mut state.new_relay_url)
                        .placeholder("wss://relay.example.com:8443")
                        .w_fill();
                    ui.text_input(&mut state.new_relay_token)
                        .placeholder(lang.pick("访问密钥 (可选)", "Access token (opt)"))
                        .password()
                        .revealable()
                        .w(170);
                });
                ui.row().w_fill().gap(8).items_center().flex_wrap().children(|ui| {
                    ui.text_input(&mut state.new_relay_pubkey)
                        .placeholder(lang.pick("公钥 Pin hex (可选)", "Server pubkey hex (opt)"))
                        .w_fill();
                    let conn_opts = [
                        ("auto".to_owned(), lang.pick("自动优先 P2P", "Auto (P2P first)")),
                        ("relay_only".to_owned(), lang.pick("强制走中继", "Relay Only")),
                    ];
                    ui.select(&mut state.new_relay_conn_mode, &conn_opts);
                    if ui
                        .button(lang.pick("添加节点", "Add Relay"))
                        .icon(IconName::Plus)
                        .primary()
                        .small()
                        .clicked()
                    {
                        let tok = (!state.new_relay_token.trim().is_empty())
                            .then(|| state.new_relay_token.trim().to_owned());
                        let pk = (!state.new_relay_pubkey.trim().is_empty())
                            .then(|| state.new_relay_pubkey.trim().to_owned());
                        match ops::add_self_hosted_relay(
                            state.new_relay_name.clone(),
                            state.new_relay_url.clone(),
                            tok,
                            pk,
                            Some(state.new_relay_conn_mode.clone()),
                            Some(state.new_relay_link_mode.clone()),
                            &backend,
                        ) {
                            Ok(updated) => {
                                state.self_hosted_relays = updated;
                                state.new_relay_name.clear();
                                state.new_relay_url.clear();
                                state.new_relay_token.clear();
                                state.new_relay_pubkey.clear();
                                state.toast(
                                    lang.pick("已添加自建中继", "Self-hosted relay added"),
                                    false,
                                );
                            }
                            Err(err) => state.toast(err, true),
                        }
                    }
                });

                // Bundle import / export + sync passphrase
                ui.separator();
                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.text_input(&mut state.relay_bundle_input)
                        .placeholder(lang.pick(
                            "粘贴中继分享口令 (kuku-relay://...)",
                            "Paste relay share code (kuku-relay://...)",
                        ))
                        .w_fill();
                    ui.text_input(&mut state.relay_passphrase_input)
                        .placeholder(lang.pick("同步口令密码 (可选)", "Passphrase (opt)"))
                        .password()
                        .revealable()
                        .w(180);
                });
                ui.row().gap(8).flex_wrap().children(|ui| {
                    if ui
                        .button(lang.pick("导入中继包", "Import Bundle"))
                        .outline()
                        .small()
                        .clicked()
                    {
                        let pass = (!state.relay_passphrase_input.trim().is_empty())
                            .then(|| state.relay_passphrase_input.trim().to_owned());
                        match ops::import_self_hosted_relay_code(
                            state.relay_bundle_input.clone(),
                            pass,
                            &backend,
                        ) {
                            Ok(updated) => {
                                state.self_hosted_relays = updated;
                                state.relay_bundle_input.clear();
                                state.toast(lang.pick("导入成功", "Bundle imported"), false);
                            }
                            Err(err) => state.toast(err, true),
                        }
                    }
                    if ui
                        .button(lang.pick("导出分享码", "Export Bundle"))
                        .outline()
                        .small()
                        .clicked()
                    {
                        let pass = (!state.relay_passphrase_input.trim().is_empty())
                            .then(|| state.relay_passphrase_input.trim().to_owned());
                        match ops::export_self_hosted_relay_code(None, pass, &backend) {
                            Ok(code) => {
                                ui.copy_text(&code);
                                state.relay_bundle_input = code;
                                state.toast(
                                    lang.pick("已生成并复制中继分享码", "Share code copied"),
                                    false,
                                );
                            }
                            Err(err) => state.toast(err, true),
                        }
                    }
                    if ui
                        .button(lang.pick("保存同步口令", "Save Passphrase"))
                        .outline()
                        .small()
                        .clicked()
                    {
                        let pass = (!state.relay_passphrase_input.trim().is_empty())
                            .then(|| state.relay_passphrase_input.trim().to_owned());
                        match ops::set_relay_sync_passphrase(pass, &backend) {
                            Ok(()) => state.toast(
                                lang.pick("同步口令已更新", "Passphrase saved"),
                                false,
                            ),
                            Err(err) => state.toast(err, true),
                        }
                    }
                });
            });
        });

        // Card 2: Private Cloud Node (无公网/全私有部署)
        ui.card().w_fill().children(|ui| {
            ui.column().w_fill().gap(10).children(|ui| {
                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.icon(IconName::Cloud).size(18).text_color(theme.accent);
                    ui.heading(lang.pick("私有云信令节点 (Private Cloud)", "Private Cloud Node"));
                    ui.spacer();
                    if state.private_cloud.enabled {
                        ui.badge(lang.pick("已启用", "Enabled")).success();
                    } else {
                        ui.badge(lang.pick("未启用", "Disabled"));
                    }
                });
                ui.text(format!(
                    "{}: {}  ·  {}: {}",
                    lang.pick("当前地址", "Endpoint"),
                    if state.private_cloud.ws_url.is_empty() {
                        "-"
                    } else {
                        &state.private_cloud.ws_url
                    },
                    lang.pick("Peer 码", "Peer Code"),
                    state.private_cloud.peer_code
                ))
                .text_sm()
                .muted()
                .mono()
                .truncate();

                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.text_input(&mut state.private_cloud_url_input)
                        .placeholder("wss://private-cloud.example.com")
                        .w_fill();
                    ui.text_input(&mut state.private_cloud_key_input)
                        .placeholder(lang.pick("接入密钥 (可选)", "Access key (opt)"))
                        .password()
                        .revealable()
                        .w(180);
                    if ui
                        .button(lang.pick("连接私有云", "Apply"))
                        .primary()
                        .small()
                        .clicked()
                    {
                        let url = state.private_cloud_url_input.clone();
                        let key = (!state.private_cloud_key_input.trim().is_empty())
                            .then(|| state.private_cloud_key_input.trim().to_owned());
                        let b = Arc::clone(&backend);
                        state.spawn_backend(async move {
                            LiteMsg::PrivateCloud(
                                ops::set_private_cloud_config(url, key, &b).await,
                            )
                        });
                    }
                    if state.private_cloud.enabled
                        && ui
                            .button(lang.pick("清除", "Clear"))
                            .danger()
                            .small()
                            .clicked()
                    {
                        let res = ops::clear_private_cloud_config(&backend);
                        state.private_cloud = res;
                        state.private_cloud_url_input.clear();
                        state.toast(
                            lang.pick("已清除私有云配置", "Private cloud cleared"),
                            false,
                        );
                    }
                });

                if state.private_cloud.enabled
                    && ui
                        .button(lang.pick("拉取私有云在线设备", "List Private Peers"))
                        .icon(IconName::Refresh)
                        .outline()
                        .small()
                        .clicked()
                {
                    let b = Arc::clone(&backend);
                    state.spawn_backend(async move {
                        LiteMsg::PrivateCloudPeers(ops::list_private_cloud_peers(&b).await)
                    });
                }
                for p in &state.private_cloud_peers {
                    ui.row()
                        .w_fill()
                        .px(10)
                        .py(6)
                        .gap(8)
                        .bg_muted()
                        .rounded_md()
                        .items_center()
                        .children(|ui| {
                            ui.text(format!(
                                "{} [{}] · {}",
                                p.display_name,
                                p.os_platform,
                                short_id(&p.device_id)
                            ))
                            .text_sm()
                            .truncate();
                        });
                }
            });
        });

        // Card 3: Official Relays Snapshot
        ui.card().w_fill().children(|ui| {
            ui.column().w_fill().gap(8).children(|ui| {
                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.icon(IconName::Globe).size(18).text_color(theme.accent);
                    ui.heading(format!(
                        "{} ({})",
                        lang.pick("官方签名中继节点", "Official Signed Relays"),
                        state.official_relays.len()
                    ));
                    ui.spacer();
                    if ui
                        .button(lang.pick("刷新官方节点", "Refresh Official"))
                        .icon(IconName::Refresh)
                        .outline()
                        .small()
                        .clicked()
                    {
                        let b = Arc::clone(&backend);
                        state.spawn_backend(async move {
                            LiteMsg::OfficialRelays(ops::list_official_relay_nodes(&b).await)
                        });
                    }
                });
                if state.official_relays.is_empty() {
                    ui.text(lang.pick(
                        "登录后自动下发官方加速中继节点证书。",
                        "Official relay certificates load after signing in.",
                    ))
                    .text_sm()
                    .muted();
                } else {
                    for node in &state.official_relays {
                        ui.row()
                            .w_fill()
                            .px(10)
                            .py(6)
                            .gap(8)
                            .bg_muted()
                            .rounded_md()
                            .items_center()
                            .children(|ui| {
                                ui.badge(&node.region);
                                ui.text(format!("{} — {}", node.display_name, node.ws_url))
                                    .text_sm()
                                    .truncate();
                            });
                    }
                }
            });
        });

        // Card 4: Network Proxy (System / Direct / Custom HTTP or SOCKS5)
        ui.card().w_fill().children(|ui| {
            ui.column().w_fill().gap(10).children(|ui| {
                ui.heading(lang.pick("网络代理与隧道穿透", "Network Proxy Settings"));
                if let Some(ref det) = state.proxy_settings.detected_system_proxy {
                    ui.text(format!(
                        "{}: {det}",
                        lang.pick("系统检测代理", "Detected System Proxy")
                    ))
                    .text_sm()
                    .muted()
                    .mono()
                    .truncate();
                }
                let mode_opts = [
                    (0usize, lang.pick("跟随系统代理", "System Proxy")),
                    (1usize, lang.pick("直连（不使用代理）", "Direct")),
                    (2usize, lang.pick("自定义代理", "Custom HTTP/SOCKS5")),
                ];
                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.select(&mut state.proxy_mode_choice, &mode_opts);
                    ui.text_input(&mut state.proxy_custom_url_input)
                        .placeholder("http://127.0.0.1:7890 or socks5://127.0.0.1:1080")
                        .w_fill();
                });
                ui.row().w_fill().gap(12).items_center().flex_wrap().children(|ui| {
                    ui.switch(
                        &mut state.proxy_control_only_toggle,
                        lang.pick("仅控制面/信令走代理", "Control-plane only"),
                    );
                    ui.text_input(&mut state.proxy_bypass_input)
                        .placeholder(lang.pick("绕过域名 (逗号分隔)", "Bypass hosts (csv)"))
                        .w(260);
                });
                ui.row().gap(8).children(|ui| {
                    let mode = match state.proxy_mode_choice {
                        1 => NetworkProxyMode::Direct,
                        2 => NetworkProxyMode::Custom,
                        _ => NetworkProxyMode::System,
                    };
                    if ui
                        .button(lang.pick("保存代理设置", "Save Proxy"))
                        .primary()
                        .small()
                        .clicked()
                    {
                        match ops::set_network_proxy_settings(
                            mode,
                            state.proxy_custom_url_input.clone(),
                            state.proxy_control_only_toggle,
                            state.proxy_bypass_input.clone(),
                            &backend,
                        ) {
                            Ok(saved) => {
                                state.proxy_settings = saved;
                                state.toast(lang.pick("代理设置已保存", "Proxy saved"), false);
                            }
                            Err(err) => state.toast(err, true),
                        }
                    }
                    if ui
                        .button(lang.pick("测试代理连通性", "Test Proxy"))
                        .outline()
                        .small()
                        .clicked()
                    {
                        let custom = state.proxy_custom_url_input.clone();
                        let ctrl_only = state.proxy_control_only_toggle;
                        let bypass = state.proxy_bypass_input.clone();
                        let b = Arc::clone(&backend);
                        state.spawn_backend(async move {
                            LiteMsg::ProxyTest(
                                ops::test_network_proxy(mode, custom, ctrl_only, bypass, &b).await,
                            )
                        });
                    }
                });
                if let Some(ref res) = state.proxy_test_result {
                    ui.text(format!(
                        "{}: {} ({} ms) {}",
                        lang.pick("测试结果", "Test result"),
                        if res.ok { "OK" } else { "FAILED" },
                        res.latency_ms,
                        res.error.as_deref().unwrap_or("")
                    ))
                    .text_sm()
                    .muted();
                }
            });
        });

        // Card 4: Direct LAN / P2P Encryption Tier (Relays always locked to Full E2EE)
        ui.card().w_fill().children(|ui| {
            ui.column().w_fill().gap(10).children(|ui| {
                ui.row().w_fill().gap(8).items_center().children(|ui| {
                    ui.icon(IconName::ShieldCheck)
                        .size(18)
                        .text_color(theme.accent);
                    ui.heading(lang.pick(
                        "局域网与 P2P 直连加密策略（中继强制完全加密）",
                        "LAN & P2P Direct Encryption (Relay Locked to Full E2EE)",
                    ));
                });
                ui.text(lang.pick(
                    "控制指令、键鼠、终端与端口映射始终保持完全加密；弱加密与不加密仅卸载音视频与大文件块以提升吞吐与帧率。所有中继连接无条件强制完全加密。",
                    "Control, input, PTY, and port mapping always use Full AEAD; Light/Unencrypted offload bulk media & file chunks on direct links only. Relays enforce Full E2EE.",
                ))
                .text_sm()
                .muted();

                let mut next_mode: Option<&'static str> = None;
                ui.row().gap(8).flex_wrap().children(|ui| {
                    for (code, zh, en) in [
                        ("weak", "弱加密（默认推荐）", "Light Enc (Default)"),
                        ("none", "不加密（默认仅局域网）", "Unencrypted (LAN Default)"),
                        ("full", "完全加密", "Full E2EE"),
                    ] {
                        let active = state.direct_encryption_mode == code;
                        let btn = if active {
                            ui.button(lang.pick(zh, en)).primary().small()
                        } else {
                            ui.button(lang.pick(zh, en)).outline().small()
                        };
                        if btn.clicked() && !active {
                            next_mode = Some(code);
                        }
                    }
                });
                if let Some(chosen) = next_mode {
                    state.direct_encryption_mode = chosen.to_owned();
                    ops::sync_ui_preferences_patch(
                        kuku_remote_backend::UiPreferencesPatch {
                            direct_encryption_mode: Some(chosen),
                            ..Default::default()
                        },
                        &backend,
                    );
                    state.toast(
                        lang.pick("直连加密档位已保存", "Direct encryption tier saved"),
                        false,
                    );
                }

                if state.direct_encryption_mode == "none"
                    && ui
                        .switch(
                            &mut state.allow_wan_p2p_unencrypted_toggle,
                            lang.pick(
                                "允许跨公网 P2P 直连也使用不加密（关闭时公网 P2P 自动保底弱加密）",
                                "Allow unencrypted on public WAN P2P (off = floor at Light Enc on WAN)",
                            ),
                        )
                        .changed()
                {
                    let allow_wan = state.allow_wan_p2p_unencrypted_toggle;
                    ops::sync_ui_preferences_patch(
                        kuku_remote_backend::UiPreferencesPatch {
                            allow_wan_p2p_unencrypted: Some(allow_wan),
                            ..Default::default()
                        },
                        &backend,
                    );
                }
            });
        });
    });
}
