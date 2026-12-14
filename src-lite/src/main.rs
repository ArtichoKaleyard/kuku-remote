//! Entry point and main shell for `kuku-remote-lite` (`cpui` CPU-rendered desktop host).
//!
//! Runs natively on Windows 7 SP1+, Linux (zero WebKitGTK), and macOS while sharing one compiled
//! `kuku-remote-backend` crate and disk configuration directory with the Full Tauri edition.

#![cfg_attr(all(target_os = "windows", not(debug_assertions)), windows_subsystem = "windows")]

mod remote_session;
mod state;
mod ui_account;
mod ui_host;
mod ui_relay;
mod ui_remote;
mod ui_service;
mod video_decoder;

use std::sync::Arc;

use cpui::{
    App, AppControl, Appearance, BaseColor, Bitmap, Color, Frame, IconName, Options, Rect, Theme,
    Ui, Window,
};
use cpui_desktop::{Acquired, SingleInstance, Tray, TrayEvent, TrayItem, TrayMenu};
use kuku_remote_backend::ops;
use kuku_remote_backend::ui_port::UiPort as _;
use kuku_remote_backend::RemoteAppState;
use tokio::runtime::Runtime;
use tokio::sync::mpsc::{self, UnboundedReceiver};

use remote_session::REMOTE_SCREEN_TAG;
use state::{short_id, Lang, LiteAppState, LiteMsg, LiteUiPort, Tab};

const DEFAULT_WIDTH: u32 = 1080;
const DEFAULT_HEIGHT: u32 = 720;
const MIN_WIDTH: u32 = 860;
const MIN_HEIGHT: u32 = 560;
const SIDEBAR_WIDTH: f32 = 224.0;

struct KuKuLiteApp {
    state: LiteAppState,
    rx: UnboundedReceiver<LiteMsg>,
    instance: SingleInstance,
    tray: Option<Tray>,
    tray_initialized: bool,
    last_tray_listening: Option<bool>,
    pending_hide_main: bool,
    allow_quit: bool,
    last_tick_refresh_ms: u64,
    pending_copy_text: Option<String>,
}

impl KuKuLiteApp {
    fn new(
        state: LiteAppState,
        rx: UnboundedReceiver<LiteMsg>,
        instance: SingleInstance,
    ) -> Self {
        Self {
            state,
            rx,
            instance,
            tray: None,
            tray_initialized: false,
            last_tray_listening: None,
            pending_hide_main: false,
            allow_quit: false,
            last_tick_refresh_ms: kuku_remote::now_epoch_ms(),
            pending_copy_text: None,
        }
    }

