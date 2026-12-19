//! Pure-Rust `russh` interactive SSH fallback terminal client (`ssh-fallback` Cargo feature).
//!
//! Strictly opt-in and isolated from KRP v1 (`docs/11`): zero OpenSSL/C dependencies,
//! strict TOFU host-key fingerprint pinning, `VtScreenBuffer` + `256 KiB` raw delta ring
//! hydration matching `KrpRemoteClient`'s terminal contract.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kuku_proto::RemoteTerminalSummary;
use russh::ChannelMsg;
use russh::Sig;
use russh::client::{self, AuthResult, KeyboardInteractiveAuthResponse};
use russh::keys::{HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate, decode_secret_key};
use tokio::net::TcpStream;
use tokio::sync::mpsc;

use crate::now_epoch_ms;
use crate::pty::{RAW_DELTA_RING_CAPACITY, VtScreenBuffer};
use crate::ssh_fallback::{
    DeviceSshFallbackConfig, SshFallbackAuthKind, SshTestConnectionResult,
};

const SSH_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const SSH_AUTH_TIMEOUT: Duration = Duration::from_secs(15);
const SSH_KEEPALIVE_INTERVAL: Duration = Duration::from_secs(20);
const MAX_SSH_SESSIONS_PER_DEVICE: usize = 16;
const MAX_SSH_EXITED_TOMBSTONES: usize = 8;

#[derive(Clone, Default)]
struct ObservedHostKey {
    fingerprint_sha256: String,
    algorithm: String,
    mismatch_error: Option<String>,
}

struct TofuClientHandler {
    expected_fp: Option<String>,
    accept_fp: Option<String>,
    observed: Arc<Mutex<ObservedHostKey>>,
}

impl TofuClientHandler {
    fn new(
        expected_fp: Option<String>,
        accept_fp: Option<String>,
        observed: Arc<Mutex<ObservedHostKey>>,
    ) -> Self {
        Self {
            expected_fp: expected_fp.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()),
            accept_fp: accept_fp.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()),
            observed,
        }
    }
}

pub fn format_ssh_untrusted_error(fingerprint: &str, algo: &str) -> String {
    format!("SSH_HOST_KEY_UNTRUSTED|fingerprint={fingerprint}|algo={algo}")
}

pub fn format_ssh_changed_error(expected: &str, actual: &str, algo: &str) -> String {
    format!("SSH_HOST_KEY_CHANGED|expected={expected}|actual={actual}|algo={algo}")
}

fn evaluate_host_key_policy(
    expected_fp: Option<&str>,
    accept_fp: Option<&str>,
    actual_fp: &str,
    algo: &str,
) -> Result<(), String> {
    if let Some(pin) = expected_fp.map(str::trim).filter(|s| !s.is_empty()) {
        if pin == actual_fp {
            return Ok(());
        }
        if accept_fp.map(str::trim).is_some_and(|a| !a.is_empty() && a == actual_fp) {
            return Ok(());
        }
        return Err(format_ssh_changed_error(pin, actual_fp, algo));
    }
    if accept_fp.map(str::trim).is_some_and(|a| !a.is_empty() && a == actual_fp) {
        return Ok(());
    }
    Err(format_ssh_untrusted_error(actual_fp, algo))
}

impl client::Handler for TofuClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let pubkey = server_public_key.public_key();
        let fingerprint = pubkey.fingerprint(HashAlg::Sha256).to_string();
        let algo = pubkey.algorithm().as_str().to_owned();
        let check = evaluate_host_key_policy(
            self.expected_fp.as_deref(),
            self.accept_fp.as_deref(),
            &fingerprint,
            &algo,
        );
        if let Ok(mut guard) = self.observed.lock() {
            guard.fingerprint_sha256 = fingerprint;
            guard.algorithm = algo;
            guard.mismatch_error = check.as_ref().err().cloned();
        }
        Ok(check.is_ok())
    }
}

fn format_ssh_target_addr(host: &str, port: u16) -> String {
    let trimmed = host.trim();
    if trimmed.contains(':') && !trimmed.starts_with('[') {
        format!("[{trimmed}]:{port}")
    } else {
        format!("{trimmed}:{port}")
    }
}

