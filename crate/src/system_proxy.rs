//! Live OS HTTP System Proxy resolver (Env Vars -> Windows Registry -> macOS/iOS CFNetwork)
//! with short TTL caching, Windows per-protocol `ProxyServer` parsing, `ProxyOverride` / `NO_PROXY`
//! bypass matching, and WAN HTTP `CONNECT` proxy resolution.
//!
//! Why this exists:
//! - Workspace `reqwest` builds without the `"system-proxy"` feature (which only snapshots proxy
//!   settings once at client construction and fails to parse Windows per-protocol `http=...;https=...`
//!   registry entries).
//! - Attaching `reqwest::Proxy::custom(resolve_http_proxy_for_url)` evaluates this 2-second cached
//!   resolver dynamically on every request so toggling Clash/Mihomo/v2rayN/Surge System Proxy takes
//!   effect immediately without restarting the app.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const CACHE_TTL: Duration = Duration::from_secs(2);

static PROXY_CACHE: OnceLock<Mutex<Option<(Instant, OsHttpProxyConfig)>>> = OnceLock::new();
static USER_PROXY_OVERRIDE: OnceLock<RwLock<NetworkProxySettings>> = OnceLock::new();

fn default_true() -> bool {
    true
}

/// User-configurable in-app network proxy mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum NetworkProxyMode {
    #[default]
    System,
    Custom,
    Direct,
}

/// In-app network proxy settings persisted at `<data_dir>/network_proxy.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProxySettings {
    #[serde(default)]
    pub mode: NetworkProxyMode,
    #[serde(default)]
    pub custom_url: String,
    #[serde(default = "default_true")]
    pub control_plane_only: bool,
    #[serde(default)]
    pub bypass_hosts: String,
}

impl Default for NetworkProxySettings {
    fn default() -> Self {
        Self {
            mode: NetworkProxyMode::System,
            custom_url: String::new(),
            control_plane_only: true,
            bypass_hosts: String::new(),
        }
    }
}

fn user_proxy_lock() -> &'static RwLock<NetworkProxySettings> {
    USER_PROXY_OVERRIDE.get_or_init(|| RwLock::new(NetworkProxySettings::default()))
}

/// Applies process-global user network proxy settings and invalidates the OS proxy cache.
pub fn set_user_proxy_override(settings: NetworkProxySettings) {
    if let Ok(mut guard) = user_proxy_lock().write() {
        *guard = settings;
    }
    invalidate_cache();
}

/// Returns a snapshot of the current process-global user network proxy settings.
pub fn current_user_proxy_settings() -> NetworkProxySettings {
    user_proxy_lock()
        .read()
        .map(|g| g.clone())
        .unwrap_or_default()
}

/// Reads the raw OS/environment HTTP proxy configuration, ignoring any in-app user override.
/// Used by Settings UI to show the detected system proxy.
pub fn detect_os_http_proxy_snapshot() -> OsHttpProxyConfig {
    detect_os_http_proxy()
}

/// Redacts embedded proxy credentials (`user:pass@` / `user@`) with `***@` so passwords never
/// leak to logs, UI status badges, or error messages.
pub fn redact_proxy_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains("://")
        && let Ok(parsed) = reqwest::Url::parse(trimmed)
    {
        if !parsed.username().is_empty() || parsed.password().is_some() {
            let scheme = parsed.scheme();
            let host = parsed.host_str().unwrap_or("");
            let port_part = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
            let path = parsed.path();
            let path_part = if path.is_empty() || path == "/" {
                ""
            } else {
                path
            };
            return format!("{scheme}://***@{host}{port_part}{path_part}");
        }
        return trimmed.trim_end_matches('/').to_owned();
    }
    if let Some((scheme, rest)) = trimmed.split_once("://") {
        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        let suffix = &rest[authority_end..];
        if let Some((_, host_part)) = authority.rsplit_once('@') {
            return format!("{scheme}://***@{host_part}{suffix}");
        }
        return trimmed.to_owned();
    }
    if let Some((_, host_part)) = trimmed.rsplit_once('@') {
        return format!("***@{host_part}");
    }
    trimmed.to_owned()
}

/// Validates and normalizes a user-supplied custom HTTP/HTTPS proxy URL.
///
/// Accepts `http://host:port`, `https://host:port`, optional `user:pass@` auth, or bare
/// `host:port` (normalized to `http://host:port`). Rejects empty values, SOCKS schemes, and
/// malformed endpoints with a clear actionable error (never echoing credentials).
pub fn validate_custom_proxy_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Proxy URL cannot be empty (example: http://127.0.0.1:7890)".into());
    }
    if trimmed
        .bytes()
        .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return Err("Proxy URL must not contain spaces or control characters".into());
    }
    if let Some((scheme, _)) = trimmed.split_once("://") {
        let lower = scheme.trim().to_ascii_lowercase();
        if lower.starts_with("socks") {
            return Err(format!(
                "Unsupported proxy scheme '{lower}://': please use an HTTP/HTTPS proxy or mixed port (e.g. http://127.0.0.1:7890)"
            ));
        }
        if lower != "http" && lower != "https" {
            return Err(format!(
                "Unsupported proxy scheme '{lower}://': only http:// and https:// proxies are supported"
            ));
        }
    }
    let normalized = normalize_http_proxy_url(trimmed).ok_or_else(|| {
        "Invalid proxy URL: use http://host:port or host:port (example: http://127.0.0.1:7890)"
            .to_owned()
    })?;
    let parsed = reqwest::Url::parse(&normalized).map_err(|_| {
        "Invalid proxy URL: use http://host:port or host:port (example: http://127.0.0.1:7890)"
            .to_owned()
    })?;
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err(
            "Invalid proxy URL: missing proxy hostname or IP (example: http://127.0.0.1:7890)"
                .into(),
        );
    }
    Ok(normalized)
}

/// Returns `true` when `path` (with any `?query` stripped) is a control-plane signaling WebSocket
/// endpoint (`/v1/signal` or `/v1/self-hosted/signal`).
pub fn is_control_plane_ws_path(path: &str) -> bool {
    let clean = path
        .trim()
        .split('?')
        .next()
        .unwrap_or("")
        .trim_end_matches('/');
    clean == "/v1/signal" || clean == "/v1/self-hosted/signal"
}

fn parse_user_bypass_hosts(raw: &str) -> (Vec<String>, bool) {
    parse_bypass_list(raw, &[',', ';', '\n', '\r'])
}