    fn process_messages(&mut self, app: &mut AppControl<'_>) {
        while let Ok(msg) = self.rx.try_recv() {
            match msg {
                LiteMsg::RefreshAll => {
                    let st = ops::get_agent_host_status_inner(&self.state.backend);
                    self.state.apply_host_status(st);
                    self.state.account = ops::get_account_session(&self.state.backend);
                }
                LiteMsg::HostStatus(Ok(st)) => self.state.apply_host_status(st),
                LiteMsg::HostStatus(Err(err)) => self.state.toast(err, true),
                LiteMsg::AccountUpdated(Ok(acc)) => {
                    self.state.account = acc;
                    self.state.qr_challenge = None;
                    self.state.app_sso_challenge = None;
                    self.state.password_input.clear();
                    self.state.refresh_all_async();
                }
                LiteMsg::AccountUpdated(Err(err)) => self.state.toast(err, true),
                LiteMsg::MeshNodes(Ok(nodes)) => self.state.mesh_nodes = nodes,
                LiteMsg::MeshNodes(Err(_)) => {}
                LiteMsg::QrChallenge(Ok(qr)) => {
                    if let Some(sess) = qr.session.clone() {
                        self.state.account = sess;
                        self.state.qr_challenge = None;
                        self.state.refresh_all_async();
                        self.state.toast(
                            self.state.lang.pick("扫码登录成功", "QR login succeeded"),
                            false,
                        );
                    } else {
                        self.state.qr_challenge = Some(qr);
                    }
                }
                LiteMsg::QrChallenge(Err(err)) => self.state.toast(err, true),
                LiteMsg::AppSsoChallenge(Ok(sso)) => {
                    if let Some(sess) = sso.session.clone() {
                        self.state.account = sess;
                        self.state.app_sso_challenge = None;
                        self.state.refresh_all_async();
                        self.state.toast(
                            self.state.lang.pick("SSO 登录成功", "SSO login succeeded"),
                            false,
                        );
                    } else {
                        self.state.app_sso_challenge = Some(sso);
                    }
                }
                LiteMsg::AppSsoChallenge(Err(err)) => self.state.toast(err, true),
                LiteMsg::OfficialRelays(Ok(list)) => self.state.official_relays = list,
                LiteMsg::OfficialRelays(Err(_)) => {}
                LiteMsg::PrivateCloud(Ok(cfg)) => {
                    self.state.private_cloud = cfg;
                    self.state.toast(
                        self.state.lang.pick("私有云配置已更新", "Private cloud updated"),
                        false,
                    );
                }
                LiteMsg::PrivateCloud(Err(err)) => self.state.toast(err, true),
                LiteMsg::PrivateCloudPeers(Ok(peers)) => self.state.private_cloud_peers = peers,
                LiteMsg::PrivateCloudPeers(Err(err)) => self.state.toast(err, true),
                LiteMsg::ProxyTest(Ok(res)) => self.state.proxy_test_result = Some(res),
                LiteMsg::ProxyTest(Err(err)) => self.state.toast(err, true),
                LiteMsg::DesktopPermissions(Ok(p)) => self.state.permissions = Some(p),
                LiteMsg::DesktopPermissions(Err(err)) => self.state.toast(err, true),
                LiteMsg::MacosPrelogin(Ok(m)) => self.state.macos_prelogin = Some(m),
                LiteMsg::MacosPrelogin(Err(err)) => self.state.toast(err, true),
                LiteMsg::WindowsPrelogin(Ok(w)) => self.state.windows_prelogin = Some(w),
                LiteMsg::WindowsPrelogin(Err(err)) => self.state.toast(err, true),
                LiteMsg::UpdateCheck(Ok(chk)) => self.state.update_check = Some(chk),
                LiteMsg::UpdateCheck(Err(err)) => self.state.toast(err, true),
                LiteMsg::UpdateProgress(ev) => self.state.update_progress = Some(ev),
                LiteMsg::UpdateInstallResult(Ok(msg)) => {
                    self.state.busy_flags.insert("ota_install", false);
                    self.state.toast(msg, false);
                }
                LiteMsg::UpdateInstallResult(Err(err)) => {
                    self.state.busy_flags.insert("ota_install", false);
                    self.state.toast(err, true);
                }
                LiteMsg::LanPeers(peers) => self.state.lan_peers = peers,
                LiteMsg::RemoteConnected(res) => {
                    self.state.busy_flags.insert("remote_connect", false);
                    match res {
                        Ok(session) => {
                            if let Some(prev) = self.state.active_remote.take() {
                                prev.shutdown();
                            }
                            self.state.active_remote = Some(session);
                            self.state.tab = Tab::Remote;
                            self.state.toast(
                                self.state.lang.pick("远程控制已连接", "Remote session connected"),
                                false,
                            );
                        }
                        Err(err) => self.state.toast(err, true),
                    }
                }
                LiteMsg::RemoteDisconnected { host_id, reason } => {
                    if self
                        .state
                        .active_remote
                        .as_ref()
                        .is_some_and(|s| s.host_id == host_id)
                        && let Some(prev) = self.state.active_remote.take()
                    {
                        prev.shutdown();
                    }
                    self.state.prev_mouse_buttons = 0;
                    self.state.prev_mouse_norm = None;
                    self.state.remote_fullscreen = false;
                    self.state.toast(reason, true);
                }
                LiteMsg::RemoteClipboardPulled(res) => {
                    if let Some(txt) = ui_remote::sync_clipboard_msg(&mut self.state, res) {
                        self.pending_copy_text = Some(txt);
                    }
                }
                LiteMsg::IncomingApproval(pending) => {
                    self.state.host_status.pending_approval = pending;
                    reveal_main_window(app, &self.state);
                }
                LiteMsg::ShowMainWindow => {
                    reveal_main_window(app, &self.state);
                }
                LiteMsg::RequestExit(_code) => {
                    self.shutdown_and_quit(app);
                }
            }
        }
    }