fn build_russh_config() -> Arc<client::Config> {
    Arc::new(client::Config {
        keepalive_interval: Some(SSH_KEEPALIVE_INTERVAL),
        keepalive_max: 3,
        ..Default::default()
    })
}

async fn connect_and_authenticate(
    cfg: &DeviceSshFallbackConfig,
    accept_fp: Option<&str>,
) -> Result<(client::Handle<TofuClientHandler>, ObservedHostKey, u64), String> {
    cfg.validate()?;
    let addr = format_ssh_target_addr(&cfg.host, cfg.port);
    let started = Instant::now();

    let tcp = tokio::time::timeout(SSH_CONNECT_TIMEOUT, TcpStream::connect(&addr))
        .await
        .map_err(|_| format!("SSH_CONNECT_TIMEOUT: timed out connecting to {addr}"))?
        .map_err(|e| format!("SSH_CONNECT_FAILED: failed to connect to {addr}: {e}"))?;
    let _ = tcp.set_nodelay(true);

    let observed = Arc::new(Mutex::new(ObservedHostKey::default()));
    let handler = TofuClientHandler::new(
        cfg.host_key_fingerprint_sha256.clone(),
        accept_fp.map(str::to_owned),
        Arc::clone(&observed),
    );
    let config = build_russh_config();
    let mut handle = match tokio::time::timeout(
        SSH_CONNECT_TIMEOUT,
        client::connect_stream(config, tcp, handler),
    )
    .await
    {
        Ok(Ok(h)) => h,
        Ok(Err(e)) => {
            if let Some(err) = observed.lock().ok().and_then(|g| g.mismatch_error.clone()) {
                return Err(err);
            }
            return Err(format!("SSH_HANDSHAKE_FAILED: {e}"));
        }
        Err(_) => {
            return Err(format!("SSH_CONNECT_TIMEOUT: SSH handshake timed out for {addr}"));
        }
    };

    let obs = observed
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    if let Some(err) = obs.mismatch_error.clone() {
        let _ = handle
            .disconnect(russh::Disconnect::HostKeyNotVerifiable, "host key rejected", "en")
            .await;
        return Err(err);
    }

    let authed = tokio::time::timeout(SSH_AUTH_TIMEOUT, async {
        match cfg.auth_kind {
            SshFallbackAuthKind::Password => {
                let pw = cfg
                    .password
                    .as_deref()
                    .ok_or_else(|| "SSH_AUTH_FAILED: password is empty".to_owned())?;
                let res = handle
                    .authenticate_password(&cfg.username, pw)
                    .await
                    .map_err(|e| format!("SSH_AUTH_FAILED: {e}"))?;
                if matches!(res, AuthResult::Success) {
                    return Ok(());
                }
                // Fallback to keyboard-interactive for servers that disable plain password auth
                let mut kbi = handle
                    .authenticate_keyboard_interactive_start(&cfg.username, None)
                    .await
                    .map_err(|e| format!("SSH_AUTH_FAILED: {e}"))?;
                for _ in 0..4 {
                    match kbi {
                        KeyboardInteractiveAuthResponse::Success => return Ok(()),
                        KeyboardInteractiveAuthResponse::Failure { .. } => {
                            return Err("SSH_AUTH_FAILED: password rejected by server".into());
                        }
                        KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                            let responses = prompts
                                .iter()
                                .map(|_| pw.to_owned())
                                .collect::<Vec<_>>();
                            kbi = handle
                                .authenticate_keyboard_interactive_respond(responses)
                                .await
                                .map_err(|e| format!("SSH_AUTH_FAILED: {e}"))?;
                        }
                    }
                }
                Err("SSH_AUTH_FAILED: keyboard-interactive auth did not succeed".into())
            }
            SshFallbackAuthKind::PrivateKey => {
                let pem = cfg
                    .private_key_pem
                    .as_deref()
                    .ok_or_else(|| "SSH_AUTH_FAILED: private key is empty".to_owned())?;
                let key = decode_secret_key(pem, cfg.private_key_passphrase.as_deref())
                    .map_err(|e| format!("SSH_KEY_INVALID: {e}"))?;
                let rsa_hash = if key.algorithm().is_rsa() {
                    handle
                        .best_supported_rsa_hash()
                        .await
                        .ok()
                        .flatten()
                        .flatten()
                } else {
                    None
                };
                let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key), rsa_hash);
                let res = handle
                    .authenticate_publickey(&cfg.username, key_with_alg)
                    .await
                    .map_err(|e| format!("SSH_AUTH_FAILED: {e}"))?;
                if matches!(res, AuthResult::Success) {
                    Ok(())
                } else {
                    Err("SSH_AUTH_FAILED: public key rejected by server".into())
                }
            }
        }
    })
    .await
    .map_err(|_| "SSH_AUTH_TIMEOUT: SSH authentication timed out".to_owned())?;

    if let Err(e) = authed {
        let _ = handle
            .disconnect(russh::Disconnect::AuthCancelledByUser, "auth failed", "en")
            .await;
        return Err(e);
    }

    let rtt_ms = started.elapsed().as_millis() as u64;
    Ok((handle, obs, rtt_ms))
}