fn merge_bypass_rules(base: &mut OsHttpProxyConfig, extra_raw: &str) {
    let (extra_rules, extra_local) = parse_user_bypass_hosts(extra_raw);
    if extra_local {
        base.bypass_local = true;
    }
    for rule in extra_rules {
        if !base.bypass_rules.contains(&rule) {
            base.bypass_rules.push(rule);
        }
    }
}

/// Builds an effective [`OsHttpProxyConfig`] from explicit [`NetworkProxySettings`] without
/// mutating process-global state (used both by effective proxy resolution and one-shot
/// `test_network_proxy` checks).
pub fn build_http_proxy_config_from_settings(
    settings: &NetworkProxySettings,
) -> Result<OsHttpProxyConfig, String> {
    build_http_proxy_config_from_settings_with_os(settings, detect_os_http_proxy)
}

fn build_http_proxy_config_from_settings_with_os<F>(
    settings: &NetworkProxySettings,
    os_detector: F,
) -> Result<OsHttpProxyConfig, String>
where
    F: FnOnce() -> OsHttpProxyConfig,
{
    match settings.mode {
        NetworkProxyMode::Direct => Ok(OsHttpProxyConfig::default()),
        NetworkProxyMode::Custom => {
            let normalized = validate_custom_proxy_url(&settings.custom_url)?;
            let (bypass_rules, _) = parse_user_bypass_hosts(&settings.bypass_hosts);
            Ok(OsHttpProxyConfig {
                http_proxy: Some(normalized.clone()),
                https_proxy: Some(normalized),
                bypass_rules,
                bypass_local: true,
            })
        }
        NetworkProxyMode::System => {
            let mut cfg = os_detector();
            if !cfg.is_empty() && !settings.bypass_hosts.trim().is_empty() {
                merge_bypass_rules(&mut cfg, &settings.bypass_hosts);
            }
            Ok(cfg)
        }
    }
}

/// Normalized OS HTTP/HTTPS proxy configuration.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OsHttpProxyConfig {
    pub http_proxy: Option<String>,
    pub https_proxy: Option<String>,
    pub bypass_rules: Vec<String>,
    pub bypass_local: bool,
}

impl OsHttpProxyConfig {
    /// Returns `true` when neither an HTTP nor HTTPS proxy is active.
    pub fn is_empty(&self) -> bool {
        self.http_proxy.is_none() && self.https_proxy.is_none()
    }

    /// Returns `true` when `host` must bypass the OS HTTP proxy and connect directly.
    ///
    /// Loopback addresses (`localhost`, `127.0.0.0/8`, `::1`, `::ffff:127.x.x.x`) are ALWAYS
    /// bypassed regardless of OS bypass rules.
    pub fn should_bypass(&self, host: &str) -> bool {
        let clean = normalize_host_for_match(host);
        if clean.is_empty() {
            return true;
        }

        // Loopback is ALWAYS bypassed.
        if is_loopback_host(&clean) {
            return true;
        }

        let parsed_ip = clean.parse::<IpAddr>().ok();

        if self.bypass_local {
            // Single-label hostnames (no dot and not an IPv6 literal) are local intranet names.
            if parsed_ip.is_none() && !clean.contains('.') {
                return true;
            }
            if let Some(ip) = parsed_ip
                && is_private_or_local_ip(ip)
            {
                return true;
            }
        }

        for raw_rule in &self.bypass_rules {
            if matches_bypass_rule(&clean, parsed_ip, raw_rule) {
                return true;
            }
        }

        false
    }
}

/// Clears the 2-second OS proxy cache so the next lookup immediately re-reads environment
/// variables and OS proxy settings (e.g. after a connect/timeout failure or network switch).
pub fn invalidate_cache() {
    if let Some(lock) = PROXY_CACHE.get()
        && let Ok(mut guard) = lock.lock()
    {
        *guard = None;
    }
}

fn cached_os_http_proxy() -> OsHttpProxyConfig {
    let lock = PROXY_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock()
        && let Some((ts, ref cfg)) = *guard
        && ts.elapsed() < CACHE_TTL
    {
        return cfg.clone();
    }

    let fresh = detect_os_http_proxy();
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((Instant::now(), fresh.clone()));
    }
    fresh
}

/// Returns the currently effective HTTP proxy configuration (applying any in-app user override in
/// `System` / `Custom` / `Direct` mode, with a 2-second TTL cache for OS reads).
pub fn current_os_http_proxy() -> OsHttpProxyConfig {
    let settings = current_user_proxy_settings();
    build_http_proxy_config_from_settings_with_os(&settings, cached_os_http_proxy)
        .unwrap_or_default()
}

/// Returns `true` when an active OS or environment HTTP/HTTPS proxy is configured.
pub fn has_active_os_http_proxy() -> bool {
    !current_os_http_proxy().is_empty()
}

/// Dynamic proxy resolver for `reqwest::Proxy::custom(...)`.
pub fn resolve_http_proxy_for_url(url: &reqwest::Url) -> Option<reqwest::Url> {
    let cfg = current_os_http_proxy();
    resolve_http_proxy_for_url_with_config(&cfg, url)
}

/// Pure helper that resolves a `reqwest::Url` proxy from an explicit [`OsHttpProxyConfig`].
pub fn resolve_http_proxy_for_url_with_config(
    cfg: &OsHttpProxyConfig,
    url: &reqwest::Url,
) -> Option<reqwest::Url> {
    if cfg.is_empty() {
        return None;
    }
    let scheme = url.scheme();
    let proxy_raw = if scheme.eq_ignore_ascii_case("https") {
        cfg.https_proxy.as_deref()?
    } else if scheme.eq_ignore_ascii_case("http") {
        cfg.http_proxy.as_deref()?
    } else {
        return None;
    };
    let host = url.host_str()?;
    if cfg.should_bypass(host) {
        return None;
    }
    reqwest::Url::parse(proxy_raw).ok()
}

/// Resolves an HTTP `CONNECT` proxy `(proxy_host, proxy_port, optional_basic_auth_header)` for
/// WAN WebSocket tunneling (`ws.rs`).
///
/// NEVER returns a proxy for loopback, single-label intranet hosts, or LAN/private IPs.
pub fn resolve_connect_proxy_for_host(
    host: &str,
    port: u16,
    is_tls: bool,
) -> Option<(String, u16, Option<String>)> {
    let cfg = current_os_http_proxy();
    resolve_connect_proxy_for_host_with_config(&cfg, host, port, is_tls)
}