    fn shutdown_and_quit(&mut self, app: &mut AppControl<'_>) {
        if let Some(prev) = self.state.active_remote.take() {
            prev.shutdown();
        }
        self.allow_quit = true;
        self.state.ui_port.mark_quitting();
        app.quit();
    }

    fn sync_tray(&mut self, app: &mut AppControl<'_>) {
        if !self.tray_initialized {
            self.tray_initialized = true;
            if let Ok(tray) = Tray::new("com.kukuvm.remote.lite", &build_tray_icon()) {
                tray.wake_with(app.waker());
                self.tray = Some(tray);
            }
        }
        let listening = self.state.host_status.listening && !self.state.host_status.shield_paused;
        let Some(ref tray) = self.tray else {
            return;
        };
        if self.last_tray_listening != Some(listening) {
            self.last_tray_listening = Some(listening);
            let tooltip = if listening {
                "KuKu Remote Lite — Hosting Ready"
            } else {
                "KuKu Remote Lite — Paused"
            };
            tray.set_tooltip(tooltip);
            let toggle_label = if listening {
                self.state.lang.pick("暂停全部被控", "Pause Hosting")
            } else {
                self.state.lang.pick("开启本机被控", "Start Hosting")
            };
            let menu = TrayMenu::new()
                .item(TrayItem::new(
                    "show",
                    self.state.lang.pick("显示主界面", "Show KuKu Remote Lite"),
                ))
                .item(TrayItem::new("toggle_host", toggle_label))
                .item(TrayItem::new(
                    "disconnect_all",
                    self.state.lang.pick("断开当前控制会话", "Disconnect Sessions"),
                ))
                .separator()
                .item(TrayItem::new(
                    "quit",
                    self.state.lang.pick("退出 KuKu Lite", "Quit"),
                ));
            tray.set_menu(&menu);
        }

        let events: Vec<TrayEvent> = tray.events().collect();
        for ev in events {
            match ev {
                TrayEvent::Clicked => reveal_main_window(app, &self.state),
                TrayEvent::Menu(id) => match id.as_str() {
                    "show" => reveal_main_window(app, &self.state),
                    "toggle_host" => {
                        let b = Arc::clone(&self.state.backend);
                        if listening {
                            self.state.spawn_backend(async move {
                                LiteMsg::HostStatus(
                                    ops::stop_all_agent_sessions(
                                        Some("tray_pause".to_owned()),
                                        &b,
                                    )
                                    .await,
                                )
                            });
                        } else {
                            self.state.spawn_backend(async move {
                                LiteMsg::HostStatus(ops::resume_agent_hosting(&b).await)
                            });
                        }
                    }
                    "disconnect_all" => {
                        let b = Arc::clone(&self.state.backend);
                        self.state.spawn_backend(async move {
                            LiteMsg::HostStatus(
                                ops::disconnect_active_agent_sessions(
                                    Some("tray_disconnect".to_owned()),
                                    &b,
                                )
                                .await,
                            )
                        });
                    }
                    "quit" => {
                        self.shutdown_and_quit(app);
                    }
                    _ => {}
                },
                _ => {}
            }
        }
    }