enum SshSessionCmd {
    Write(Vec<u8>),
    Resize {
        cols: u16,
        rows: u16,
        pixel_width: u16,
        pixel_height: u16,
    },
    Signal(String),
    Close,
}

struct SshSessionState {
    term_id: String,
    term_num: u16,
    custom_title: Option<String>,
    host_label: String,
    username: String,
    cols: u16,
    rows: u16,
    vt: VtScreenBuffer,
    raw_ring: VecDeque<u8>,
    ring_start_offset: u64,
    current_offset: u64,
    pending_out: Vec<u8>,
    exited: bool,
    exit_code: Option<i32>,
    exit_reason: Option<String>,
    created_at_ms: u64,
    cmd_tx: mpsc::UnboundedSender<SshSessionCmd>,
}

impl SshSessionState {
    fn summary(&self) -> RemoteTerminalSummary {
        RemoteTerminalSummary {
            term_id: self.term_id.clone(),
            custom_title: self.custom_title.clone(),
            osc_title: if !self.vt.osc_title.is_empty() {
                self.vt.osc_title.clone()
            } else {
                format!("ssh://{}@{}", self.username, self.host_label)
            },
            shell: "ssh".to_owned(),
            foreground_cmd: "ssh".to_owned(),
            cwd: self.vt.osc_cwd.clone(),
            pid: 0,
            cols: self.cols,
            rows: self.rows,
            state: if self.exited {
                "exited".to_owned()
            } else {
                "running_task".to_owned()
            },
            exit_code: self.exit_code,
            current_offset: self.current_offset,
            bell_pending: false,
            created_at_ms: self.created_at_ms,
            attached_viewers: if self.exited { 0 } else { 1 },
        }
    }

    fn append_output(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        let _ = self.vt.feed(chunk);
        if self.raw_ring.len() + chunk.len() > RAW_DELTA_RING_CAPACITY {
            let overflow = (self.raw_ring.len() + chunk.len()) - RAW_DELTA_RING_CAPACITY;
            let drop_n = overflow.min(self.raw_ring.len());
            self.raw_ring.drain(..drop_n);
            self.ring_start_offset = self.ring_start_offset.saturating_add(drop_n as u64);
        }
        if chunk.len() >= RAW_DELTA_RING_CAPACITY {
            let start_offset = self.current_offset;
            let tail = &chunk[chunk.len() - RAW_DELTA_RING_CAPACITY..];
            self.raw_ring.clear();
            self.raw_ring.extend(tail.iter().copied());
            self.ring_start_offset = start_offset
                .saturating_add(chunk.len() as u64)
                .saturating_sub(RAW_DELTA_RING_CAPACITY as u64);
        } else {
            self.raw_ring.extend(chunk.iter().copied());
        }
        self.current_offset = self.current_offset.saturating_add(chunk.len() as u64);
        const MAX_PENDING_BYTES: usize = 512 * 1024;
        if chunk.len() >= MAX_PENDING_BYTES {
            self.pending_out.clear();
            self.pending_out
                .extend_from_slice(&chunk[chunk.len() - MAX_PENDING_BYTES..]);
        } else {
            if self.pending_out.len() + chunk.len() > MAX_PENDING_BYTES {
                let drop_n = (self.pending_out.len() + chunk.len()) - MAX_PENDING_BYTES;
                let actual = drop_n.min(self.pending_out.len());
                self.pending_out.drain(..actual);
            }
            self.pending_out.extend_from_slice(chunk);
        }
    }

