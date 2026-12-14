//! Active remote control session management, video stream pumping, and input forwarding.

use std::sync::Arc;
use std::time::{Duration, Instant};

use cpui::{Key, Rect, Response, Ui, Waker};
use kuku_proto::{
    MeshNodeSummary, RemoteTargetSummary, SelfHostedRelayNode, TransportPathKind, VideoFrameCodec,
};
use kuku_remote::{CloudClient, KrpRemoteClient, smart_connect_mesh_node, smart_connect_self_hosted_peer};
use kuku_remote_backend::RemoteAppState;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::watch;

use crate::state::LiteMsg;
use crate::video_decoder::{RemoteVideoBuffer, SoftwareVideoDecoder};

pub const REMOTE_SCREEN_TAG: u32 = 0x4B55_4B55;

pub const ALL_REMOTE_KEYS: &[Key] = &[
    Key::Backspace,
    Key::Delete,
    Key::Insert,
    Key::Left,
    Key::Right,
    Key::Up,
    Key::Down,
    Key::WordLeft,
    Key::WordRight,
    Key::SelectAll,
    Key::Copy,
    Key::Cut,
    Key::Undo,
    Key::Redo,
    Key::Home,
    Key::End,
    Key::Enter,
    Key::Tab,
    Key::Space,
    Key::Escape,
    Key::PageUp,
    Key::PageDown,
    Key::F1,
    Key::F2,
    Key::F3,
    Key::F4,
    Key::F5,
    Key::F6,
    Key::F7,
    Key::F8,
    Key::F9,
    Key::F10,
    Key::F11,
    Key::F12,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodecPref {
    AutoH264,
    LosslessZlib,
}

impl CodecPref {
    pub fn codecs(self) -> Vec<VideoFrameCodec> {
        match self {
            CodecPref::AutoH264 => vec![
                VideoFrameCodec::H264AnnexB,
                VideoFrameCodec::ZlibRgb565,
                VideoFrameCodec::ZlibRgba,
                VideoFrameCodec::RawRgba,
            ],
            CodecPref::LosslessZlib => vec![
                VideoFrameCodec::ZlibRgb565,
                VideoFrameCodec::ZlibRgba,
                VideoFrameCodec::RawRgba,
            ],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScaleMode {
    Fit,
    OneToOne,
}

#[derive(Clone)]
pub struct ActiveRemoteSession {
    pub host_id: String,
    pub host_name: String,
    pub host_platform: String,
    pub addr: String,
    pub transport_kind: TransportPathKind,
    pub targets: Vec<RemoteTargetSummary>,
    pub selected_target_id: String,
    pub client: Arc<KrpRemoteClient>,
    pub video_buf: Arc<RemoteVideoBuffer>,
    pub stop_tx: watch::Sender<bool>,
    pub codec_pref: CodecPref,
    pub max_fps: u32,
    pub scale_mode: ScaleMode,
}

impl std::fmt::Debug for ActiveRemoteSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ActiveRemoteSession")
            .field("host_id", &self.host_id)
            .field("host_name", &self.host_name)
            .field("addr", &self.addr)
            .field("selected_target_id", &self.selected_target_id)
            .finish()
    }
}

impl ActiveRemoteSession {
    pub fn transport_label(&self) -> &'static str {
        if self.client.is_local_lan_session() {
            "LAN"
        } else {
            match self.transport_kind {
                TransportPathKind::DirectP2p => "Direct P2P",
                TransportPathKind::OfficialRelay | TransportPathKind::SelfHostedRelay => "Relay",
            }
        }
    }

    pub fn shutdown(&self) {
        let _ = self.stop_tx.send(true);
        self.client.release_held_inputs_now();
        self.client.disconnect();
    }
}

pub async fn connect_direct(
    addr: String,
    pin: Option<String>,
    backend: Arc<RemoteAppState>,
    waker: Option<Waker>,
    tx: UnboundedSender<LiteMsg>,
) -> Result<ActiveRemoteSession, String> {
    let clean_addr = addr.trim().to_owned();
    if clean_addr.is_empty() {
        return Err("Host address (IP:port) is required".to_owned());
    }
    let clean_pin = pin.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let (tok, uid) = account_credentials(&backend);
    let client_name = kuku_remote_backend::resolve_local_device_name(&backend.data_dir);
    let os_label = kuku_remote_backend::current_os_label();

    let client = KrpRemoteClient::connect_with_account(
        &clean_addr,
        &client_name,
        os_label,
        clean_pin,
        tok,
        uid,
    )
    .await?;

    let transport_kind = client.transport_kind;
    setup_session_after_connect(client, transport_kind, waker, tx).await
}

pub async fn connect_mesh_node(
    node: MeshNodeSummary,
    pin: Option<String>,
    backend: Arc<RemoteAppState>,
    waker: Option<Waker>,
    tx: UnboundedSender<LiteMsg>,
) -> Result<ActiveRemoteSession, String> {
    let clean_pin = pin.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let (cloud_url, tok, uid) = {
        let g = backend
            .account
            .read()
            .map_err(|_| "account lock poisoned".to_owned())?;
        (
            g.cloud_url.clone(),
            g.access_token.clone(),
            g.lease.as_ref().map(|l| l.user_id.clone()),
        )
    };
    let cloud_client = cloud_url.as_deref().map(CloudClient::new);
    let self_name = kuku_remote_backend::resolve_local_device_name(&backend.data_dir);
    let self_os = kuku_remote_backend::current_os_label();
    let preferred_sh = kuku_remote_backend::ops::resolve_preferred_self_hosted_relay(&backend, None);

    let (client, transport_kind) = smart_connect_mesh_node(
        cloud_client.as_ref(),
        tok.as_deref(),
        uid.as_deref(),
        &backend.device_id,
        &self_name,
        self_os,
        &node,
        clean_pin,
        preferred_sh.as_ref(),
        None,
    )
    .await?;

    setup_session_after_connect(client, transport_kind, waker, tx).await
}

pub async fn connect_self_hosted_peer(
    relay: SelfHostedRelayNode,
    peer_code_or_room: String,
    pin: Option<String>,
    backend: Arc<RemoteAppState>,
    waker: Option<Waker>,
    tx: UnboundedSender<LiteMsg>,
) -> Result<ActiveRemoteSession, String> {
    let clean_code = peer_code_or_room.trim().to_owned();
    if clean_code.is_empty() {
        return Err("Peer code or host ID is required".to_owned());
    }
    let clean_pin = pin.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let self_name = kuku_remote_backend::resolve_local_device_name(&backend.data_dir);
    let self_os = kuku_remote_backend::current_os_label();

    let (client, transport_kind) = smart_connect_self_hosted_peer(
        &relay.ws_url,
        &clean_code,
        relay.access_token.as_deref(),
        relay.server_pubkey_hex.as_deref(),
        &backend.device_id,
        &self_name,
        self_os,
        clean_pin,
    )
    .await?;

    setup_session_after_connect(client, transport_kind, waker, tx).await
}

async fn setup_session_after_connect(
    client: Arc<KrpRemoteClient>,
    transport_kind: TransportPathKind,
    waker: Option<Waker>,
    tx: UnboundedSender<LiteMsg>,
) -> Result<ActiveRemoteSession, String> {
    let targets = client
        .targets
        .read()
        .map(|g| g.clone())
        .unwrap_or_default();
    let selected_target_id = targets
        .first()
        .map(|t| t.id.clone())
        .unwrap_or_else(|| "host-desktop".to_owned());

    let codec_pref = CodecPref::AutoH264;
    let max_fps = 60u32;
    client
        .subscribe_stream_with_codecs(&selected_target_id, max_fps, codec_pref.codecs())
        .await?;
    let _ = client.request_keyframe();

    let video_buf = Arc::new(RemoteVideoBuffer::new());
    let (stop_tx, stop_rx) = watch::channel(false);

    let session = ActiveRemoteSession {
        host_id: client.host_id.clone(),
        host_name: if client.host_name.is_empty() {
            client.host_id.clone()
        } else {
            client.host_name.clone()
        },
        host_platform: client.host_platform.clone(),
        addr: client.addr.clone(),
        transport_kind,
        targets,
        selected_target_id,
        client,
        video_buf,
        stop_tx,
        codec_pref,
        max_fps,
        scale_mode: ScaleMode::Fit,
    };

    spawn_video_pump(&session, stop_rx, waker, tx);
    Ok(session)
}

fn account_credentials(backend: &RemoteAppState) -> (Option<String>, Option<String>) {
    backend
        .account
        .read()
        .map(|g| {
            (
                g.access_token.clone(),
                g.lease.as_ref().map(|l| l.user_id.clone()),
            )
        })
        .unwrap_or((None, None))
}

enum DecodeJob {
    H264 {
        annex_b: Arc<Vec<u8>>,
        reset_decoder: bool,
    },
    Raw(kuku_remote::DecodedRemoteFrame),
}

fn spawn_video_pump(
    session: &ActiveRemoteSession,
    mut stop_rx: watch::Receiver<bool>,
    waker: Option<Waker>,
    tx: UnboundedSender<LiteMsg>,
) {
    let client = Arc::clone(&session.client);
    let video_buf = Arc::clone(&session.video_buf);
    let host_id = session.host_id.clone();

    // Bounded sync_channel(2): backpressure drops stale queued jobs cleanly on low-end CPUs.
    let (dec_tx, dec_rx) = std::sync::mpsc::sync_channel::<DecodeJob>(2);
    let dec_buf = Arc::clone(&video_buf);
    let dec_waker = waker.clone();
    std::thread::Builder::new()
        .name("kuku-lite-vdec".to_owned())
        .spawn(move || {
            let mut decoder = SoftwareVideoDecoder::new();
            while let Ok(job) = dec_rx.recv() {
                match job {
                    DecodeJob::H264 {
                        annex_b,
                        reset_decoder,
                    } => {
                        if reset_decoder {
                            decoder.reset();
                        }
                        match decoder.decode_h264_annex_b(&annex_b, 0) {
                            Ok(Some(frame)) => {
                                dec_buf.publish(frame);
                                if let Some(w) = &dec_waker {
                                    w.wake();
                                }
                            }
                            Ok(None) => {}
                            Err(err) => {
                                dec_buf.set_error(err);
                            }
                        }
                    }
                    DecodeJob::Raw(raw_frame) => {
                        if let Some(frame) = decoder.convert_raw_frame(raw_frame) {
                            dec_buf.publish(frame);
                            if let Some(w) = &dec_waker {
                                w.wake();
                            }
                        }
                    }
                }
            }
        })
        .ok();

    kuku_remote_backend::spawn_bg(async move {
        let active_frames = Arc::clone(&client.frames);
        let mut seq_rx = active_frames.subscribe_seq();
        let mut disc_rx = client.subscribe_disconnect();
        let mut last_h264_seq = 0u32;
        let mut last_raw_seq = 0u32;
        let mut observed_epoch = active_frames.stream_epoch();
        let mut last_kf_req = Instant::now() - Duration::from_secs(5);
        let mut tick = tokio::time::interval(Duration::from_millis(200));

        loop {
            if *stop_rx.borrow() {
                break;
            }
            if !client.is_connected() || *disc_rx.borrow() {
                let _ = tx.send(LiteMsg::RemoteDisconnected {
                    host_id,
                    reason: "Connection closed by remote host".to_owned(),
                });
                if let Some(w) = &waker {
                    w.wake();
                }
                break;
            }

            let cur_epoch = active_frames.stream_epoch();
            let mut reset_decoder = false;
            if cur_epoch != observed_epoch {
                observed_epoch = cur_epoch;
                last_h264_seq = 0;
                last_raw_seq = 0;
                reset_decoder = true;
            }

            if active_frames.has_h264_frames() {
                for _ in 0..4 {
                    let (parts_opt, next_seq, needs_kf) =
                        active_frames.next_magic_h264_parts(last_h264_seq);
                    if needs_kf {
                        if last_kf_req.elapsed() >= Duration::from_millis(220) {
                            if last_h264_seq == 0 {
                                let _ = client.request_keyframe();
                            } else {
                                let _ = client.request_keyframe_with_loss_hint();
                            }
                            last_kf_req = Instant::now();
                        }
                        break;
                    }
                    let Some((hdr, annex_b)) = parts_opt else {
                        break;
                    };
                    let flags = u32::from_le_bytes([hdr[16], hdr[17], hdr[18], hdr[19]]);
                    let is_hevc = (flags & 0x02) != 0;
                    last_h264_seq = next_seq;
                    if is_hevc {
                        video_buf.set_error("Host sent HEVC; switch to Lossless Zlib or H.264");
                        continue;
                    }
                    if dec_tx
                        .try_send(DecodeJob::H264 {
                            annex_b,
                            reset_decoder,
                        })
                        .is_err()
                    {
                        break;
                    }
                    reset_decoder = false;
                }
            } else if let Some(raw_frame) = active_frames.latest()
                && raw_frame.seq != last_raw_seq
            {
                last_raw_seq = raw_frame.seq;
                let _ = dec_tx.try_send(DecodeJob::Raw(raw_frame));
            } else if last_h264_seq == 0 && last_raw_seq == 0 && last_kf_req.elapsed() >= Duration::from_millis(500) {
                let _ = client.request_keyframe();
                last_kf_req = Instant::now();
            }

            tokio::select! {
                biased;
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                _ = disc_rx.changed() => {}
                _ = seq_rx.changed() => {}
                _ = tick.tick() => {}
            }
        }
    });
}

/// Computes the exact letterboxed destination rectangle inside `viewport` used by BOTH
/// `App::paint` blitting and pointer coordinate mapping so cursor alignment stays pixel-accurate.
pub fn compute_video_dst_rect(
    viewport: Rect,
    frame_w: u32,
    frame_h: u32,
    scale_mode: ScaleMode,
) -> Rect {
    if viewport.w <= 1.0 || viewport.h <= 1.0 || frame_w == 0 || frame_h == 0 {
        return viewport;
    }
    let fw = frame_w as f32;
    let fh = frame_h as f32;
    let (draw_w, draw_h) = match scale_mode {
        ScaleMode::OneToOne if fw <= viewport.w && fh <= viewport.h => (fw, fh),
        ScaleMode::Fit | ScaleMode::OneToOne => {
            let scale = (viewport.w / fw).min(viewport.h / fh);
            (fw * scale, fh * scale)
        }
    };
    let dx = viewport.x + (viewport.w - draw_w) * 0.5;
    let dy = viewport.y + (viewport.h - draw_h) * 0.5;
    Rect::new(dx, dy, draw_w, draw_h)
}

pub fn handle_remote_input(
    session: &ActiveRemoteSession,
    area: &Response,
    ui: &mut Ui<'_>,
    viewport: Rect,
    prev_buttons: &mut u8,
    prev_norm: &mut Option<(i32, i32)>,
) {
    if area.clicked() {
        ui.focus(area);
    }

    let latest = session.video_buf.latest();
    let dst = match latest {
        Some(ref f) => compute_video_dst_rect(viewport, f.width, f.height, session.scale_mode),
        None => viewport,
    };

    let input = ui.input();
    let hovered = area.hovered();

    if hovered && let Some((px, py)) = input.pointer
        && dst.w > 1.0
        && dst.h > 1.0
    {
        let u = ((px - dst.x) / dst.w).clamp(0.0, 1.0);
        let v = ((py - dst.y) / dst.h).clamp(0.0, 1.0);
        let nx = (u * 65_535.0).round() as i32;
        let ny = (v * 65_535.0).round() as i32;

        let mut buttons = 0u8;
        if input.down {
            buttons |= 0x01;
        }
        if input.middle_down {
            buttons |= 0x04;
        }

        if input.secondary {
            let _ = session.client.send_pointer_mouse(false, buttons | 0x02, nx, ny);
            let _ = session.client.send_pointer_mouse(false, buttons, nx, ny);
        } else if *prev_norm != Some((nx, ny)) || *prev_buttons != buttons {
            let _ = session.client.send_pointer_mouse(false, buttons, nx, ny);
        }
        *prev_buttons = buttons;
        *prev_norm = Some((nx, ny));

        if input.scroll.abs() > 0.01 || input.scroll_x.abs() > 0.01 {
            let dx = if input.scroll_x.abs() > 0.01 {
                -input.scroll_x / 40.0
            } else {
                0.0
            };
            let dy = if input.scroll.abs() > 0.01 {
                -input.scroll / 40.0
            } else {
                0.0
            };
            let _ = session.client.send_wheel_scroll(true, dx, dy);
        }
    } else if *prev_buttons != 0 {
        if let Some((nx, ny)) = *prev_norm {
            let _ = session.client.send_pointer_mouse(false, 0, nx, ny);
        }
        *prev_buttons = 0;
    }

    if !area.focused() {
        return;
    }

    if let Some(ime) = ui.ime_on(area) {
        let text = ime.text();
        if !text.is_empty() {
            let _ = session.client.send_text_commit(text);
        }
    }

    for &key in ALL_REMOTE_KEYS {
        if ui.key_pressed_on(area, key) {
            dispatch_cpui_key(&session.client, key);
        }
    }
}

fn dispatch_cpui_key(client: &KrpRemoteClient, key: Key) {
    let (usage, mods): (u16, u8) = match key {
        Key::Backspace => (0x2A, 0),
        Key::Delete => (0x4C, 0),
        Key::Insert => (0x49, 0),
        Key::Left => (0x50, 0),
        Key::Right => (0x4F, 0),
        Key::Up => (0x52, 0),
        Key::Down => (0x51, 0),
        Key::WordLeft => (0x50, 0x01),
        Key::WordRight => (0x4F, 0x01),
        Key::SelectAll => (0x04, 0x01),
        Key::Copy => (0x06, 0x01),
        Key::Cut => (0x1B, 0x01),
        Key::Undo => (0x1D, 0x01),
        Key::Redo => (0x1C, 0x01),
        Key::Home => (0x4A, 0),
        Key::End => (0x4D, 0),
        Key::Enter => (0x28, 0),
        Key::Tab => (0x2B, 0),
        Key::Space => (0x2C, 0),
        Key::Escape => (0x29, 0),
        Key::PageUp => (0x4B, 0),
        Key::PageDown => (0x4E, 0),
        Key::F1 => (0x3A, 0),
        Key::F2 => (0x3B, 0),
        Key::F3 => (0x3C, 0),
        Key::F4 => (0x3D, 0),
        Key::F5 => (0x3E, 0),
        Key::F6 => (0x3F, 0),
        Key::F7 => (0x40, 0),
        Key::F8 => (0x41, 0),
        Key::F9 => (0x42, 0),
        Key::F10 => (0x43, 0),
        Key::F11 => (0x44, 0),
        Key::F12 => (0x45, 0),
        _ => return,
    };
    let _ = client.send_hid_key_with_modifiers(usage, true, mods);
    let _ = client.send_hid_key_with_modifiers(usage, false, 0);
}