    fn render_sidebar(&mut self, ui: &mut Ui<'_>) {
        let lang = self.state.lang;
        let t = ui.theme();
        let listening = self.state.host_status.listening && !self.state.host_status.shield_paused;
        let online_cloud_ids: Vec<&str> = self
            .state
            .mesh_nodes
            .iter()
            .filter(|n| {
                let is_self = n.device_id == self.state.backend.device_id;
                let (st, _) =
                    ui_remote::classify_mesh_device(n, is_self, &self.state.lan_peers);
                st == ui_remote::DeviceStatus::OnlineReady
            })
            .map(|n| n.device_id.as_str())
            .collect();
        let extra_lan = self
            .state
            .lan_peers
            .iter()
            .filter(|p| !online_cloud_ids.contains(&p.beacon.host_id.as_str()))
            .count();
        let connectable_count = online_cloud_ids.len() + extra_lan;
        let relay_count = self.state.self_hosted_relays.len() + self.state.official_relays.len();
        let host_badge = if !self.state.host_status.active_controllers.is_empty() {
            format!("{}", self.state.host_status.active_controllers.len())
        } else if listening {
            "ON".to_owned()
        } else {
            "OFF".to_owned()
        };

        ui.column()
            .w(SIDEBAR_WIDTH)
            .h_fill()
            .bg_surface()
            .p(12)
            .gap(8)
            .children(|ui| {
                // Brand header
                ui.row().w_fill().gap(10).items_center().px(4).py(4).children(|ui| {
                    ui.row()
                        .size(34, 34)
                        .rounded(8)
                        .bg(t.accent)
                        .center()
                        .children(|ui| {
                            ui.icon(IconName::Monitor)
                                .size(18)
                                .text_color(Color::hex(0xffffff));
                        });
                    ui.column().w_fill().min_w(0).gap(1).children(|ui| {
                        ui.text("KuKu Remote").font_bold().truncate();
                        ui.text(format!("Lite · v{}", kuku_proto::app_display_version()))
                            .text_sm()
                            .muted()
                            .truncate();
                    });
                });

                // Live local host pill card
                ui.column()
                    .w_fill()
                    .bg_muted()
                    .rounded_md()
                    .px(10)
                    .py(8)
                    .gap(4)
                    .children(|ui| {
                        ui.row().w_fill().gap(6).items_center().children(|ui| {
                            if listening {
                                ui.badge(lang.pick("被控在线", "Hosting On")).success();
                            } else {
                                ui.badge(lang.pick("被控暂停", "Host Paused")).warning();
                            }
                            ui.spacer();
                            if self.state.host_status.krp_port > 0 {
                                ui.text(format!(":{}", self.state.host_status.krp_port))
                                    .text_sm()
                                    .muted()
                                    .mono();
                            }
                        });
                        ui.text(format!(
                            "ID: {}",
                            short_id(&self.state.host_status.host_id)
                        ))
                        .text_sm()
                        .muted()
                        .mono()
                        .truncate();
                    });

                // Primary workspace navigation
                ui.sidebar_label(lang.pick("工作台", "WORKSPACE"));
                if connectable_count > 0 {
                    ui.sidebar_item(
                        &mut self.state.tab,
                        Tab::Remote,
                        lang.pick("设备与远控", "Devices"),
                    )
                    .icon(IconName::Monitor)
                    .badge(connectable_count);
                } else {
                    ui.sidebar_item(
                        &mut self.state.tab,
                        Tab::Remote,
                        lang.pick("设备与远控", "Devices"),
                    )
                    .icon(IconName::Monitor);
                }

                ui.sidebar_item(
                    &mut self.state.tab,
                    Tab::Host,
                    lang.pick("本机被控", "Local Host"),
                )
                .icon(IconName::ShieldCheck)
                .badge(host_badge);

                ui.sidebar_label(lang.pick("配置与网络", "CONFIGURATION"));
                ui.sidebar_item(
                    &mut self.state.tab,
                    Tab::Account,
                    lang.pick("账号管理", "Account"),
                )
                .icon(IconName::User);

                if relay_count > 0 {
                    ui.sidebar_item(
                        &mut self.state.tab,
                        Tab::Relay,
                        lang.pick("中继与网络", "Relays"),
                    )
                    .icon(IconName::Globe)
                    .badge(relay_count);
                } else {
                    ui.sidebar_item(
                        &mut self.state.tab,
                        Tab::Relay,
                        lang.pick("中继与网络", "Relays"),
                    )
                    .icon(IconName::Globe);
                }

                ui.sidebar_item(
                    &mut self.state.tab,
                    Tab::Service,
                    lang.pick("设置与诊断", "Settings"),
                )
                .icon(IconName::Settings);

                ui.spacer();
                ui.separator();

                // Signed-in account snippet
                let acc_label = if self.state.account.signed_in {
                    self.state
                        .account
                        .email
                        .clone()
                        .or_else(|| self.state.account.display_name.clone())
                        .unwrap_or_else(|| lang.pick("已登录账号", "Signed in").to_owned())
                } else {
                    lang.pick("未登录账号", "Not signed in").to_owned()
                };
                ui.row().w_fill().px(4).gap(6).items_center().children(|ui| {
                    ui.icon(IconName::User).size(14).text_color(t.muted_foreground);
                    ui.text(acc_label).text_sm().muted().truncate();
                });

                // Language & Theme toggles
                ui.row().w_fill().gap(6).children(|ui| {
                    if ui
                        .button(if lang == Lang::Zh { "EN" } else { "中文" })
                        .outline()
                        .small()
                        .w_fill()
                        .clicked()
                    {
                        self.state.lang = if lang == Lang::Zh { Lang::En } else { Lang::Zh };
                        self.last_tray_listening = None;
                    }
                    if ui
                        .button(if self.state.dark_mode {
                            lang.pick("浅色", "Light")
                        } else {
                            lang.pick("深色", "Dark")
                        })
                        .icon(if self.state.dark_mode {
                            IconName::Sun
                        } else {
                            IconName::Moon
                        })
                        .outline()
                        .small()
                        .w_fill()
                        .clicked()
                    {
                        self.state.dark_mode = !self.state.dark_mode;
                    }
                });

                // Explicit Quit button (always works regardless of close-to-tray setting)
                if ui
                    .button(lang.pick("退出程序", "Quit"))
                    .icon(IconName::Power)
                    .outline()
                    .small()
                    .w_fill()
                    .clicked()
                {
                    if let Some(prev) = self.state.active_remote.take() {
                        prev.shutdown();
                    }
                    self.allow_quit = true;
                    self.state.ui_port.mark_quitting();
                    ui.quit();
                }
            });
    }