    fn hydrate(&mut self, known_offset: Option<u64>) -> (String, Vec<u8>) {
        // Clear pending queue on explicit attach so the caller doesn't receive duplicate bytes.
        self.pending_out.clear();
        if let Some(off) = known_offset
            && off >= self.ring_start_offset
            && off <= self.current_offset
        {
            let skip = (off - self.ring_start_offset) as usize;
            let delta = self.raw_ring.iter().skip(skip).copied().collect::<Vec<u8>>();
            return ("delta".to_owned(), delta);
        }
        ("vt_snapshot".to_owned(), self.vt.serialize_ansi_snapshot())
    }
}

type SshDeviceMap = HashMap<String, Vec<Arc<Mutex<SshSessionState>>>>;

#[derive(Default)]
pub struct SshFallbackSessionManager {
    sessions: Mutex<SshDeviceMap>,
    next_term_num: Mutex<u16>,
}

impl Drop for SshFallbackSessionManager {
    fn drop(&mut self) {
        self.close_all_sessions();
    }
}

impl SshFallbackSessionManager {
    pub fn new() -> Self {
        Self::default()
    }

    fn alloc_term_num(&self) -> u16 {
        let mut g = self.next_term_num.lock().unwrap_or_else(|e| e.into_inner());
        *g = g.wrapping_add(1);
        if *g == 0 {
            *g = 1;
        }
        *g
    }

