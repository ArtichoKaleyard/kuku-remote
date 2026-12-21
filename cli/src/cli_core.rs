//! Shared Official First-Party `kuku` CLI Core (`kuku` standalone binary + `kuku-remote-app`
//! `remote` / `mcp` subcommand hook).

#[path = "args.rs"]
pub mod args;
#[path = "backend.rs"]
pub mod backend;
#[path = "runner.rs"]
pub mod runner;
#[path = "state.rs"]
pub mod state;

/// Parsed arguments for `kuku remote diag-export` (`#82`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiagExportArgs {
    pub host_id: Option<String>,
    pub out: Option<String>,
    pub no_crash_reports: bool,
    pub json: bool,
    pub help: bool,
}

/// Parses arguments after `kuku remote diag-export`.
pub fn parse_diag_export_args(args: &[String]) -> Result<DiagExportArgs, String> {
    let mut parsed = DiagExportArgs {
        host_id: None,
        out: None,
        no_crash_reports: false,
        json: false,
        help: false,
    };
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => {
                parsed.help = true;
                return Ok(parsed);
            }
            "--host" => {
                i += 1;
                let val = args
                    .get(i)
                    .ok_or_else(|| "missing value for --host".to_owned())?;
                parsed.host_id = Some(val.clone());
            }
            "--out" | "-o" => {
                i += 1;
                let val = args
                    .get(i)
                    .ok_or_else(|| "missing value for --out".to_owned())?;
                parsed.out = Some(val.clone());
            }
            "--no-crash-reports" => parsed.no_crash_reports = true,
            "--json" => parsed.json = true,
            other => {
                return Err(format!("unknown flag for `diag-export`: {other}"));
            }
        }
        i += 1;
    }
    Ok(parsed)
}

fn run_diag_export_cli(args: &[String]) -> i32 {
    let parsed = match parse_diag_export_args(args) {
        Ok(p) => p,
        Err(msg) => {
            eprintln!("error: {msg}");
            return 2;
        }
    };
    if parsed.help {
        println!(
            "USAGE:\n  kuku remote diag-export [--host <host>] [--out <path>] [--no-crash-reports] [--json]"
        );
        return 0;
    }
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("unable to initialize tokio runtime for kuku CLI");
    rt.block_on(backend::run_diag_export_command(
        parsed.host_id,
        parsed.out,
        parsed.no_crash_reports,
        parsed.json,
    ))
}

pub fn run_from_env() -> i32 {
    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    if raw_args.len() >= 2 && raw_args[0] == "remote" && raw_args[1] == "diag-export" {
        return run_diag_export_cli(&raw_args[2..]);
    }
    runner::run_from_args(&raw_args)
}

#[cfg(test)]
mod tests {
    use super::args::{
        AuthCommand, CopyEndpoint, ForwardSpec, McpCommand, RemoteCommand, TopCommand,
        TunnelSubcommand, parse_cli_args, parse_copy_endpoint, parse_duration_ms,
        parse_forward_spec, parse_socks5_spec,
    };
    use super::state::CliState;