    fn render_content_header(&mut self, ui: &mut Ui<'_>) {
        let lang = self.state.lang;
        let (title, subtitle) = match self.state.tab {
            Tab::Remote => (
                lang.pick("设备与远程控制", "Devices & Remote Control"),
                lang.pick(
                    "一键连接账号设备、局域网主机或输入 IP / 中继识别码",
                    "Connect to account devices, LAN hosts, or direct IP / relay codes",
                ),
            ),
            Tab::Host => (
                lang.pick("本机被控与安全", "Local Host & Security"),
                lang.pick(
                    "查看本机识别码、6 位动态安全码及被控访问权限",
                    "Manage Host ID, dynamic verification code, and access permissions",
                ),
            ),
            Tab::Account => (
                lang.pick("账号与多端同步", "Account & Sync"),
                lang.pick(
                    "登录 KuKu 云账号以同步设备列表与官方中继节点",
                    "Sign in to sync your devices and official relay routes",
                ),
            ),
            Tab::Relay => (
                lang.pick("中继、私有云与代理", "Relays, Private Cloud & Proxy"),
                lang.pick(
                    "管理自建中继节点、私有云信令服务器及网络代理规则",
                    "Configure self-hosted relays, private cloud nodes, and network proxy",
                ),
            ),
            Tab::Service => (
                lang.pick("设置、更新与诊断", "Settings, Updates & Diagnostics"),
                lang.pick(
                    "窗口关闭行为、开机服务、系统权限、在线更新与运行日志",
                    "Close behavior, background services, OS permissions, updates, and logs",
                ),
            ),
        };

        ui.row()
            .w_fill()
            .bg_surface()
            .px(22)
            .py(14)
            .gap(12)
            .items_center()
            .children(|ui| {
                ui.column().w_fill().min_w(0).gap(2).children(|ui| {
                    ui.text(title).text_size(18).font_bold().truncate();
                    ui.text(subtitle).text_sm().muted().truncate();
                });

                match self.state.tab {
                    Tab::Remote => {
                        if ui
                            .button(lang.pick("刷新设备", "Refresh"))
                            .icon(IconName::Refresh)
                            .outline()
                            .small()
                            .clicked()
                        {
                            self.state.refresh_devices();
                        }
                        if ui
                            .button(lang.pick("扫描局域网", "Scan LAN"))
                            .icon(IconName::Wifi)
                            .outline()
                            .small()
                            .clicked()
                        {
                            self.state.scan_lan();
                        }
                    }
                    Tab::Host => {
                        let listening = self.state.host_status.listening
                            && !self.state.host_status.shield_paused;
                        if listening {
                            if ui
                                .button(lang.pick("暂停被控", "Pause Host"))
                                .icon(IconName::Pause)
                                .danger()
                                .small()
                                .clicked()
                            {
                                let b = Arc::clone(&self.state.backend);
                                self.state.spawn_backend(async move {
                                    LiteMsg::HostStatus(
                                        ops::stop_all_agent_sessions(
                                            Some("lite_header_pause".to_owned()),
                                            &b,
                                        )
                                        .await,
                                    )
                                });
                            }
                        } else if ui
                            .button(lang.pick("开启被控", "Start Host"))
                            .icon(IconName::Play)
                            .primary()
                            .small()
                            .clicked()
                        {
                            let b = Arc::clone(&self.state.backend);
                            self.state.spawn_backend(async move {
                                LiteMsg::HostStatus(ops::resume_agent_hosting(&b).await)
                            });
                        }
                    }
                    Tab::Account | Tab::Relay | Tab::Service => {
                        if ui
                            .button(lang.pick("刷新", "Refresh"))
                            .icon(IconName::Refresh)
                            .outline()
                            .small()
                            .clicked()
                        {
                            self.state.refresh_all_async();
                        }
                    }
                }
            });
    }
}