/// Resolves an HTTP `CONNECT` proxy for WebSocket connections while honoring
/// `NetworkProxySettings::control_plane_only`.
///
/// When `control_plane_only` is `true` and `is_control_plane` is `false` (e.g. data-plane
/// `/v1/relay/{sid}` or direct KRP streams), returns `None` so media streams stay direct.
pub fn resolve_connect_proxy_for_ws(
    host: &str,
    port: u16,
    is_tls: bool,
    is_control_plane: bool,
) -> Option<(String, u16, Option<String>)> {
    let settings = current_user_proxy_settings();
    resolve_connect_proxy_for_ws_with_settings(
        &settings,
        cached_os_http_proxy,
        host,
        port,
        is_tls,
        is_control_plane,
    )
}

fn resolve_connect_proxy_for_ws_with_settings<F>(
    settings: &NetworkProxySettings,
    os_detector: F,
    host: &str,
    port: u16,
    is_tls: bool,
    is_control_plane: bool,
) -> Option<(String, u16, Option<String>)>
where
    F: FnOnce() -> OsHttpProxyConfig,
{
    if settings.control_plane_only && !is_control_plane {
        return None;
    }
    let cfg = build_http_proxy_config_from_settings_with_os(settings, os_detector).ok()?;
    resolve_connect_proxy_for_host_with_config(&cfg, host, port, is_tls)
}

/// Pure helper that resolves an HTTP `CONNECT` proxy from an explicit [`OsHttpProxyConfig`].
pub fn resolve_connect_proxy_for_host_with_config(
    cfg: &OsHttpProxyConfig,
    host: &str,
    port: u16,
    is_tls: bool,
) -> Option<(String, u16, Option<String>)> {
    if port == 0 || cfg.is_empty() {
        return None;
    }
    let clean_host = normalize_host_for_match(host);
    if clean_host.is_empty() || is_loopback_or_lan_host(&clean_host) {
        return None;
    }
    if cfg.should_bypass(&clean_host) {
        return None;
    }

    let proxy_raw = if is_tls {
        cfg.https_proxy.as_deref().or(cfg.http_proxy.as_deref())?
    } else {
        cfg.http_proxy.as_deref().or(cfg.https_proxy.as_deref())?
    };

    let parsed = reqwest::Url::parse(proxy_raw).ok()?;
    // Raw TCP `HTTP/1.1 CONNECT` tunneling requires a plaintext HTTP proxy endpoint.
    if !parsed.scheme().eq_ignore_ascii_case("http") {
        return None;
    }
    let proxy_host = parsed
        .host_str()?
        .trim_matches(['[', ']'])
        .to_owned();
    if proxy_host.is_empty() {
        return None;
    }
    let proxy_port = parsed.port_or_known_default().unwrap_or(80);
    let auth_header = build_proxy_basic_auth_header(&parsed);
    Some((proxy_host, proxy_port, auth_header))
}

/// Parses Windows Registry `Internet Settings\ProxyServer` values.
///
/// Supports both single-host syntax (`127.0.0.1:7890`, `http://127.0.0.1:7890`) and semicolon-
/// separated per-protocol syntax (`http=127.0.0.1:10809;https=127.0.0.1:10809;socks=127.0.0.1:10808`).
/// Non-HTTP protocols (`socks=`, `ftp=`) are ignored because `reqwest` and HTTP `CONNECT` only
/// speak HTTP proxies.
pub fn parse_windows_proxy_server(raw: &str) -> (Option<String>, Option<String>) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (None, None);
    }

    if trimmed.contains('=') {
        let mut http_proxy: Option<String> = None;
        let mut https_proxy: Option<String> = None;
        for part in trimmed.split([';', ' ', '\t']) {
            let entry = part.trim();
            if entry.is_empty() {
                continue;
            }
            if let Some((proto, addr)) = entry.split_once('=') {
                let scheme = proto.trim().to_ascii_lowercase();
                match scheme.as_str() {
                    "http" => {
                        if let Some(norm) = normalize_http_proxy_url(addr) {
                            http_proxy = Some(norm);
                        }
                    }
                    "https" => {
                        if let Some(norm) = normalize_http_proxy_url(addr) {
                            https_proxy = Some(norm);
                        }
                    }
                    _ => {}
                }
            }
        }
        return (http_proxy, https_proxy);
    }

    let normalized = normalize_http_proxy_url(trimmed);
    (normalized.clone(), normalized)
}

/// Parses Windows Registry `Internet Settings\ProxyOverride` values (semicolon-separated rules
/// plus `<local>`).
pub fn parse_windows_proxy_override(raw: &str) -> (Vec<String>, bool) {
    parse_bypass_list(raw, &[';', ','])
}

/// Parses standard `NO_PROXY` / `no_proxy` environment variable lists.
pub fn parse_no_proxy_list(raw: &str) -> (Vec<String>, bool) {
    parse_bypass_list(raw, &[',', ';'])
}

fn parse_bypass_list(raw: &str, seps: &[char]) -> (Vec<String>, bool) {
    let mut rules = Vec::new();
    let mut bypass_local = false;
    for part in raw.split(seps) {
        let tok = part.trim();
        if tok.is_empty() {
            continue;
        }
        if tok.eq_ignore_ascii_case("<local>") {
            bypass_local = true;
        } else {
            let lower = tok.to_ascii_lowercase();
            if !rules.contains(&lower) {
                rules.push(lower);
            }
        }
    }
    (rules, bypass_local)
}

/// Normalizes a proxy endpoint into an `http://` or `https://` URL accepted by `reqwest`.
/// Returns `None` for non-HTTP schemes (`socks5://`, `socks4://`, `ftp://`, etc.) or malformed inputs.
pub fn normalize_http_proxy_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate = if let Some((scheme, _)) = trimmed.split_once("://") {
        let lower_scheme = scheme.trim().to_ascii_lowercase();
        if lower_scheme != "http" && lower_scheme != "https" {
            return None;
        }
        trimmed.to_owned()
    } else {
        // Bare `host:port` (or `[::1]:7890` / `user:pass@host:port`): require an explicit port.
        let with_scheme = format!("http://{trimmed}");
        let parsed = reqwest::Url::parse(&with_scheme).ok()?;
        parsed.host_str()?;
        parsed.port()?;
        return Some(parsed.as_str().trim_end_matches('/').to_owned());
    };

    let parsed = reqwest::Url::parse(&candidate).ok()?;
    parsed.host_str()?;
    Some(parsed.as_str().trim_end_matches('/').to_owned())
}