    fn vec_str(slice: &[&str]) -> Vec<String> {
        slice.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn cli_parser_handles_all_remote_and_mcp_subcommands_negative_deltas_and_windows_paths() {
        assert_eq!(
            parse_cli_args(&vec_str(&["--version"])).unwrap(),
            TopCommand::Version
        );
        assert_eq!(
            parse_cli_args(&vec_str(&["login", "--name", "prod-gpu-01", "--allow-mcp"])).unwrap(),
            TopCommand::Auth(AuthCommand::Login {
                token: None,
                name: Some("prod-gpu-01".into()),
                email: None,
                password_stdin: false,
                cloud_url: None,
                allow_mcp: true,
                controller_only: false,
                agent_only: false,
                status: false,
                json: false,
            })
        );
        assert_eq!(
            parse_cli_args(&vec_str(&["enroll", "kkenr_0123456789abcdef0123456789abcdef"])).unwrap(),
            TopCommand::Auth(AuthCommand::Login {
                token: Some("kkenr_0123456789abcdef0123456789abcdef".into()),
                name: None,
                email: None,
                password_stdin: false,
                cloud_url: None,
                allow_mcp: false,
                controller_only: false,
                agent_only: false,
                status: false,
                json: false,
            })
        );
        assert_eq!(
            parse_cli_args(&vec_str(&["logout", "--controller-only"])).unwrap(),
            TopCommand::Auth(AuthCommand::Logout {
                controller_only: true,
                json: false,
            })
        );
        assert_eq!(
            parse_cli_args(&vec_str(&["mcp", "stdio"])).unwrap(),
            TopCommand::Mcp(McpCommand::Stdio)
        );
        assert_eq!(
            parse_cli_args(&vec_str(&["mcp", "status", "--json"])).unwrap(),
            TopCommand::Mcp(McpCommand::Status { json: true })
        );
        assert_eq!(
            parse_cli_args(&vec_str(&["mcp", "config", "--http"])).unwrap(),
            TopCommand::Mcp(McpCommand::Config { prefer_http: true })
        );

        // connect with duration + wait-pin
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "connect",
                "host-win-01",
                "--mode",
                "background",
                "--ttl",
                "120s",
                "--wait-pin"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Connect {
                host_id_or_addr: "host-win-01".into(),
                mode: Some("background".into()),
                ttl_ms: Some(120_000),
                fallback_mode: None,
                wait_pin: true,
                json: false,
            }))
        );

        // exec preserving command flags after binary name + --env + --lease
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "exec",
                "--host",
                "srv-1",
                "--cwd",
                "/srv/app",
                "--env",
                "RUST_LOG=info",
                "--timeout",
                "45s",
                "--lease",
                "background",
                "--",
                "cargo",
                "test",
                "-p",
                "app"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Exec {
                host_id: Some("srv-1".into()),
                cwd: Some("/srv/app".into()),
                shell: None,
                pwsh_file: None,
                read_stdin: false,
                env: vec![("RUST_LOG".into(), "info".into())],
                timeout_ms: Some(45_000),
                lease_mode: Some("background".into()),
                json: false,
                command: Some("cargo".into()),
                args: vec_str(&["test", "-p", "app"]),
            }))
        );

        // Windows local path C:\foo\bar.zip -> remote:~/uploads/bar.zip MUST NOT misparse C: as remote!
        assert_eq!(
            parse_copy_endpoint(r"C:\Users\dev\artifact.zip").unwrap(),
            CopyEndpoint::Local(r"C:\Users\dev\artifact.zip".into())
        );
        assert_eq!(
            parse_copy_endpoint("remote:~/uploads/artifact.zip").unwrap(),
            CopyEndpoint::Remote("~/uploads/artifact.zip".into())
        );
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "cp",
                "-r",
                r"C:\Users\dev\dist",
                "remote:/var/www/html"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Cp {
                host_id: None,
                lease_mode: None,
                recursive: true,
                src: CopyEndpoint::Local(r"C:\Users\dev\dist".into()),
                dst: CopyEndpoint::Remote("/var/www/html".into()),
                json: false,
            }))
        );

        // scroll with negative --dy -5 and --ticks
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "scroll",
                "640",
                "360",
                "--dx",
                "0",
                "--dy",
                "-5",
                "--ticks",
                "--coord-space",
                "monitor"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Scroll {
                host_id: None,
                x: 640.0,
                y: 360.0,
                dx: 0.0,
                dy: -5.0,
                unit: "ticks".into(),
                coord_space: "monitor".into(),
                after_snap: None,
                observe_ms: None,
                snapshot_token: None,
                json: false,
            }))
        );

        // snap, click, key, type (--paste --crlf --restore-clipboard --enter), sys lock -> lock_screen
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "snap",
                "-o",
                "/tmp/s.png",
                "--rect",
                "10,20,300,200",
                "--max-edge",
                "1280"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Snap {
                host_id: None,
                output: Some("/tmp/s.png".into()),
                rect: Some([10, 20, 300, 200]),
                parent_token: None,
                max_edge: Some(1280),
                json: false,
            }))
        );
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "click",
                "120",
                "240",
                "--right",
                "--after-snap",
                "/tmp/after.png",
                "--observe-ms",
                "350"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Click {
                host_id: None,
                x: 120.0,
                y: 240.0,
                button: "right".into(),
                double: false,
                coord_space: "snapshot".into(),
                after_snap: Some("/tmp/after.png".into()),
                observe_ms: Some(350),
                snapshot_token: None,
                json: false,
            }))
        );
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "key",
                "m",
                "--modifiers",
                "ctrl,shift"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Key {
                host_id: None,
                chord: "m".into(),
                modifiers: vec_str(&["ctrl", "shift"]),
                after_snap: None,
                observe_ms: None,
                json: false,
            }))
        );
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "type",
                "hello world",
                "--paste",
                "--crlf",
                "--sync-delay-ms",
                "150",
                "--restore-clipboard",
                "--enter"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Type {
                host_id: None,
                text: "hello world".into(),
                paste: true,
                crlf: true,
                sync_delay_ms: Some(150),
                restore_clipboard: true,
                enter: true,
                after_snap: None,
                observe_ms: None,
                json: false,
            }))
        );
        assert_eq!(
            parse_cli_args(&vec_str(&["remote", "sys", "lock", "--host", "win-1"])).unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Sys {
                host_id: Some("win-1".into()),
                action: "lock_screen".into(),
                json: false,
            }))
        );

        // forward & tunnel specs (IPv4, 0-ephemeral port, bracketed IPv6, and -D/--socks5)
        assert_eq!(
            parse_forward_spec("15432:127.0.0.1:5432").unwrap(),
            ForwardSpec {
                bind_ip: "127.0.0.1".into(),
                local_port: 15432,
                remote_host: "127.0.0.1".into(),
                remote_port: 5432,
                socks5: false,
            }
        );
        assert_eq!(
            parse_forward_spec("[::1]:0:[::1]:8080").unwrap(),
            ForwardSpec {
                bind_ip: "::1".into(),
                local_port: 0,
                remote_host: "::1".into(),
                remote_port: 8080,
                socks5: false,
            }
        );
        assert_eq!(
            parse_socks5_spec("1080").unwrap(),
            ForwardSpec {
                bind_ip: "127.0.0.1".into(),
                local_port: 1080,
                remote_host: "socks5-dynamic".into(),
                remote_port: 0,
                socks5: true,
            }
        );
        assert_eq!(
            parse_socks5_spec("[::1]:1080").unwrap(),
            ForwardSpec {
                bind_ip: "::1".into(),
                local_port: 1080,
                remote_host: "socks5-dynamic".into(),
                remote_port: 0,
                socks5: true,
            }
        );
        assert!(parse_socks5_spec("0.0.0.0:1080").is_err());
        assert_eq!(
            parse_cli_args(&vec_str(&["remote", "forward", "-D", "1080", "--socks5"])).unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Forward {
                host_id: None,
                specs: vec![
                    ForwardSpec {
                        bind_ip: "127.0.0.1".into(),
                        local_port: 1080,
                        remote_host: "socks5-dynamic".into(),
                        remote_port: 0,
                        socks5: true,
                    },
                    ForwardSpec {
                        bind_ip: "127.0.0.1".into(),
                        local_port: 0,
                        remote_host: "socks5-dynamic".into(),
                        remote_port: 0,
                        socks5: true,
                    },
                ],
            }))
        );
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "tunnel",
                "open",
                "-L",
                "0:127.0.0.1:3000",
                "--label",
                "vite-dev"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Tunnel(TunnelSubcommand::Open {
                host_id: None,
                spec: ForwardSpec {
                    bind_ip: "127.0.0.1".into(),
                    local_port: 0,
                    remote_host: "127.0.0.1".into(),
                    remote_port: 3000,
                    socks5: false,
                },
                label: Some("vite-dev".into()),
                ttl_secs: None,
                json: false,
            })))
        );
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "tunnel",
                "open",
                "--socks5",
                "127.0.0.1:1080",
                "--label",
                "proxy"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Tunnel(TunnelSubcommand::Open {
                host_id: None,
                spec: ForwardSpec {
                    bind_ip: "127.0.0.1".into(),
                    local_port: 1080,
                    remote_host: "socks5-dynamic".into(),
                    remote_port: 0,
                    socks5: true,
                },
                label: Some("proxy".into()),
                ttl_secs: None,
                json: false,
            })))
        );
        assert_eq!(
            parse_cli_args(&vec_str(&[
                "remote",
                "tunnel",
                "open",
                "--socks5",
                "--local-port",
                "1081"
            ]))
            .unwrap(),
            TopCommand::Remote(Box::new(RemoteCommand::Tunnel(TunnelSubcommand::Open {
                host_id: None,
                spec: ForwardSpec {
                    bind_ip: "127.0.0.1".into(),
                    local_port: 1081,
                    remote_host: "socks5-dynamic".into(),
                    remote_port: 0,
                    socks5: true,
                },
                label: None,
                ttl_secs: None,
                json: false,
            })))
        );

        assert_eq!(parse_duration_ms("120s", true).unwrap(), 120_000);
        assert_eq!(parse_duration_ms("350ms", true).unwrap(), 350);
        assert_eq!(parse_duration_ms("2m", false).unwrap(), 120_000);
    }

    #[test]
    fn cli_state_persists_default_host_and_per_host_snapshot_tokens_with_0600_perms() {
        let dir = std::env::temp_dir().join(format!("kuku-cli-state-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&dir);

        let mut st = CliState::load(&dir);
        assert!(st.default_host_id.is_none());

        st.set_default_host(&dir, "host-alpha");
        st.record_snapshot(
            &dir,
            "host-alpha",
            "snap_42_abcdef",
            [1280, 720],
            [2560, 1440],
            [0, 0, 2560, 1440],
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(CliState::state_file_path(&dir))
                .expect(".cli_state.json exists")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, ".cli_state.json must be owner-only 0600");
        }

        let reloaded = CliState::load(&dir);
        assert_eq!(reloaded.default_host_id.as_deref(), Some("host-alpha"));
        let snap = reloaded
            .latest_snapshot_for(None)
            .expect("cached snapshot for default host");
        assert_eq!(snap.snapshot_token, "snap_42_abcdef");
        assert_eq!(snap.snapshot_size, [1280, 720]);
        assert_eq!(snap.monitor_size, [2560, 1440]);

        let mut cleared = reloaded;
        cleared.clear_default_host_if_matches(&dir, "host-alpha");
        let after_clear = CliState::load(&dir);
        assert!(after_clear.default_host_id.is_none());
        assert!(after_clear.latest_snapshot_for(Some("host-alpha")).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cli_parser_handles_diag_export_args() {
        assert_eq!(
            super::parse_diag_export_args(&[]).unwrap(),
            super::DiagExportArgs {
                host_id: None,
                out: None,
                no_crash_reports: false,
                json: false,
                help: false,
            }
        );
        assert_eq!(
            super::parse_diag_export_args(&vec_str(&[
                "--host",
                "srv-1",
                "--out",
                "/tmp/diag.zip",
                "--no-crash-reports",
                "--json"
            ]))
            .unwrap(),
            super::DiagExportArgs {
                host_id: Some("srv-1".into()),
                out: Some("/tmp/diag.zip".into()),
                no_crash_reports: true,
                json: true,
                help: false,
            }
        );
        assert_eq!(
            super::parse_diag_export_args(&vec_str(&["-o", "./out.zip"])).unwrap().out.as_deref(),
            Some("./out.zip")
        );
        assert!(super::parse_diag_export_args(&vec_str(&["--host"])).is_err());
        assert!(super::parse_diag_export_args(&vec_str(&["--unknown"])).is_err());
    }
}