impl App for KuKuLiteApp {
    fn ui(&mut self, ui: &mut Ui<'_>) {
        // Keep shared Waker synchronized with current UI loop
        if self.state.waker.is_none() {
            let w = ui.waker();
            self.state.waker = Some(w.clone());
            self.state.ui_port.set_waker(w);
        }
        self.state.ui_port.set_window_visibility(true, true);

        let appearance = if self.state.dark_mode {
            Appearance::Dark
        } else {
            Appearance::Light
        };
        ui.set_appearance(appearance);
        ui.set_theme(build_kuku_theme(self.state.dark_mode));

        // Emit any queued clipboard / toast actions on the active UI pass
        if let Some(clip) = self.pending_copy_text.take() {
            ui.copy_text(&clip);
        }
        if !self.state.pending_toasts.is_empty() {
            let toasts = std::mem::take(&mut self.state.pending_toasts);
            for t in toasts {
                if t.is_error {
                    ui.toast(&t.message).danger();
                } else {
                    ui.toast(&t.message).success();
                }
            }
        }

        // Full-viewport viewer mode when an active remote screen session is running
        if self.state.tab == Tab::Remote && self.state.active_remote.is_some() {
            ui.column().fill().p(8).gap(6).children(|ui| {
                ui_remote::render_remote_tab(&mut self.state, ui);
            });
        } else {
            let border = ui.theme().border;
            ui.row().fill().children(|ui| {
                self.render_sidebar(ui);
                // 1px vertical divider between sidebar and main workspace
                ui.column().w(1).h_fill().bg(border);
                ui.column().w_fill().h_fill().min_w(0).children(|ui| {
                    self.render_content_header(ui);
                    ui.separator();
                    ui.scroll().w_fill().h_fill().children(|ui| {
                        ui.column()
                            .w_fill()
                            .px(22)
                            .py(16)
                            .gap(14)
                            .children(|ui| match self.state.tab {
                                Tab::Remote => ui_remote::render_remote_tab(&mut self.state, ui),
                                Tab::Host => ui_host::render_host_tab(&mut self.state, ui),
                                Tab::Account => ui_account::render_account_tab(&mut self.state, ui),
                                Tab::Relay => ui_relay::render_relay_tab(&mut self.state, ui),
                                Tab::Service => ui_service::render_service_tab(&mut self.state, ui),
                            });
                    });
                });
            });
        }

        // Periodic light poll for live approval / session state when QR or active hosting runs
        if self.state.qr_challenge.is_some()
            || !self.state.host_status.active_controllers.is_empty()
            || self.state.host_status.pending_approval.is_some()
        {
            ui.request_repaint_after(std::time::Duration::from_millis(900));
        }
    }