fn detect_os_http_proxy() -> OsHttpProxyConfig {
    // Priority 1: Standard environment variables.
    if let Some(env_cfg) = detect_from_env_lookup(|k| std::env::var(k).ok()) {
        return env_cfg;
    }

    // Priority 2: Windows Registry `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`.
    #[cfg(target_os = "windows")]
    if let Some(win_cfg) = read_windows_registry_proxy() {
        return win_cfg;
    }

    // Priority 3: macOS / iOS CFNetwork system proxy settings.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    if let Some(apple_cfg) = read_apple_cfnetwork_proxy() {
        return apple_cfg;
    }

    OsHttpProxyConfig::default()
}

fn detect_from_env_lookup<F>(lookup: F) -> Option<OsHttpProxyConfig>
where
    F: Fn(&str) -> Option<String>,
{
    let first = |keys: &[&str]| -> Option<String> {
        keys.iter()
            .find_map(|k| lookup(k).filter(|v| !v.trim().is_empty()))
    };

    let env_all = first(&["ALL_PROXY", "all_proxy"]).and_then(|v| normalize_http_proxy_url(&v));
    let env_http = first(&["HTTP_PROXY", "http_proxy"])
        .and_then(|v| normalize_http_proxy_url(&v))
        .or_else(|| env_all.clone());
    let env_https = first(&["HTTPS_PROXY", "https_proxy"])
        .and_then(|v| normalize_http_proxy_url(&v))
        .or(env_all);

    if env_http.is_none() && env_https.is_none() {
        return None;
    }

    let (bypass_rules, bypass_local) = first(&["NO_PROXY", "no_proxy"])
        .map(|raw| parse_no_proxy_list(&raw))
        .unwrap_or_default();

    Some(OsHttpProxyConfig {
        http_proxy: env_http,
        https_proxy: env_https,
        bypass_rules,
        bypass_local,
    })
}

fn normalize_host_for_match(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_brackets = if let Some(rest) = trimmed.strip_prefix('[') {
        rest.split(']').next().unwrap_or(trimmed)
    } else if trimmed.matches(':').count() == 1 {
        trimmed.split(':').next().unwrap_or(trimmed)
    } else {
        trimmed
    };
    without_brackets
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

fn is_loopback_host(clean_host: &str) -> bool {
    if clean_host == "localhost" || clean_host.ends_with(".localhost") {
        return true;
    }
    if let Ok(ip) = clean_host.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_loopback(),
            IpAddr::V6(v6) => {
                v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
            }
        };
    }
    false
}

fn is_private_or_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified()
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
                || v6.is_unspecified()
                || v6.to_ipv4_mapped().is_some_and(|v4| {
                    v4.is_loopback()
                        || v4.is_private()
                        || v4.is_link_local()
                        || v4.is_unspecified()
                })
        }
    }
}

fn is_loopback_or_lan_host(clean_host: &str) -> bool {
    if is_loopback_host(clean_host) || clean_host.ends_with(".local") {
        return true;
    }
    if let Ok(ip) = clean_host.parse::<IpAddr>() {
        return is_private_or_local_ip(ip);
    }
    // Single-label hostnames (no dot and not an IPv6 literal) are local/LAN names.
    !clean_host.contains('.') && !clean_host.contains(':')
}