    /// Tests TCP connect + SSH host-key TOFU verification + auth, then disconnects cleanly.
    pub async fn test_connection(
        &self,
        cfg: &DeviceSshFallbackConfig,
        accept_fp: Option<&str>,
    ) -> Result<SshTestConnectionResult, String> {
        let (handle, obs, rtt_ms) = connect_and_authenticate(cfg, accept_fp).await?;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "test complete", "en")
            .await;
        Ok(SshTestConnectionResult {
            ok: true,
            rtt_ms,
            host_key_fingerprint_sha256: obs.fingerprint_sha256,
            host_key_algorithm: obs.algorithm,
        })
    }

    /// Opens a new interactive SSH PTY shell session for `device_id`.
    /// Returns `(summary, term_num, hydrate_mode, payload, observed_host_key_fingerprint_sha256)`.
    pub async fn open_session(
        &self,
        device_id: &str,
        cfg: &DeviceSshFallbackConfig,
        custom_title: Option<String>,
        cols: u16,
        rows: u16,
        accept_fp: Option<&str>,
    ) -> Result<(RemoteTerminalSummary, u16, String, Vec<u8>, String), String> {
        let did = device_id.trim();
        let clamped_cols = cols.clamp(20, 400);
        let clamped_rows = rows.clamp(6, 200);

        {
            let g = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(list) = g.get(did) {
                let alive = list
                    .iter()
                    .filter(|s| s.lock().map(|st| !st.exited).unwrap_or(false))
                    .count();
                if alive >= MAX_SSH_SESSIONS_PER_DEVICE {
                    return Err(format!(
                        "SSH_SESSION_LIMIT: maximum {MAX_SSH_SESSIONS_PER_DEVICE} active SSH sessions reached"
                    ));
                }
            }
        }

        let (handle, obs, _rtt_ms) = connect_and_authenticate(cfg, accept_fp).await?;
        let mut channel = handle
            .channel_open_session()
            .await
            .map_err(|e| format!("SSH_CHANNEL_FAILED: {e}"))?;
        channel
            .request_pty(
                true,
                "xterm-256color",
                u32::from(clamped_cols),
                u32::from(clamped_rows),
                0,
                0,
                &[],
            )
            .await
            .map_err(|e| format!("SSH_PTY_FAILED: {e}"))?;
        channel
            .request_shell(true)
            .await
            .map_err(|e| format!("SSH_SHELL_FAILED: {e}"))?;

        if let Some(ref startup_cmd) = cfg.startup_command {
            let clean = startup_cmd.trim();
            if !clean.is_empty() {
                let cmd_line = format!("{clean}\n");
                let _ = channel.data(cmd_line.as_bytes()).await;
            }
        }

        let term_id = format!("ssh-{}", uuid::Uuid::new_v4().simple());
        let term_num = self.alloc_term_num();
        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<SshSessionCmd>();
        let host_label = format_ssh_target_addr(&cfg.host, cfg.port);

        let state = Arc::new(Mutex::new(SshSessionState {
            term_id: term_id.clone(),
            term_num,
            custom_title,
            host_label,
            username: cfg.username.trim().to_owned(),
            cols: clamped_cols,
            rows: clamped_rows,
            vt: VtScreenBuffer::new(clamped_cols, clamped_rows),
            raw_ring: VecDeque::with_capacity(64 * 1024),
            ring_start_offset: 0,
            current_offset: 0,
            pending_out: Vec::new(),
            exited: false,
            exit_code: None,
            exit_reason: None,
            created_at_ms: now_epoch_ms(),
            cmd_tx,
        }));

        let summary = state
            .lock()
            .map(|s| s.summary())
            .map_err(|_| "SSH session lock poisoned".to_owned())?;

        {
            let mut g = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            let list = g.entry(did.to_owned()).or_default();
            // Prune oldest exited tombstones
            let mut exited_count = list
                .iter()
                .filter(|s| s.lock().map(|st| st.exited).unwrap_or(false))
                .count();
            if exited_count >= MAX_SSH_EXITED_TOMBSTONES {
                list.retain(|s| {
                    let is_exited = s.lock().map(|st| st.exited).unwrap_or(false);
                    if is_exited && exited_count >= MAX_SSH_EXITED_TOMBSTONES {
                        exited_count -= 1;
                        false
                    } else {
                        true
                    }
                });
            }
            list.push(Arc::clone(&state));
        }

        let state_bg = Arc::clone(&state);
        tokio::spawn(async move {
            let mut exit_code: Option<i32> = None;
            let mut exit_reason = "closed".to_owned();
            loop {
                tokio::select! {
                    maybe_cmd = cmd_rx.recv() => {
                        match maybe_cmd {
                            Some(SshSessionCmd::Write(bytes)) => {
                                if !bytes.is_empty() && channel.data(&bytes[..]).await.is_err() {
                                    exit_reason = "write_failed".to_owned();
                                    break;
                                }
                            }
                            Some(SshSessionCmd::Resize { cols, rows, pixel_width, pixel_height }) => {
                                let _ = channel
                                    .window_change(
                                        u32::from(cols),
                                        u32::from(rows),
                                        u32::from(pixel_width),
                                        u32::from(pixel_height),
                                    )
                                    .await;
                            }
                            Some(SshSessionCmd::Signal(sig_name)) => {
                                match sig_name.as_str() {
                                    "sigint" | "int" | "ctrl_c" => {
                                        let _ = channel.data(&[0x03][..]).await;
                                        let _ = channel.signal(Sig::INT).await;
                                    }
                                    "sigtstp" | "tstp" | "ctrl_z" => {
                                        let _ = channel.data(&[0x1a][..]).await;
                                    }
                                    "eof" | "ctrl_d" => {
                                        let _ = channel.data(&[0x04][..]).await;
                                    }
                                    "quit" | "sigquit" => {
                                        let _ = channel.data(&[0x1c][..]).await;
                                        let _ = channel.signal(Sig::QUIT).await;
                                    }
                                    "sigterm" | "term" => {
                                        let _ = channel.signal(Sig::TERM).await;
                                    }
                                    "sigkill" | "kill" => {
                                        let _ = channel.signal(Sig::KILL).await;
                                    }
                                    "sighup" | "hup" => {
                                        let _ = channel.signal(Sig::HUP).await;
                                    }
                                    _ => {}
                                }
                            }
                            Some(SshSessionCmd::Close) | None => {
                                let _ = channel.eof().await;
                                let _ = channel.close().await;
                                exit_reason = "closed_by_user".to_owned();
                                break;
                            }
                        }
                    }
                    maybe_msg = channel.wait() => {
                        match maybe_msg {
                            Some(ChannelMsg::Data { data }) => {
                                if let Ok(mut st) = state_bg.lock() {
                                    st.append_output(&data);
                                }
                            }
                            Some(ChannelMsg::ExtendedData { data, .. }) => {
                                if let Ok(mut st) = state_bg.lock() {
                                    st.append_output(&data);
                                }
                            }
                            Some(ChannelMsg::ExitStatus { exit_status }) => {
                                exit_code = Some(exit_status as i32);
                            }
                            Some(ChannelMsg::ExitSignal { signal_name, .. }) => {
                                exit_reason = format!("signal:{signal_name:?}");
                            }
                            Some(ChannelMsg::Eof) => {}
                            Some(ChannelMsg::Close) | None => {
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
            if let Ok(mut st) = state_bg.lock() {
                st.exited = true;
                if st.exit_code.is_none() {
                    st.exit_code = if exit_reason == "closed_by_user" {
                        exit_code.or(Some(0))
                    } else {
                        exit_code
                    };
                }
                if st.exit_reason.is_none() {
                    st.exit_reason = Some(exit_reason);
                }
            }
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "session ended", "en")
                .await;
        });

        Ok((
            summary,
            term_num,
            "delta".to_owned(),
            Vec::new(),
            obs.fingerprint_sha256,
        ))
    }

    pub fn list_sessions(&self, device_id: &str) -> Vec<RemoteTerminalSummary> {
        let g = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        g.get(device_id.trim())
            .map(|list| {
                list.iter()
                    .filter_map(|s| s.lock().ok().map(|st| st.summary()))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn attach_session(
        &self,
        device_id: &str,
        term_id: &str,
        cols: u16,
        rows: u16,
        known_offset: Option<u64>,
    ) -> Result<(RemoteTerminalSummary, u16, String, Vec<u8>), String> {
        let session = self.find_by_id(device_id, term_id)?;
        let clamped_cols = cols.clamp(20, 400);
        let clamped_rows = rows.clamp(6, 200);
        let mut st = session
            .lock()
            .map_err(|_| "SSH session lock poisoned".to_owned())?;
        st.cols = clamped_cols;
        st.rows = clamped_rows;
        st.vt.resize(clamped_cols, clamped_rows);
        let _ = st.cmd_tx.send(SshSessionCmd::Resize {
            cols: clamped_cols,
            rows: clamped_rows,
            pixel_width: 0,
            pixel_height: 0,
        });
        let (mode, payload) = st.hydrate(known_offset);
        Ok((st.summary(), st.term_num, mode, payload))
    }

    pub fn rename_session(
        &self,
        device_id: &str,
        term_id: &str,
        custom_title: Option<String>,
    ) -> Result<Vec<RemoteTerminalSummary>, String> {
        let session = self.find_by_id(device_id, term_id)?;
        if let Ok(mut st) = session.lock() {
            st.custom_title = custom_title
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty());
        }
        Ok(self.list_sessions(device_id))
    }

    pub fn close_session(
        &self,
        device_id: &str,
        term_id: &str,
    ) -> Vec<RemoteTerminalSummary> {
        let did = device_id.trim();
        let removed = {
            let mut g = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(list) = g.get_mut(did) {
                list.iter()
                    .position(|s| s.lock().map(|st| st.term_id == term_id).unwrap_or(false))
                    .map(|pos| list.remove(pos))
            } else {
                None
            }
        };
        if let Some(sess) = removed
            && let Ok(st) = sess.lock()
        {
            let _ = st.cmd_tx.send(SshSessionCmd::Close);
        }
        self.list_sessions(did)
    }

    pub fn close_all_sessions(&self) {
        let drained: Vec<Arc<Mutex<SshSessionState>>> = {
            let mut g = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            g.drain().flat_map(|(_, list)| list).collect()
        };
        for sess in drained {
            if let Ok(st) = sess.lock() {
                let _ = st.cmd_tx.send(SshSessionCmd::Close);
            }
        }
    }

    pub fn write_input(&self, device_id: &str, term_num: u16, data: Vec<u8>) -> Result<(), String> {
        if data.is_empty() {
            return Ok(());
        }
        let sess = self.find_by_num(device_id, term_num)?;
        let st = sess
            .lock()
            .map_err(|_| "SSH session lock poisoned".to_owned())?;
        st.cmd_tx
            .send(SshSessionCmd::Write(data))
            .map_err(|_| "SSH session channel is closed".to_owned())
    }

    pub fn resize(
        &self,
        device_id: &str,
        term_num: u16,
        cols: u16,
        rows: u16,
        pixel_width: u16,
        pixel_height: u16,
    ) -> Result<(), String> {
        let clamped_cols = cols.clamp(20, 400);
        let clamped_rows = rows.clamp(6, 200);
        let sess = self.find_by_num(device_id, term_num)?;
        let mut st = sess
            .lock()
            .map_err(|_| "SSH session lock poisoned".to_owned())?;
        st.cols = clamped_cols;
        st.rows = clamped_rows;
        st.vt.resize(clamped_cols, clamped_rows);
        st.cmd_tx
            .send(SshSessionCmd::Resize {
                cols: clamped_cols,
                rows: clamped_rows,
                pixel_width,
                pixel_height,
            })
            .map_err(|_| "SSH session channel is closed".to_owned())
    }

    pub fn send_signal(&self, device_id: &str, term_num: u16, signal: &str) -> Result<(), String> {
        let clean = signal.trim().to_ascii_lowercase();
        let sess = self.find_by_num(device_id, term_num)?;
        let st = sess
            .lock()
            .map_err(|_| "SSH session lock poisoned".to_owned())?;
        st.cmd_tx
            .send(SshSessionCmd::Signal(clean))
            .map_err(|_| "SSH session channel is closed".to_owned())
    }

    #[allow(clippy::type_complexity)]
    pub fn drain_output(
        &self,
        device_id: &str,
        term_num: u16,
    ) -> (Vec<u8>, Option<u64>, Option<(Option<i32>, String)>) {
        let Ok(sess) = self.find_by_num(device_id, term_num) else {
            return (Vec::new(), None, None);
        };
        let Ok(mut st) = sess.lock() else {
            return (Vec::new(), None, None);
        };
        let bytes = std::mem::take(&mut st.pending_out);
        let offset = Some(st.current_offset);
        let exit_info = if st.exited {
            Some((
                st.exit_code,
                st.exit_reason.clone().unwrap_or_else(|| "exited".to_owned()),
            ))
        } else {
            None
        };
        (bytes, offset, exit_info)
    }

    fn find_by_id(
        &self,
        device_id: &str,
        term_id: &str,
    ) -> Result<Arc<Mutex<SshSessionState>>, String> {
        let g = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        g.get(device_id.trim())
            .and_then(|list| {
                list.iter()
                    .find(|s| s.lock().map(|st| st.term_id == term_id).unwrap_or(false))
                    .cloned()
            })
            .ok_or_else(|| format!("SSH session '{term_id}' not found"))
    }

    fn find_by_num(
        &self,
        device_id: &str,
        term_num: u16,
    ) -> Result<Arc<Mutex<SshSessionState>>, String> {
        let g = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        g.get(device_id.trim())
            .and_then(|list| {
                list.iter()
                    .find(|s| s.lock().map(|st| st.term_num == term_num).unwrap_or(false))
                    .cloned()
            })
            .ok_or_else(|| format!("SSH session #{term_num} not found"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tofu_host_key_policy_enforces_pinning_and_mismatch_errors() {
        let err_untrusted = evaluate_host_key_policy(None, None, "SHA256:abc", "ssh-ed25519")
            .unwrap_err();
        assert_eq!(
            err_untrusted,
            "SSH_HOST_KEY_UNTRUSTED|fingerprint=SHA256:abc|algo=ssh-ed25519"
        );

        assert!(evaluate_host_key_policy(None, Some("SHA256:abc"), "SHA256:abc", "ssh-ed25519").is_ok());
        assert!(evaluate_host_key_policy(Some("SHA256:abc"), None, "SHA256:abc", "ssh-ed25519").is_ok());

        let err_changed =
            evaluate_host_key_policy(Some("SHA256:old"), None, "SHA256:new", "ssh-ed25519")
                .unwrap_err();
        assert_eq!(
            err_changed,
            "SSH_HOST_KEY_CHANGED|expected=SHA256:old|actual=SHA256:new|algo=ssh-ed25519"
        );

        // Explicit user approval of the new fingerprint allows replacing a rotated host key
        assert!(
            evaluate_host_key_policy(Some("SHA256:old"), Some("SHA256:new"), "SHA256:new", "ssh-ed25519")
                .is_ok()
        );
    }

    #[test]
    fn format_ssh_target_addr_handles_ipv4_hostname_and_ipv6() {
        assert_eq!(format_ssh_target_addr("192.168.1.5", 22), "192.168.1.5:22");
        assert_eq!(format_ssh_target_addr("box.example.com", 2222), "box.example.com:2222");
        assert_eq!(format_ssh_target_addr("::1", 22), "[::1]:22");
        assert_eq!(format_ssh_target_addr("[::1]", 2222), "[::1]:2222");
    }

    #[test]
    fn session_state_delta_and_vt_snapshot_hydration() {
        let (tx, _rx) = mpsc::unbounded_channel();
        let mut st = SshSessionState {
            term_id: "ssh-1".into(),
            term_num: 1,
            custom_title: Some("Prod SSH".into()),
            host_label: "10.0.0.1:22".into(),
            username: "ops".into(),
            cols: 80,
            rows: 24,
            vt: VtScreenBuffer::new(80, 24),
            raw_ring: VecDeque::new(),
            ring_start_offset: 0,
            current_offset: 0,
            pending_out: Vec::new(),
            exited: false,
            exit_code: None,
            exit_reason: None,
            created_at_ms: 1,
            cmd_tx: tx,
        };
        st.append_output(b"hello ");
        st.append_output(b"world");
        let (mode, delta) = st.hydrate(Some(6));
        assert_eq!(mode, "delta");
        assert_eq!(delta, b"world");
        assert!(st.pending_out.is_empty());

        let (mode2, snap) = st.hydrate(None);
        assert_eq!(mode2, "vt_snapshot");
        assert!(String::from_utf8_lossy(&snap).contains("hello world"));
    }

    #[test]
    fn append_output_caps_pending_out_for_oversized_chunks() {
        let (tx, _rx) = mpsc::unbounded_channel();
        let mut st = SshSessionState {
            term_id: "ssh-cap".into(),
            term_num: 2,
            custom_title: None,
            host_label: "[::1]:22".into(),
            username: "ops".into(),
            cols: 80,
            rows: 24,
            vt: VtScreenBuffer::new(80, 24),
            raw_ring: VecDeque::new(),
            ring_start_offset: 0,
            current_offset: 0,
            pending_out: Vec::new(),
            exited: false,
            exit_code: None,
            exit_reason: None,
            created_at_ms: 1,
            cmd_tx: tx,
        };
        st.append_output(b"prefix");
        let mut big = vec![b'A'; 600 * 1024];
        big.extend_from_slice(b"TAIL");
        st.append_output(&big);
        assert_eq!(st.pending_out.len(), 512 * 1024);
        assert!(st.pending_out.ends_with(b"TAIL"));
    }
}