    fn paint(&mut self, tag: u32, frame: &mut Frame<'_>, rect: Rect) {
        if tag != REMOTE_SCREEN_TAG {
            return;
        }
        frame.rect(rect, Color::hex(0x0b0f17));
        let Some(ref session) = self.state.active_remote else {
            return;
        };
        if let Some(f) = session.video_buf.latest() {
            let dst = remote_session::compute_video_dst_rect(
                rect,
                f.width,
                f.height,
                session.scale_mode,
            );
            frame.pixels_scaled(dst, f.width, f.height, &f.rgba, rect);
        }
    }

    fn close_requested(&mut self, _window: Window) -> bool {
        if !self.allow_quit && self.state.lite_hide_to_tray && self.tray.is_some() {
            self.pending_hide_main = true;
            if let Some(ref w) = self.state.waker {
                w.wake();
            }
            return false;
        }
        if let Some(prev) = self.state.active_remote.take() {
            prev.shutdown();
        }
        self.allow_quit = true;
        self.state.ui_port.mark_quitting();
        true
    }

    fn update(&mut self, app: &mut AppControl<'_>) {
        if self.state.waker.is_none() {
            let w = app.waker();
            self.state.waker = Some(w.clone());
            self.state.ui_port.set_waker(w);
        }
        self.instance.wake_with(app.waker());
        if app.reopened() || self.instance.activations().count() > 0 {
            reveal_main_window(app, &self.state);
        }
        if self.pending_hide_main {
            self.pending_hide_main = false;
            self.state.ui_port.set_window_visibility(true, false);
            app.hide_window(Window::MAIN);
        }
        self.process_messages(app);
        self.sync_tray(app);

        if self.allow_quit || (!self.state.lite_hide_to_tray && app.windows().is_empty()) {
            app.quit();
            return;
        }

        let now = kuku_remote::now_epoch_ms();
        if now.saturating_sub(self.last_tick_refresh_ms) >= 3_500 {
            self.last_tick_refresh_ms = now;
            let st = ops::get_agent_host_status_inner(&self.state.backend);
            self.state.apply_host_status(st);
        }
    }
}

fn build_kuku_theme(dark: bool) -> Theme {
    let white = Color::hex(0xffffff);
    if dark {
        let base = Theme::dark()
            .with_base_color(BaseColor::Slate)
            .with_accent(Color::hex(0x2563eb))
            .with_radius(8.0);
        Theme {
            background: Color::hex(0x0b0f17),
            surface: Color::hex(0x131b29),
            muted: Color::hex(0x1a2538),
            border: Color::hex(0x253349),
            border_strong: Color::hex(0x364966),
            accent: Color::hex(0x2563eb),
            accent_hover: Color::hex(0x3b82f6),
            accent_active: Color::hex(0x1d4ed8),
            accent_foreground: white,
            danger: Color::hex(0xdc2626),
            danger_hover: Color::hex(0xef4444),
            danger_foreground: white,
            ..base
        }
    } else {
        let base = Theme::light()
            .with_base_color(BaseColor::Slate)
            .with_accent(Color::hex(0x2563eb))
            .with_radius(8.0);
        Theme {
            background: Color::hex(0xf3f6fb),
            surface: white,
            muted: Color::hex(0xe8eef6),
            border: Color::hex(0xdbe4f0),
            border_strong: Color::hex(0xbfd0e4),
            accent_foreground: white,
            danger_foreground: white,
            ..base
        }
    }
}