fn matches_bypass_rule(clean_host: &str, parsed_ip: Option<IpAddr>, raw_rule: &str) -> bool {
    let mut rule = raw_rule.trim().to_ascii_lowercase();
    if rule.is_empty() || rule == "<local>" {
        return false;
    }
    if rule == "*" {
        return true;
    }
    if let Some((_, after_scheme)) = rule.split_once("://") {
        rule = after_scheme
            .split('/')
            .next()
            .unwrap_or(after_scheme)
            .to_owned();
    }

    // CIDR match (e.g. `10.0.0.0/8`, `192.168.0.0/16`, `169.254/16`, `fc00::/7`).
    if rule.contains('/') {
        return parsed_ip.is_some_and(|ip| matches_cidr(ip, &rule));
    }

    let rule_host = normalize_host_for_match(&rule);
    if rule_host.is_empty() {
        return false;
    }

    if rule_host.contains('*') {
        return wildcard_match(&rule_host, clean_host);
    }

    if let Some(suffix) = rule_host.strip_prefix('.') {
        return clean_host == suffix || clean_host.ends_with(&rule_host);
    }

    clean_host == rule_host
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p = pattern.as_bytes();
    let t = text.as_bytes();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0usize;

    while ti < t.len() {
        if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_pi = Some(pi);
            pi += 1;
            star_ti = ti;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

fn matches_cidr(ip: IpAddr, rule: &str) -> bool {
    let Some((net_str, prefix_str)) = rule.split_once('/') else {
        return false;
    };
    let Ok(prefix_len) = prefix_str.trim().parse::<u8>() else {
        return false;
    };
    match ip {
        IpAddr::V4(ip_v4) => {
            if prefix_len > 32 {
                return false;
            }
            let Some(net_v4) = parse_ipv4_prefix_addr(net_str.trim()) else {
                return false;
            };
            let mask = if prefix_len == 0 {
                0u32
            } else {
                u32::MAX << (32 - prefix_len)
            };
            (u32::from(ip_v4) & mask) == (u32::from(net_v4) & mask)
        }
        IpAddr::V6(ip_v6) => {
            if prefix_len > 128 {
                return false;
            }
            let Ok(net_v6) = net_str.trim().parse::<Ipv6Addr>() else {
                return false;
            };
            let mask = if prefix_len == 0 {
                0u128
            } else {
                u128::MAX << (128 - prefix_len)
            };
            (u128::from(ip_v6) & mask) == (u128::from(net_v6) & mask)
        }
    }
}

fn parse_ipv4_prefix_addr(raw: &str) -> Option<Ipv4Addr> {
    if let Ok(full) = raw.parse::<Ipv4Addr>() {
        return Some(full);
    }
    // Support macOS CFNetwork shorthand CIDRs like `169.254/16` or `10/8`.
    let mut octets = [0u8; 4];
    let mut count = 0usize;
    for part in raw.split('.') {
        if count >= 4 || part.is_empty() {
            return None;
        }
        octets[count] = part.parse::<u8>().ok()?;
        count += 1;
    }
    (count > 0).then_some(Ipv4Addr::from(octets))
}

fn build_proxy_basic_auth_header(parsed: &reqwest::Url) -> Option<String> {
    if parsed.username().is_empty() && parsed.password().is_none() {
        return None;
    }
    let user = percent_decode_str(parsed.username());
    let pass = percent_decode_str(parsed.password().unwrap_or(""));
    let creds = format!("{user}:{pass}");
    let encoded = crate::ws::base64_encode(creds.as_bytes());
    Some(format!("Basic {encoded}"))
}

fn percent_decode_str(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
fn read_windows_registry_proxy() -> Option<OsHttpProxyConfig> {
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_READ, REG_DWORD, REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE,
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW,
    };
    use windows::core::PCWSTR;

    struct OwnedHkey(HKEY);

    impl Drop for OwnedHkey {
        fn drop(&mut self) {
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }

    fn to_wide_nul(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn query_dword(hkey: HKEY, name: &str) -> Option<u32> {
        let name_w = to_wide_nul(name);
        let mut val_type = REG_VALUE_TYPE(0);
        let mut buf = [0u8; 4];
        let mut byte_len: u32 = 4;
        let rc = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut val_type),
                Some(buf.as_mut_ptr()),
                Some(&mut byte_len),
            )
        };
        if rc != ERROR_SUCCESS || val_type != REG_DWORD || byte_len != 4 {
            return None;
        }
        Some(u32::from_le_bytes(buf))
    }

    fn query_string(hkey: HKEY, name: &str) -> Option<String> {
        let name_w = to_wide_nul(name);
        let mut val_type = REG_VALUE_TYPE(0);
        let mut byte_len: u32 = 0;
        let rc = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut val_type),
                None,
                Some(&mut byte_len),
            )
        };
        if rc != ERROR_SUCCESS
            || (val_type != REG_SZ && val_type != REG_EXPAND_SZ)
            || byte_len == 0
            || byte_len > 64 * 1024
        {
            return None;
        }

        let mut buf = vec![0u8; byte_len as usize];
        let rc2 = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut val_type),
                Some(buf.as_mut_ptr()),
                Some(&mut byte_len),
            )
        };
        if rc2 != ERROR_SUCCESS {
            return None;
        }
        let valid_len = (byte_len as usize).min(buf.len());
        let mut wide: Vec<u16> = buf[..valid_len]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        while wide.last() == Some(&0) {
            wide.pop();
        }
        Some(String::from_utf16_lossy(&wide))
    }

    let subkey_w = to_wide_nul(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let mut raw_hkey = HKEY::default();
    let open_rc = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_w.as_ptr()),
            None,
            KEY_READ,
            &mut raw_hkey,
        )
    };
    if open_rc != ERROR_SUCCESS {
        return None;
    }
    let hkey = OwnedHkey(raw_hkey);

    if query_dword(hkey.0, "ProxyEnable").unwrap_or(0) == 0 {
        return None;
    }

    let proxy_server = query_string(hkey.0, "ProxyServer")?;
    let (http_proxy, https_proxy) = parse_windows_proxy_server(&proxy_server);
    if http_proxy.is_none() && https_proxy.is_none() {
        return None;
    }

    let (bypass_rules, bypass_local) = query_string(hkey.0, "ProxyOverride")
        .map(|raw| parse_windows_proxy_override(&raw))
        .unwrap_or_default();

    Some(OsHttpProxyConfig {
        http_proxy,
        https_proxy,
        bypass_rules,
        bypass_local,
    })
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn read_apple_cfnetwork_proxy() -> Option<OsHttpProxyConfig> {
    use std::ffi::{CStr, c_void};

    type CFTypeRef = *const c_void;
    type CFDictionaryRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFArrayRef = *const c_void;
    type CFIndex = isize;
    type CFTypeID = usize;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_CF_NUMBER_SINT64_TYPE: CFIndex = 4;

    #[link(name = "CFNetwork", kind = "framework")]
    unsafe extern "C" {
        fn CFNetworkCopySystemProxySettings() -> CFDictionaryRef;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: CFTypeRef);
        fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
        fn CFDictionaryGetTypeID() -> CFTypeID;
        fn CFDictionaryGetValue(the_dict: CFDictionaryRef, key: *const c_void) -> *const c_void;
        fn CFStringGetTypeID() -> CFTypeID;
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const libc::c_char,
            encoding: u32,
        ) -> CFStringRef;
        fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut libc::c_char,
            buffer_size: CFIndex,
            encoding: u32,
        ) -> u8;
        fn CFNumberGetTypeID() -> CFTypeID;
        fn CFNumberGetValue(
            number: CFTypeRef,
            the_type: CFIndex,
            value_ptr: *mut c_void,
        ) -> u8;
        fn CFBooleanGetTypeID() -> CFTypeID;
        fn CFBooleanGetValue(boolean: CFTypeRef) -> u8;
        fn CFArrayGetTypeID() -> CFTypeID;
        fn CFArrayGetCount(the_array: CFArrayRef) -> CFIndex;
        fn CFArrayGetValueAtIndex(the_array: CFArrayRef, idx: CFIndex) -> *const c_void;
    }

    struct OwnedCfRef(CFTypeRef);

    impl Drop for OwnedCfRef {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CFRelease(self.0);
                }
            }
        }
    }

    unsafe fn create_cf_key(c_str: &CStr) -> Option<OwnedCfRef> {
        let ptr = unsafe {
            CFStringCreateWithCString(std::ptr::null(), c_str.as_ptr(), K_CF_STRING_ENCODING_UTF8)
        };
        (!ptr.is_null()).then_some(OwnedCfRef(ptr))
    }

    unsafe fn cf_value_to_string(val: CFTypeRef) -> Option<String> {
        if val.is_null() || unsafe { CFGetTypeID(val) != CFStringGetTypeID() } {
            return None;
        }
        let mut buf = [0 as libc::c_char; 512];
        let ok = unsafe {
            CFStringGetCString(
                val,
                buf.as_mut_ptr(),
                buf.len() as CFIndex,
                K_CF_STRING_ENCODING_UTF8,
            )
        };
        if ok == 0 {
            return None;
        }
        let s = unsafe { CStr::from_ptr(buf.as_ptr()) }
            .to_string_lossy()
            .trim()
            .to_owned();
        (!s.is_empty()).then_some(s)
    }

    unsafe fn cf_value_to_i64(val: CFTypeRef) -> Option<i64> {
        if val.is_null() {
            return None;
        }
        let tid = unsafe { CFGetTypeID(val) };
        if tid == unsafe { CFNumberGetTypeID() } {
            let mut num: i64 = 0;
            let ok = unsafe {
                CFNumberGetValue(
                    val,
                    K_CF_NUMBER_SINT64_TYPE,
                    (&mut num as *mut i64).cast::<c_void>(),
                )
            };
            (ok != 0).then_some(num)
        } else if tid == unsafe { CFBooleanGetTypeID() } {
            Some(i64::from(unsafe { CFBooleanGetValue(val) } != 0))
        } else {
            None
        }
    }

    unsafe fn dict_get_val(dict: CFDictionaryRef, key: &CStr) -> CFTypeRef {
        let Some(cf_key) = (unsafe { create_cf_key(key) }) else {
            return std::ptr::null();
        };
        unsafe { CFDictionaryGetValue(dict, cf_key.0) }
    }

    fn format_apple_http_proxy(host: &str, port: Option<u16>) -> Option<String> {
        let clean = host.trim();
        if clean.is_empty() {
            return None;
        }
        if clean.contains("://") {
            return normalize_http_proxy_url(clean);
        }
        let p = port?;
        let candidate = if clean.contains(':') && !clean.starts_with('[') {
            format!("http://[{clean}]:{p}")
        } else {
            format!("http://{clean}:{p}")
        };
        normalize_http_proxy_url(&candidate)
    }

    unsafe {
        let root = OwnedCfRef(CFNetworkCopySystemProxySettings());
        if root.0.is_null() || CFGetTypeID(root.0) != CFDictionaryGetTypeID() {
            return None;
        }

        let http_enabled = cf_value_to_i64(dict_get_val(root.0, c"HTTPEnable")).unwrap_or(0) != 0;
        let http_proxy = if http_enabled {
            let host = cf_value_to_string(dict_get_val(root.0, c"HTTPProxy"));
            let port = cf_value_to_i64(dict_get_val(root.0, c"HTTPPort"))
                .and_then(|p| u16::try_from(p).ok())
                .filter(|&p| p > 0);
            host.and_then(|h| format_apple_http_proxy(&h, port))
        } else {
            None
        };

        let https_enabled =
            cf_value_to_i64(dict_get_val(root.0, c"HTTPSEnable")).unwrap_or(0) != 0;
        let https_proxy = if https_enabled {
            let host = cf_value_to_string(dict_get_val(root.0, c"HTTPSProxy"));
            let port = cf_value_to_i64(dict_get_val(root.0, c"HTTPSPort"))
                .and_then(|p| u16::try_from(p).ok())
                .filter(|&p| p > 0);
            host.and_then(|h| format_apple_http_proxy(&h, port))
        } else {
            None
        };

        if http_proxy.is_none() && https_proxy.is_none() {
            return None;
        }

        let bypass_local =
            cf_value_to_i64(dict_get_val(root.0, c"ExcludeSimpleHostnames")).unwrap_or(0) != 0;

        let mut bypass_rules = Vec::new();
        let exc_val = dict_get_val(root.0, c"ExceptionsList");
        if !exc_val.is_null() && CFGetTypeID(exc_val) == CFArrayGetTypeID() {
            let count = CFArrayGetCount(exc_val).clamp(0, 256);
            for i in 0..count {
                let item = CFArrayGetValueAtIndex(exc_val, i);
                if let Some(s) = cf_value_to_string(item) {
                    let lower = s.to_ascii_lowercase();
                    if !bypass_rules.contains(&lower) {
                        bypass_rules.push(lower);
                    }
                }
            }
        }

        Some(OsHttpProxyConfig {
            http_proxy,
            https_proxy,
            bypass_rules,
            bypass_local,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_proxy_server_single_host_and_per_protocol() {
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:7890"),
            (
                Some("http://127.0.0.1:7890".into()),
                Some("http://127.0.0.1:7890".into()),
            )
        );
        assert_eq!(
            parse_windows_proxy_server("http://127.0.0.1:7890"),
            (
                Some("http://127.0.0.1:7890".into()),
                Some("http://127.0.0.1:7890".into()),
            )
        );
        assert_eq!(
            parse_windows_proxy_server(
                "http=127.0.0.1:10809;https=127.0.0.1:10809;socks=127.0.0.1:10808"
            ),
            (
                Some("http://127.0.0.1:10809".into()),
                Some("http://127.0.0.1:10809".into()),
            )
        );
        // SOCKS-only entry must be ignored for HTTP/HTTPS reqwest & CONNECT proxy.
        assert_eq!(
            parse_windows_proxy_server("socks=127.0.0.1:10808"),
            (None, None)
        );
        assert_eq!(
            parse_windows_proxy_server("socks5://127.0.0.1:10808"),
            (None, None)
        );
    }

    #[test]
    fn parses_windows_proxy_override_and_matches_bypass_rules() {
        let (rules, bypass_local) =
            parse_windows_proxy_override("<local>;127.*;*.corp.local;192.168.*;10.0.0.0/8");
        assert!(bypass_local);
        assert_eq!(
            rules,
            vec!["127.*", "*.corp.local", "192.168.*", "10.0.0.0/8"]
        );

        let cfg = OsHttpProxyConfig {
            http_proxy: Some("http://127.0.0.1:7890".into()),
            https_proxy: Some("http://127.0.0.1:7890".into()),
            bypass_rules: rules,
            bypass_local,
        };

        // Loopback & local & wildcards & CIDR are bypassed.
        assert!(cfg.should_bypass("localhost"));
        assert!(cfg.should_bypass("127.0.0.1"));
        assert!(cfg.should_bypass("127.0.0.2:8080"));
        assert!(cfg.should_bypass("::1"));
        assert!(cfg.should_bypass("[::1]"));
        assert!(cfg.should_bypass("intranet-server"));
        assert!(cfg.should_bypass("api.corp.local"));
        assert!(cfg.should_bypass("192.168.1.50"));
        assert!(cfg.should_bypass("10.20.30.40"));
        assert!(cfg.should_bypass("172.16.0.5"));
        assert!(cfg.should_bypass("169.254.1.2"));

        // Public WAN domains and IPs must NOT be bypassed.
        assert!(!cfg.should_bypass("control-remote.kukuvm.com"));
        assert!(!cfg.should_bypass("103.118.198.210"));
    }

    #[test]
    fn env_lookup_and_no_proxy_bypass_loopback_and_domains() {
        let cfg = detect_from_env_lookup(|k| match k {
            "HTTPS_PROXY" => Some("http://user:p%40ss@127.0.0.1:7890".into()),
            "HTTP_PROXY" => Some("http://127.0.0.1:7890".into()),
            "NO_PROXY" => Some(".internal.example,10.*,169.254/16".into()),
            _ => None,
        })
        .expect("env proxy must resolve");

        assert!(cfg.should_bypass("localhost"));
        assert!(cfg.should_bypass("127.0.0.1"));
        assert!(cfg.should_bypass("::1"));
        assert!(cfg.should_bypass("internal.example"));
        assert!(cfg.should_bypass("svc.internal.example"));
        assert!(cfg.should_bypass("10.1.2.3"));
        assert!(cfg.should_bypass("169.254.10.20"));
        assert!(!cfg.should_bypass("control-remote.kukuvm.com"));

        let cloud_url = reqwest::Url::parse("https://control-remote.kukuvm.com/v1/auth/login")
            .unwrap();
        let resolved = resolve_http_proxy_for_url_with_config(&cfg, &cloud_url)
            .expect("WAN URL must resolve proxy");
        assert_eq!(resolved.host_str(), Some("127.0.0.1"));
        assert_eq!(resolved.port(), Some(7890));

        let loopback_url = reqwest::Url::parse("http://127.0.0.1:17580/health").unwrap();
        assert!(
            resolve_http_proxy_for_url_with_config(&cfg, &loopback_url).is_none(),
            "loopback must always bypass proxy"
        );

        // Socks5-only ALL_PROXY must be ignored cleanly.
        assert!(
            detect_from_env_lookup(|k| match k {
                "ALL_PROXY" => Some("socks5://127.0.0.1:10808".into()),
                _ => None,
            })
            .is_none()
        );
    }

    #[test]
    fn resolve_connect_proxy_excludes_loopback_and_lan_and_encodes_basic_auth() {
        let cfg = OsHttpProxyConfig {
            http_proxy: Some("http://alice:s%40cret@127.0.0.1:10809".into()),
            https_proxy: Some("http://alice:s%40cret@127.0.0.1:10809".into()),
            bypass_rules: vec!["*.bypass.test".into()],
            bypass_local: false,
        };

        // Loopback & LAN/private IPs & single-label hosts MUST never use CONNECT proxy.
        assert!(resolve_connect_proxy_for_host_with_config(&cfg, "127.0.0.1", 17690, false).is_none());
        assert!(resolve_connect_proxy_for_host_with_config(&cfg, "localhost", 17690, false).is_none());
        assert!(resolve_connect_proxy_for_host_with_config(&cfg, "::1", 443, true).is_none());
        assert!(resolve_connect_proxy_for_host_with_config(&cfg, "192.168.1.10", 19888, false).is_none());
        assert!(resolve_connect_proxy_for_host_with_config(&cfg, "10.0.0.5", 19888, false).is_none());
        assert!(resolve_connect_proxy_for_host_with_config(&cfg, "172.16.2.3", 19888, false).is_none());
        assert!(resolve_connect_proxy_for_host_with_config(&cfg, "nas-box", 19888, false).is_none());
        assert!(resolve_connect_proxy_for_host_with_config(&cfg, "api.bypass.test", 443, true).is_none());

        // Public WAN domain and public IP MUST resolve with decoded Basic auth header.
        let (phost, pport, auth) =
            resolve_connect_proxy_for_host_with_config(&cfg, "103.118.198.210", 17690, false)
                .expect("WAN self-hosted relay IP must resolve CONNECT proxy");
        assert_eq!(phost, "127.0.0.1");
        assert_eq!(pport, 10809);
        let expected_auth = format!("Basic {}", crate::ws::base64_encode(b"alice:s@cret"));
        assert_eq!(auth.as_deref(), Some(expected_auth.as_str()));

        let (phost_tls, pport_tls, _) =
            resolve_connect_proxy_for_host_with_config(&cfg, "control-remote.kukuvm.com", 443, true)
                .expect("WAN wss domain must resolve CONNECT proxy");
        assert_eq!(phost_tls, "127.0.0.1");
        assert_eq!(pport_tls, 10809);
    }

    #[test]
    fn redact_proxy_url_masks_credentials_and_preserves_endpoints() {
        assert_eq!(redact_proxy_url(""), "");
        assert_eq!(
            redact_proxy_url("http://127.0.0.1:7890/"),
            "http://127.0.0.1:7890"
        );
        assert_eq!(
            redact_proxy_url("http://alice:s%40cret@127.0.0.1:7890"),
            "http://***@127.0.0.1:7890"
        );
        assert_eq!(
            redact_proxy_url("https://bob@proxy.example.com:8443"),
            "https://***@proxy.example.com:8443"
        );
        assert_eq!(
            redact_proxy_url("http://user:pw@[::1]:7890"),
            "http://***@[::1]:7890"
        );
        assert_eq!(
            redact_proxy_url("alice:secret@127.0.0.1:7890"),
            "***@127.0.0.1:7890"
        );
    }

    #[test]
    fn validate_custom_proxy_url_accepts_http_and_rejects_socks_or_empty() {
        assert_eq!(
            validate_custom_proxy_url("127.0.0.1:7890").unwrap(),
            "http://127.0.0.1:7890"
        );
        assert_eq!(
            validate_custom_proxy_url("http://127.0.0.1:7890/").unwrap(),
            "http://127.0.0.1:7890"
        );
        assert_eq!(
            validate_custom_proxy_url("https://user:pass@proxy.corp.example:8443").unwrap(),
            "https://user:pass@proxy.corp.example:8443"
        );

        assert!(validate_custom_proxy_url("").is_err());
        assert!(validate_custom_proxy_url("   ").is_err());

        let socks5_err = validate_custom_proxy_url("socks5://127.0.0.1:10808").unwrap_err();
        assert!(
            socks5_err.contains("socks5://") && socks5_err.contains("HTTP/HTTPS"),
            "unexpected socks5 error: {socks5_err}"
        );
        let socks4_err = validate_custom_proxy_url("socks4://127.0.0.1:10808").unwrap_err();
        assert!(socks4_err.contains("socks4://"));
        assert!(validate_custom_proxy_url("ftp://127.0.0.1:21").is_err());
        assert!(validate_custom_proxy_url("127.0.0.1").is_err());
        assert!(validate_custom_proxy_url("http://127.0.0.1:7890 bad").is_err());
    }

    #[test]
    fn identifies_control_plane_ws_paths() {
        assert!(is_control_plane_ws_path("/v1/signal"));
        assert!(is_control_plane_ws_path("/v1/signal?token=abc&v=1"));
        assert!(is_control_plane_ws_path("/v1/self-hosted/signal"));
        assert!(is_control_plane_ws_path("/v1/self-hosted/signal?room=123"));
        assert!(!is_control_plane_ws_path("/v1/relay/session-1?role=controller"));
        assert!(!is_control_plane_ws_path("/ws"));
        assert!(!is_control_plane_ws_path("/"));
    }

    #[test]
    fn builds_effective_proxy_for_system_custom_and_direct_with_bypass_hosts() {
        let fake_os = || OsHttpProxyConfig {
            http_proxy: Some("http://127.0.0.1:7890".into()),
            https_proxy: Some("http://127.0.0.1:7890".into()),
            bypass_rules: vec!["*.os.local".into()],
            bypass_local: true,
        };

        // Direct mode always returns empty config regardless of OS proxy.
        let direct_settings = NetworkProxySettings {
            mode: NetworkProxyMode::Direct,
            custom_url: "http://127.0.0.1:8888".into(),
            control_plane_only: false,
            bypass_hosts: "*.ignored.test".into(),
        };
        let direct_cfg =
            build_http_proxy_config_from_settings_with_os(&direct_settings, fake_os).unwrap();
        assert!(direct_cfg.is_empty());

        // Custom mode uses normalized custom URL, bypass_local=true, and parsed bypass_hosts.
        let custom_settings = NetworkProxySettings {
            mode: NetworkProxyMode::Custom,
            custom_url: "127.0.0.1:8888".into(),
            control_plane_only: true,
            bypass_hosts: "*.internal.corp, relay.example.com;\n10.20.0.0/16".into(),
        };
        let custom_cfg =
            build_http_proxy_config_from_settings_with_os(&custom_settings, fake_os).unwrap();
        assert_eq!(custom_cfg.http_proxy.as_deref(), Some("http://127.0.0.1:8888"));
        assert_eq!(custom_cfg.https_proxy.as_deref(), Some("http://127.0.0.1:8888"));
        assert!(custom_cfg.bypass_local);
        assert!(custom_cfg.should_bypass("api.internal.corp"));
        assert!(custom_cfg.should_bypass("relay.example.com"));
        assert!(custom_cfg.should_bypass("10.20.1.5"));
        assert!(custom_cfg.should_bypass("localhost"));
        assert!(!custom_cfg.should_bypass("control-remote.kukuvm.com"));

        // System mode merges user bypass_hosts on top of OS bypass_rules.
        let system_settings = NetworkProxySettings {
            mode: NetworkProxyMode::System,
            custom_url: String::new(),
            control_plane_only: true,
            bypass_hosts: "*.extra.test;direct.example.org".into(),
        };
        let system_cfg =
            build_http_proxy_config_from_settings_with_os(&system_settings, fake_os).unwrap();
        assert_eq!(system_cfg.http_proxy.as_deref(), Some("http://127.0.0.1:7890"));
        assert!(system_cfg.should_bypass("host.os.local"));
        assert!(system_cfg.should_bypass("svc.extra.test"));
        assert!(system_cfg.should_bypass("direct.example.org"));
        assert!(!system_cfg.should_bypass("control-remote.kukuvm.com"));
    }

    #[test]
    fn control_plane_only_gates_ws_connect_proxy() {
        let no_os = OsHttpProxyConfig::default;

        let cp_only = NetworkProxySettings {
            mode: NetworkProxyMode::Custom,
            custom_url: "http://127.0.0.1:7890".into(),
            control_plane_only: true,
            bypass_hosts: String::new(),
        };
        // Control-plane WS is proxied; data-plane WS stays direct.
        assert!(
            resolve_connect_proxy_for_ws_with_settings(
                &cp_only,
                no_os,
                "control-remote.kukuvm.com",
                443,
                true,
                true,
            )
            .is_some()
        );
        assert!(
            resolve_connect_proxy_for_ws_with_settings(
                &cp_only,
                no_os,
                "relay-hk.kukuvm.com",
                443,
                true,
                false,
            )
            .is_none()
        );

        // When control_plane_only is false, WAN data-plane WS also resolves proxy.
        let all_ws = NetworkProxySettings {
            control_plane_only: false,
            ..cp_only
        };
        assert!(
            resolve_connect_proxy_for_ws_with_settings(
                &all_ws,
                no_os,
                "relay-hk.kukuvm.com",
                443,
                true,
                false,
            )
            .is_some()
        );
    }

    #[test]
    fn global_user_proxy_override_roundtrip_and_restore() {
        let custom = NetworkProxySettings {
            mode: NetworkProxyMode::Custom,
            custom_url: "http://127.0.0.1:7899".into(),
            control_plane_only: true,
            bypass_hosts: "bypass.example.com".into(),
        };
        set_user_proxy_override(custom.clone());
        assert_eq!(current_user_proxy_settings(), custom);
        let eff = current_os_http_proxy();
        assert_eq!(eff.https_proxy.as_deref(), Some("http://127.0.0.1:7899"));
        assert!(eff.should_bypass("bypass.example.com"));
        assert!(
            resolve_connect_proxy_for_ws("control-remote.kukuvm.com", 443, true, true).is_some()
        );
        assert!(
            resolve_connect_proxy_for_ws("relay.kukuvm.com", 443, true, false).is_none()
        );

        set_user_proxy_override(NetworkProxySettings {
            mode: NetworkProxyMode::Direct,
            ..Default::default()
        });
        assert!(current_os_http_proxy().is_empty());
        assert!(
            resolve_connect_proxy_for_ws("control-remote.kukuvm.com", 443, true, true).is_none()
        );

        // Always restore default System mode so other tests are unaffected.
        set_user_proxy_override(NetworkProxySettings::default());
        assert_eq!(current_user_proxy_settings(), NetworkProxySettings::default());
    }
}