fn main_window_options() -> Options {
    Options::new("KuKu Remote Lite")
        .size(DEFAULT_WIDTH, DEFAULT_HEIGHT)
        .min_size(MIN_WIDTH, MIN_HEIGHT)
        .centered()
}

fn reveal_main_window(app: &mut AppControl<'_>, state: &LiteAppState) {
    state.ui_port.set_window_visibility(true, true);
    if app.windows().contains(&Window::MAIN) {
        app.focus_window(Window::MAIN);
    } else {
        app.open_window(Window::MAIN, main_window_options());
    }
}

fn build_tray_icon() -> Bitmap {
    let w = 24usize;
    let h = 24usize;
    let mut rgba = vec![0u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let idx = (y * w + x) * 4;
            let in_pad = (2..22).contains(&x) && (2..22).contains(&y);
            if !in_pad {
                continue;
            }
            // Blue badge with a simple white stylized K
            let is_k = (x == 7 || x == 8) && (6..=18).contains(&y)
                || ((y <= 12) && ((12 - y) + 9 == x || (12 - y) + 10 == x))
                || ((y >= 12) && ((y - 12) + 9 == x || (y - 12) + 10 == x));
            if is_k {
                rgba[idx] = 255;
                rgba[idx + 1] = 255;
                rgba[idx + 2] = 255;
                rgba[idx + 3] = 255;
            } else {
                rgba[idx] = 37;
                rgba[idx + 1] = 99;
                rgba[idx + 2] = 235;
                rgba[idx + 3] = 255;
            }
        }
    }
    Bitmap::from_rgba(w as u32, h as u32, rgba)
        .unwrap_or_else(|| Bitmap::from_rgba(1, 1, vec![37, 99, 235, 255]).expect("1x1 bitmap"))
}

fn main() -> Result<(), cpui::Error> {
    if let Some(code) = kuku_remote_backend::run_early_headless_cli_if_needed() {
        std::process::exit(code);
    }

    let instance = match SingleInstance::acquire("com.kukuvm.remote.lite") {
        Ok(Acquired::Held(inst)) => inst,
        Ok(Acquired::Forwarded) => return Ok(()),
        Err(err) => {
            eprintln!("WARN: SingleInstance acquire failed: {err}");
            return Ok(());
        }
    };

    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .try_init();

    let hidden_boot = std::env::args().any(|a| a == "--hidden" || a == "--background");
    let rt = Arc::new(
        Runtime::new().unwrap_or_else(|e| panic!("failed to start Tokio runtime: {e}")),
    );
    kuku_remote_backend::register_runtime_handle(rt.handle().clone());
    let _rt_guard = rt.enter();

    let (tx, rx) = mpsc::unbounded_channel::<LiteMsg>();
    let ui_port = Arc::new(LiteUiPort::new(tx.clone(), !hidden_boot));

    let data_dir = kuku_remote_backend::resolve_remote_data_dir();
    let backend = Arc::new(RemoteAppState::with_data_dir(data_dir));
    ui_port.bind_state(Arc::clone(&backend));
    let dyn_ui: Arc<dyn kuku_remote_backend::ui_port::UiPort> = ui_port.clone();
    backend.set_ui_port(Arc::clone(&dyn_ui));
    backend.agent_backend.attach_ui_port(dyn_ui);

    ops::try_auto_restore_agent_hosting(&backend);
    ops::apply_effective_cloud_base_url(&backend);
    ops::sync_cloud_mesh_registration_inner(&backend);

    let mut lite_state = LiteAppState::new(Arc::clone(&rt), Arc::clone(&backend), ui_port, tx);
    lite_state.refresh_all_async();

    let app = KuKuLiteApp::new(lite_state, rx, instance);
    let options = main_window_options();
    if hidden_boot {
        cpui::run_in_background(options, app)
    } else {
        cpui::run(options, app)
    }
}
