//! Procedural 1920x1080 Windows 11-style synthetic desktop & loopback `RemoteHostBackend`.
//!
//! Renders the static desktop scene once via `cpui::Offscreen`, then composites live dynamic
//! patches (terminal build progress, blinking caret, taskbar clock, animated mouse cursor) per
//! frame with minimal allocation so software loopback streaming runs smoothly even in debug builds.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cpui::{
    App, Color, ColorStop, Context, Font, FontSet, Frame, GradientShape, Offscreen, Rect, Sizing,
    Stroke, Theme, Ui,
};
use kuku_proto::{
    KrpInputPacket, RemoteAppEntry, RemoteNodeKind, RemoteTargetSummary, TargetCapabilities,
};
use kuku_remote::RemoteHostBackend;
use tokio::sync::Notify;

pub const DESKTOP_W: u32 = 1920;
pub const DESKTOP_H: u32 = 1080;

const STATIC_CANVAS_TAG: u32 = 0x5731_3153;
const TERM_PATCH_TAG: u32 = 0x5731_3154;
const CLOCK_PATCH_TAG: u32 = 0x5731_3143;

// Dynamic patch bounding boxes in 1920x1080 desktop coordinates
const TERM_PATCH_X: u32 = 508;
const TERM_PATCH_Y: u32 = 746;
const TERM_PATCH_W: u32 = 790;
const TERM_PATCH_H: u32 = 58;

const CLOCK_PATCH_X: u32 = 1776;
const CLOCK_PATCH_Y: u32 = 1028;
const CLOCK_PATCH_W: u32 = 132;
const CLOCK_PATCH_H: u32 = 48;

const CARET_X: usize = 555 + 150;
const CARET_Y: usize = 82 + 99 + 19 * 22 - 14;

fn snapshot_argb_to_rgba(argb: &[u32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(argb.len() * 4);
    for &p in argb {
        out.push(((p >> 16) & 0xff) as u8);
        out.push(((p >> 8) & 0xff) as u8);
        out.push((p & 0xff) as u8);
        out.push(0xff);
    }
    out
}

fn blit_patch(
    dst: &mut [u8],
    dst_w: u32,
    px: u32,
    py: u32,
    patch_w: u32,
    patch_h: u32,
    patch_argb: &[u32],
) {
    let dw = dst_w as usize;
    let pw = patch_w as usize;
    let ph = patch_h as usize;
    for row in 0..ph {
        let dy = py as usize + row;
        let dst_row_start = (dy * dw + px as usize) * 4;
        let src_row = &patch_argb[row * pw..(row + 1) * pw];
        for (col, &p) in src_row.iter().enumerate() {
            let off = dst_row_start + col * 4;
            dst[off] = ((p >> 16) & 0xff) as u8;
            dst[off + 1] = ((p >> 8) & 0xff) as u8;
            dst[off + 2] = (p & 0xff) as u8;
            dst[off + 3] = 0xff;
        }
    }
}

struct StaticDesktopApp;

impl App for StaticDesktopApp {
    fn ui(&mut self, ui: &mut Ui<'_>) {
        ui.custom_area(STATIC_CANVAS_TAG, Sizing::FILL, Sizing::FILL)
            .opaque();
    }

    fn paint(&mut self, tag: u32, frame: &mut Frame<'_>, rect: Rect) {
        if tag != STATIC_CANVAS_TAG {
            return;
        }
        let w = rect.w;
        let h = rect.h;

        // 1. Windows 11 Bloom-inspired deep navy wallpaper + soft radial petals
        let bg_stops = [
            ColorStop::new(Color::hex(0x0b1d3a), 0.0),
            ColorStop::new(Color::hex(0x123a73), 0.5),
            ColorStop::new(Color::hex(0x071327), 1.0),
        ];
        frame.fill_gradient(rect, 0.0, GradientShape::Linear(135.0), &bg_stops, rect);

        let cx = w * 0.56;
        let cy = h * 0.52;
        for i in 0..7 {
            let angle = (i as f32 / 7.0) * std::f32::consts::TAU + 0.3;
            let px = cx + angle.cos() * h * 0.14;
            let py = cy + angle.sin() * h * 0.14;
            let rw = h * 0.34;
            let rh = h * 0.22;
            let petal_rect = Rect::new(px - rw, py - rh, rw * 2.0, rh * 2.0);
            let tint = if i % 2 == 1 {
                Color::hex(0x60a5fa).alpha(0.36)
            } else {
                Color::hex(0x38bdf8).alpha(0.30)
            };
            let petal_stops = [
                ColorStop::new(tint, 0.0),
                ColorStop::new(Color::hex(0x2563eb).alpha(0.0), 1.0),
            ];
            frame.fill_gradient(
                petal_rect,
                rh,
                GradientShape::Radial,
                &petal_stops,
                rect,
            );
        }
        let halo_r = h * 0.24;
        let halo_rect = Rect::new(cx - halo_r, cy - halo_r, halo_r * 2.0, halo_r * 2.0);
        let halo_stops = [
            ColorStop::new(Color::hex(0xbfdbfe).alpha(0.45), 0.0),
            ColorStop::new(Color::hex(0xbfdbfe).alpha(0.0), 1.0),
        ];
        frame.fill_gradient(halo_rect, halo_r, GradientShape::Radial, &halo_stops, rect);

        // 2. Left desktop shortcut icons
        let shortcuts = [
            ("folder", "Projects"),
            ("kuku", "KuKu Remote"),
            ("browser", "Browser"),
            ("terminal", "Terminal"),
        ];
        for (i, (kind, label)) in shortcuts.iter().enumerate() {
            let iy = 24.0 + i as f32 * 96.0;
            draw_win_icon(frame, kind, 24.0, iy, 62.0, rect);
            frame.text(
                Font::ui(12.0),
                (30.0, iy + 78.0),
                label,
                Color::hex(0x000000).alpha(0.65),
                rect,
            );
            frame.text(
                Font::ui(12.0),
                (29.0, iy + 77.0),
                label,
                Color::hex(0xffffff),
                rect,
            );
        }

        // 3. Code Editor window
        draw_code_editor(frame, 225.0, 82.0, 1095.0, 758.0, rect);

        // 4. File Explorer window
        draw_file_explorer(frame, 1230.0, 390.0, 615.0, 420.0, rect);

        // 5. Centered Windows 11 Taskbar
        frame.rect_clipped(
            Rect::new(0.0, h - 54.0, w, 54.0),
            0.0,
            Color::hex(0x181c26).alpha(0.90),
            rect,
        );
        frame.rect_clipped(
            Rect::new(0.0, h - 54.0, w, 1.0),
            0.0,
            Color::hex(0xffffff).alpha(0.10),
            rect,
        );
        let tb_icons = [
            "start", "search", "folder", "browser", "code", "terminal", "kuku", "music",
        ];
        let icon_s = 42.0;
        let gap = 8.0;
        let start_x = w * 0.5 - (tb_icons.len() as f32 * (icon_s + gap)) * 0.5;
        for (i, kind) in tb_icons.iter().enumerate() {
            let ix = start_x + i as f32 * (icon_s + gap);
            let iy = h - 49.0;
            if *kind == "code" || *kind == "folder" {
                frame.rect_clipped(
                    Rect::new(ix, iy, icon_s, icon_s),
                    6.0,
                    Color::hex(0xffffff).alpha(0.09),
                    rect,
                );
            }
            draw_win_icon(frame, kind, ix, iy, icon_s, rect);
            if *kind == "code" || *kind == "folder" || *kind == "kuku" {
                let pill_c = if *kind == "code" {
                    Color::hex(0x60a5fa)
                } else {
                    Color::hex(0x9ca3af)
                };
                frame.rect_clipped(
                    Rect::new(ix + icon_s * 0.5 - 6.0, h - 6.0, 12.0, 3.0),
                    1.5,
                    pill_c,
                    rect,
                );
            }
        }
        // System tray (language + Wi-Fi arcs + battery)
        frame.text(
            Font::ui(11.5),
            (w - 236.0, h - 22.0),
            "ENG",
            Color::hex(0xe5e7eb),
            rect,
        );
        let wifi_x = w - 188.0;
        let wifi_y = h - 19.0;
        let pi = std::f32::consts::PI;
        for i in 0..3 {
            let r = 4.5 + i as f32 * 4.2;
            frame.stroke(
                &[Stroke::Arc(wifi_x, wifi_y, r, pi * 1.25, pi * 1.75)],
                1.6,
                Color::hex(0xe5e7eb),
                rect,
            );
        }
        frame.rect_clipped(
            Rect::new(w - 170.0, h - 32.0, 19.0, 10.0),
            2.0,
            Color::hex(0xe5e7eb),
            rect,
        );
        frame.rect_clipped(
            Rect::new(w - 151.0, h - 29.0, 2.0, 4.0),
            0.0,
            Color::hex(0xe5e7eb),
            rect,
        );
        // Solid tray clock backdrop so dynamic clock patch blends seamlessly
        frame.rect_clipped(
            Rect::new(
                CLOCK_PATCH_X as f32,
                CLOCK_PATCH_Y as f32,
                CLOCK_PATCH_W as f32,
                CLOCK_PATCH_H as f32,
            ),
            0.0,
            Color::hex(0x161c28),
            rect,
        );
    }
}

fn draw_win_icon(frame: &mut Frame<'_>, kind: &str, x: f32, y: f32, s: f32, clip: Rect) {
    match kind {
        "start" => {
            let q = s * 0.21;
            let gap = s * 0.04;
            let ox = x + (s - (q * 2.0 + gap)) * 0.5;
            let oy = y + (s - (q * 2.0 + gap)) * 0.5;
            frame.rect_clipped(Rect::new(ox, oy, q, q), 1.0, Color::hex(0x60a5fa), clip);
            frame.rect_clipped(
                Rect::new(ox + q + gap, oy, q, q),
                1.0,
                Color::hex(0x3b82f6),
                clip,
            );
            frame.rect_clipped(
                Rect::new(ox, oy + q + gap, q, q),
                1.0,
                Color::hex(0x3b82f6),
                clip,
            );
            frame.rect_clipped(
                Rect::new(ox + q + gap, oy + q + gap, q, q),
                1.0,
                Color::hex(0x2563eb),
                clip,
            );
        }
        "folder" => {
            frame.rect_clipped(
                Rect::new(x + s * 0.22, y + s * 0.30, s * 0.28, s * 0.12),
                s * 0.03,
                Color::hex(0xf59e0b),
                clip,
            );
            frame.rect_clipped(
                Rect::new(x + s * 0.22, y + s * 0.36, s * 0.56, s * 0.36),
                s * 0.05,
                Color::hex(0xfbbf24),
                clip,
            );
        }
        "browser" => {
            let r = s * 0.30;
            let bx = x + s * 0.5 - r;
            let by = y + s * 0.5 - r;
            let stops = [
                ColorStop::new(Color::hex(0x22d3ee), 0.0),
                ColorStop::new(Color::hex(0x16a34a), 1.0),
            ];
            frame.fill_gradient(
                Rect::new(bx, by, r * 2.0, r * 2.0),
                r,
                GradientShape::Linear(135.0),
                &stops,
                clip,
            );
            let ir = s * 0.12;
            frame.rect_clipped(
                Rect::new(x + s * 0.5 - ir, y + s * 0.5 - ir, ir * 2.0, ir * 2.0),
                ir,
                Color::hex(0xffffff).alpha(0.88),
                clip,
            );
        }
        "code" => {
            frame.rect_clipped(
                Rect::new(x + s * 0.20, y + s * 0.20, s * 0.60, s * 0.60),
                s * 0.12,
                Color::hex(0x2563eb),
                clip,
            );
            frame.text(
                Font::mono(s * 0.25).bold(),
                (x + s * 0.28, y + s * 0.59),
                "</>",
                Color::hex(0xffffff),
                clip,
            );
        }
        "terminal" => {
            frame.rect_clipped(
                Rect::new(x + s * 0.20, y + s * 0.22, s * 0.60, s * 0.56),
                s * 0.08,
                Color::hex(0x1f2937),
                clip,
            );
            frame.text(
                Font::mono(s * 0.24).bold(),
                (x + s * 0.29, y + s * 0.58),
                ">_",
                Color::hex(0xe5e7eb),
                clip,
            );
        }
        "kuku" => {
            let stops = [
                ColorStop::new(Color::hex(0x0ea5e9), 0.0),
                ColorStop::new(Color::hex(0x2563eb), 1.0),
            ];
            frame.fill_gradient(
                Rect::new(x + s * 0.20, y + s * 0.20, s * 0.60, s * 0.60),
                s * 0.15,
                GradientShape::Linear(135.0),
                &stops,
                clip,
            );
            frame.text(
                Font::ui(s * 0.34).bold(),
                (x + s * 0.38, y + s * 0.62),
                "K",
                Color::hex(0xffffff),
                clip,
            );
        }
        "music" => {
            frame.rect_clipped(
                Rect::new(x + s * 0.20, y + s * 0.20, s * 0.60, s * 0.60),
                s * 0.30,
                Color::hex(0xec4899),
                clip,
            );
            frame.text(
                Font::ui(s * 0.32).bold(),
                (x + s * 0.40, y + s * 0.61),
                "♪",
                Color::hex(0xffffff),
                clip,
            );
        }
        "search" => {
            frame.stroke(
                &[
                    Stroke::Circle(x + s * 0.45, y + s * 0.45, s * 0.14),
                    Stroke::Line(x + s * 0.55, y + s * 0.55, x + s * 0.68, y + s * 0.68),
                ],
                (s * 0.055).max(1.5),
                Color::hex(0xe5e7eb),
                clip,
            );
        }
        _ => {}
    }
}

fn draw_window_frame(
    frame: &mut Frame<'_>,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    title: &str,
    clip: Rect,
) {
    let win_rect = Rect::new(x, y, w, h);
    let covered = frame.covered(win_rect, 10.0);
    frame.shadow(
        win_rect,
        10.0,
        36.0,
        12.0,
        Color::hex(0x000000).alpha(0.55),
        Some(covered),
    );
    frame.rect_clipped(win_rect, 10.0, Color::hex(0x1e1e1e), clip);
    frame.rect_clipped(
        Rect::new(x, y, w, 39.0),
        [10.0, 10.0, 0.0, 0.0],
        Color::hex(0x2b2b2b),
        clip,
    );
    frame.text(
        Font::ui(13.5),
        (x + 18.0, y + 25.0),
        title,
        Color::hex(0xe5e7eb),
        clip,
    );
    let by = y + 20.0;
    frame.stroke(
        &[Stroke::Line(x + w - 114.0, by, x + w - 102.0, by)],
        1.4,
        Color::hex(0xd1d5db),
        clip,
    );
    frame.stroke(
        &[
            Stroke::Line(x + w - 72.0, by - 6.0, x + w - 60.0, by - 6.0),
            Stroke::Line(x + w - 60.0, by - 6.0, x + w - 60.0, by + 6.0),
            Stroke::Line(x + w - 60.0, by + 6.0, x + w - 72.0, by + 6.0),
            Stroke::Line(x + w - 72.0, by + 6.0, x + w - 72.0, by - 6.0),
        ],
        1.3,
        Color::hex(0xd1d5db),
        clip,
    );
    frame.stroke(
        &[
            Stroke::Line(x + w - 34.0, by - 6.0, x + w - 22.0, by + 6.0),
            Stroke::Line(x + w - 22.0, by - 6.0, x + w - 34.0, by + 6.0),
        ],
        1.4,
        Color::hex(0xd1d5db),
        clip,
    );
}

fn draw_code_editor(frame: &mut Frame<'_>, x: f32, y: f32, w: f32, h: f32, clip: Rect) {
    draw_window_frame(frame, x, y, w, h, "pacer.rs — kuku-stream — Code Editor", clip);

    // Activity bar + Explorer sidebar
    frame.rect_clipped(
        Rect::new(x, y + 39.0, 48.0, h - 57.0),
        0.0,
        Color::hex(0x333333),
        clip,
    );
    frame.rect_clipped(
        Rect::new(x + 48.0, y + 39.0, 225.0, h - 57.0),
        0.0,
        Color::hex(0x252526),
        clip,
    );
    for i in 0..5 {
        let col = if i == 0 {
            Color::hex(0xd4d4d4)
        } else {
            Color::hex(0x6b7280)
        };
        frame.rect_clipped(
            Rect::new(x + 13.0, y + 60.0 + i as f32 * 48.0, 21.0, 21.0),
            4.5,
            col,
            clip,
        );
    }

    frame.text(
        Font::ui(11.0).bold(),
        (x + 66.0, y + 68.0),
        "EXPLORER",
        Color::hex(0xbbbbbb),
        clip,
    );
    let tree = [
        ("▾ kuku-stream", false),
        ("  ▾ src", false),
        ("      capture.rs", false),
        ("      encoder.rs", false),
        ("      pacer.rs", true),
        ("      transport.rs", false),
        ("  ▸ tests", false),
        ("    Cargo.toml", false),
        ("    README.md", false),
    ];
    for (i, (label, active)) in tree.iter().enumerate() {
        let ry = y + 84.0 + i as f32 * 25.5;
        if *active {
            frame.rect_clipped(
                Rect::new(x + 48.0, ry, 225.0, 25.5),
                0.0,
                Color::hex(0x37373d),
                clip,
            );
        }
        frame.text(
            Font::ui(12.0),
            (x + 66.0, ry + 18.0),
            label,
            if *active {
                Color::hex(0xffffff)
            } else {
                Color::hex(0xcccccc)
            },
            clip,
        );
    }

    // Tabs
    frame.rect_clipped(
        Rect::new(x + 273.0, y + 39.0, w - 273.0, 33.0),
        0.0,
        Color::hex(0x2d2d2d),
        clip,
    );
    frame.rect_clipped(
        Rect::new(x + 273.0, y + 39.0, 128.0, 33.0),
        0.0,
        Color::hex(0x1e1e1e),
        clip,
    );
    frame.text(
        Font::ui(11.5),
        (x + 291.0, y + 60.0),
        "pacer.rs",
        Color::hex(0xffffff),
        clip,
    );
    frame.text(
        Font::ui(11.5),
        (x + 418.0, y + 60.0),
        "encoder.rs",
        Color::hex(0x9ca3af),
        clip,
    );

    // Syntax-highlighted Rust lines
    let rust_lines: &[&[(&str, u32)]] = &[
        &[
            ("use ", 0xc586c0),
            ("kuku_proto", 0x4ec9b0),
            ("::{Frame, ", 0xd4d4d4),
            ("SessionConfig", 0x4ec9b0),
            ("};", 0xd4d4d4),
        ],
        &[
            ("use ", 0xc586c0),
            ("std::time::", 0xd4d4d4),
            ("Instant", 0x4ec9b0),
            (";", 0xd4d4d4),
        ],
        &[],
        &[(
            "/// Adaptive pacer keeps the stream under the RTT budget.",
            0x6a9955,
        )],
        &[
            ("pub struct ", 0x569cd6),
            ("FramePacer", 0x4ec9b0),
            (" {", 0xd4d4d4),
        ],
        &[
            ("    target_fps", 0x9cdcfe),
            (": ", 0xd4d4d4),
            ("u32", 0x4ec9b0),
            (",", 0xd4d4d4),
        ],
        &[
            ("    budget_ms", 0x9cdcfe),
            (": ", 0xd4d4d4),
            ("f32", 0x4ec9b0),
            (",", 0xd4d4d4),
        ],
        &[
            ("    last_sent", 0x9cdcfe),
            (": ", 0xd4d4d4),
            ("Instant", 0x4ec9b0),
            (",", 0xd4d4d4),
        ],
        &[("}", 0xd4d4d4)],
        &[],
        &[
            ("impl ", 0x569cd6),
            ("FramePacer", 0x4ec9b0),
            (" {", 0xd4d4d4),
        ],
        &[
            ("    pub fn ", 0x569cd6),
            ("new", 0xdcdcaa),
            ("(cfg: &", 0xd4d4d4),
            ("SessionConfig", 0x4ec9b0),
            (") -> ", 0xd4d4d4),
            ("Self", 0x4ec9b0),
            (" {", 0xd4d4d4),
        ],
        &[
            ("        let ", 0x569cd6),
            ("budget_ms", 0x9cdcfe),
            (" = ", 0xd4d4d4),
            ("1000.0", 0xb5cea8),
            (" / cfg.fps ", 0xd4d4d4),
            ("as ", 0x569cd6),
            ("f32", 0x4ec9b0),
            (";", 0xd4d4d4),
        ],
        &[
            ("        Self", 0x4ec9b0),
            (" { target_fps: cfg.fps, budget_ms, last_sent: ", 0xd4d4d4),
            ("Instant", 0x4ec9b0),
            ("::now() }", 0xd4d4d4),
        ],
        &[("    }", 0xd4d4d4)],
        &[],
        &[
            ("    pub fn ", 0x569cd6),
            ("should_send", 0xdcdcaa),
            ("(&", 0xd4d4d4),
            ("mut ", 0x569cd6),
            ("self", 0x569cd6),
            (", frame: &", 0xd4d4d4),
            ("Frame", 0x4ec9b0),
            (") -> ", 0xd4d4d4),
            ("bool", 0x4ec9b0),
            (" {", 0xd4d4d4),
        ],
        &[
            ("        let ", 0x569cd6),
            ("elapsed", 0x9cdcfe),
            (" = ", 0xd4d4d4),
            ("self", 0x569cd6),
            (".last_sent.elapsed().as_secs_f32() * ", 0xd4d4d4),
            ("1000.0", 0xb5cea8),
            (";", 0xd4d4d4),
        ],
        &[
            ("        if ", 0xc586c0),
            ("frame.is_keyframe() || elapsed >= ", 0xd4d4d4),
            ("self", 0x569cd6),
            (".budget_ms {", 0xd4d4d4),
        ],
        &[
            ("            self", 0x569cd6),
            (".last_sent = ", 0xd4d4d4),
            ("Instant", 0x4ec9b0),
            ("::now();", 0xd4d4d4),
        ],
        &[
            ("            return ", 0xc586c0),
            ("true", 0x569cd6),
            (";", 0xd4d4d4),
        ],
        &[("        }", 0xd4d4d4)],
        &[("        false", 0x569cd6)],
        &[("    }", 0xd4d4d4)],
        &[("}", 0xd4d4d4)],
    ];

    let lh = 22.0;
    let mono_font = Font::mono(12.5);
    for (i, parts) in rust_lines.iter().enumerate() {
        let ly = y + 99.0 + i as f32 * lh;
        if ly > y + h - 195.0 {
            break;
        }
        frame.text(
            Font::mono(12.0),
            (x + 288.0, ly),
            &format!("{:>2}", i + 1),
            Color::hex(0x6e7681),
            clip,
        );
        let mut cx = x + 330.0;
        for &(token, hex) in *parts {
            cx = frame.text(mono_font, (cx, ly), token, Color::hex(hex), clip);
        }
    }

    // Integrated terminal panel
    let py = y + h - 172.0;
    frame.rect_clipped(
        Rect::new(x + 273.0, py, w - 273.0, 154.0),
        0.0,
        Color::hex(0x181818),
        clip,
    );
    frame.rect_clipped(
        Rect::new(x + 273.0, py, w - 273.0, 1.0),
        0.0,
        Color::hex(0x2b2b2b),
        clip,
    );
    frame.text(
        Font::ui(10.5).bold(),
        (x + 291.0, py + 24.0),
        "TERMINAL",
        Color::hex(0xe5e7eb),
        clip,
    );
    frame.text(
        Font::ui(10.5),
        (x + 375.0, py + 24.0),
        "PROBLEMS   OUTPUT   DEBUG CONSOLE",
        Color::hex(0x8b949e),
        clip,
    );
    frame.text(
        Font::mono(12.0),
        (x + 291.0, py + 50.0),
        "PS C:\\dev\\kuku-stream> cargo test --release",
        Color::hex(0xd4d4d4),
        clip,
    );
    frame.text(
        Font::mono(12.0),
        (x + 291.0, py + 70.0),
        "   Compiling kuku-stream v0.4.2 (C:\\dev\\kuku-stream)",
        Color::hex(0x4ade80),
        clip,
    );

    // Status bar
    frame.rect_clipped(
        Rect::new(x, y + h - 18.0, w, 18.0),
        [0.0, 0.0, 10.0, 10.0],
        Color::hex(0x0e639c),
        clip,
    );
    frame.text(
        Font::ui(10.0),
        (x + 12.0, y + h - 5.0),
        "  main ✓   Rust   Ln 17, Col 42   UTF-8   LF",
        Color::hex(0xffffff),
        clip,
    );
}

fn draw_file_explorer(frame: &mut Frame<'_>, x: f32, y: f32, w: f32, h: f32, clip: Rect) {
    draw_window_frame(frame, x, y, w, h, "Downloads — File Explorer", clip);
    frame.rect_clipped(
        Rect::new(x, y + 39.0, w, h - 39.0),
        [0.0, 0.0, 10.0, 10.0],
        Color::hex(0x202020),
        clip,
    );
    // Toolbar
    frame.rect_clipped(
        Rect::new(x, y + 39.0, w, 42.0),
        0.0,
        Color::hex(0x2a2a2a),
        clip,
    );
    frame.rect_clipped(
        Rect::new(x + 112.0, y + 48.0, w - 248.0, 24.0),
        5.0,
        Color::hex(0x1b1b1b),
        clip,
    );
    frame.text(
        Font::ui(11.5),
        (x + 124.0, y + 64.0),
        "This PC  ›  Downloads",
        Color::hex(0xd1d5db),
        clip,
    );
    frame.rect_clipped(
        Rect::new(x + w - 124.0, y + 48.0, 110.0, 24.0),
        5.0,
        Color::hex(0x1b1b1b),
        clip,
    );
    frame.text(
        Font::ui(11.5),
        (x + w - 112.0, y + 64.0),
        "Search",
        Color::hex(0x6b7280),
        clip,
    );

    // Nav pane
    frame.rect_clipped(
        Rect::new(x, y + 81.0, 142.0, h - 81.0),
        [0.0, 0.0, 0.0, 10.0],
        Color::hex(0x1c1c1c),
        clip,
    );
    let nav = ["Home", "Desktop", "Downloads", "Documents", "Pictures", "This PC"];
    for (i, label) in nav.iter().enumerate() {
        let ny = y + 93.0 + i as f32 * 30.0;
        if i == 2 {
            frame.rect_clipped(
                Rect::new(x + 8.0, ny, 126.0, 25.0),
                5.0,
                Color::hex(0x2f3542),
                clip,
            );
        }
        draw_win_icon(frame, "folder", x + 12.0, ny - 2.0, 27.0, clip);
        frame.text(
            Font::ui(11.5),
            (x + 44.0, ny + 17.0),
            label,
            Color::hex(0xe5e7eb),
            clip,
        );
    }

    // File list headers + rows
    frame.text(
        Font::ui(10.5).bold(),
        (x + 160.0, y + 106.0),
        "Name",
        Color::hex(0x9ca3af),
        clip,
    );
    frame.text(
        Font::ui(10.5).bold(),
        (x + w - 224.0, y + 106.0),
        "Date modified",
        Color::hex(0x9ca3af),
        clip,
    );
    frame.text(
        Font::ui(10.5).bold(),
        (x + w - 82.0, y + 106.0),
        "Size",
        Color::hex(0x9ca3af),
        clip,
    );

    let files = [
        ("kuku-remote-0.1.9-x64.msi", "Today 10:12", "41.8 MB", 0x93c5fd),
        ("scene-capture-4k.mp4", "Today 09:47", "812 MB", 0xa78bfa),
        ("project-backup-2026-12.zip", "Yesterday", "1.86 GB", 0xfacc15),
        ("release-notes-0.1.9.pdf", "Yesterday", "1.2 MB", 0xf87171),
        ("kuku-remote-full-0.1.9.apk", "Mon", "25.3 MB", 0x4ade80),
        ("wallpaper-bloom.png", "Mon", "6.4 MB", 0x38bdf8),
    ];
    for (i, (name, modified, size, dot_hex)) in files.iter().enumerate() {
        let ry = y + 120.0 + i as f32 * 33.0;
        if ry + 30.0 > y + h {
            break;
        }
        if i == 1 {
            frame.rect_clipped(
                Rect::new(x + 150.0, ry, w - 160.0, 30.0),
                5.0,
                Color::hex(0x26303f),
                clip,
            );
        }
        frame.rect_clipped(
            Rect::new(x + 160.0, ry + 7.0, 15.0, 16.0),
            2.5,
            Color::hex(*dot_hex),
            clip,
        );
        frame.text(
            Font::ui(11.5),
            (x + 184.0, ry + 20.0),
            name,
            Color::hex(0xe5e7eb),
            clip,
        );
        frame.text(
            Font::ui(11.5),
            (x + w - 224.0, ry + 20.0),
            modified,
            Color::hex(0x9ca3af),
            clip,
        );
        frame.text(
            Font::ui(11.5),
            (x + w - 82.0, ry + 20.0),
            size,
            Color::hex(0x9ca3af),
            clip,
        );
    }
}

struct TermPatchApp {
    pct: f32,
}

impl App for TermPatchApp {
    fn ui(&mut self, ui: &mut Ui<'_>) {
        ui.custom_area(TERM_PATCH_TAG, Sizing::FILL, Sizing::FILL)
            .opaque();
    }

    fn paint(&mut self, tag: u32, frame: &mut Frame<'_>, rect: Rect) {
        if tag != TERM_PATCH_TAG {
            return;
        }
        frame.rect_clipped(rect, 0.0, Color::hex(0x181818), rect);
        frame.text(
            Font::mono(12.0).bold(),
            (8.0, 18.0),
            "    Building",
            Color::hex(0x22d3ee),
            rect,
        );
        let bar_x = 112.0;
        let bar_w = 390.0;
        frame.rect_clipped(
            Rect::new(bar_x, 7.0, bar_w, 12.0),
            2.0,
            Color::hex(0x30363d),
            rect,
        );
        frame.rect_clipped(
            Rect::new(bar_x, 7.0, (bar_w * self.pct).max(4.0), 12.0),
            2.0,
            Color::hex(0x4ade80),
            rect,
        );
        let done = (self.pct * 214.0).round() as u32;
        frame.text(
            Font::mono(12.0),
            (bar_x + bar_w + 18.0, 18.0),
            &format!("{done}/214: kuku-stream(test)"),
            Color::hex(0xd4d4d4),
            rect,
        );
        if self.pct > 0.72 {
            frame.text(
                Font::mono(12.0),
                (8.0, 42.0),
                "     Running 38 tests (kuku_stream::tests)",
                Color::hex(0xd4d4d4),
                rect,
            );
        }
    }
}

struct ClockPatchApp {
    time_label: String,
    date_label: String,
}

impl App for ClockPatchApp {
    fn ui(&mut self, ui: &mut Ui<'_>) {
        ui.custom_area(CLOCK_PATCH_TAG, Sizing::FILL, Sizing::FILL)
            .opaque();
    }

    fn paint(&mut self, tag: u32, frame: &mut Frame<'_>, rect: Rect) {
        if tag != CLOCK_PATCH_TAG {
            return;
        }
        // Match taskbar tint seamlessly
        frame.rect_clipped(rect, 0.0, Color::hex(0x161c28), rect);
        frame.text(
            Font::ui(12.0),
            (72.0, 20.0),
            &self.time_label,
            Color::hex(0xffffff),
            rect,
        );
        frame.text(
            Font::ui(11.0),
            (40.0, 38.0),
            &self.date_label,
            Color::hex(0xd1d5db),
            rect,
        );
    }
}

pub fn draw_arrow_cursor(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    cx: f32,
    cy: f32,
    scale: f32,
    dark_fill: bool,
) {
    let verts: [(f32, f32); 7] = [
        (0.0, 0.0),
        (0.0, 18.0),
        (4.5, 13.8),
        (7.8, 21.2),
        (10.6, 19.8),
        (7.3, 12.6),
        (13.0, 12.6),
    ];
    let poly: Vec<(f32, f32)> = verts
        .iter()
        .map(|&(vx, vy)| (cx + vx * scale, cy + vy * scale))
        .collect();
    let min_x = (cx.floor() as i32 - 2).max(0) as u32;
    let max_x = ((cx + 15.0 * scale).ceil() as i32 + 2).min(width as i32 - 1) as u32;
    let min_y = (cy.floor() as i32 - 2).max(0) as u32;
    let max_y = ((cy + 23.0 * scale).ceil() as i32 + 2).min(height as i32 - 1) as u32;

    let (fill_rgb, border_rgb) = if dark_fill {
        ([17u8, 24u8, 39u8], [255u8, 255u8, 255u8])
    } else {
        ([255u8, 255u8, 255u8], [20u8, 20u8, 24u8])
    };

    for y in min_y..=max_y {
        for x in min_x..=max_x {
            let px = x as f32 + 0.5;
            let py = y as f32 + 0.5;
            let inside = point_in_poly(px, py, &poly);
            let dist = min_edge_dist(px, py, &poly);
            let idx = (y as usize * width as usize + x as usize) * 4;
            if inside {
                let rgb = if dist < 1.25 * scale { border_rgb } else { fill_rgb };
                rgba[idx] = rgb[0];
                rgba[idx + 1] = rgb[1];
                rgba[idx + 2] = rgb[2];
                rgba[idx + 3] = 255;
            } else if dist < 1.8 * scale {
                let alpha = ((1.0 - dist / (1.8 * scale)) * 0.42).clamp(0.0, 1.0);
                rgba[idx] = ((rgba[idx] as f32) * (1.0 - alpha)) as u8;
                rgba[idx + 1] = ((rgba[idx + 1] as f32) * (1.0 - alpha)) as u8;
                rgba[idx + 2] = ((rgba[idx + 2] as f32) * (1.0 - alpha)) as u8;
            }
        }
    }
}

fn point_in_poly(px: f32, py: f32, poly: &[(f32, f32)]) -> bool {
    let mut inside = false;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        let (xi, yi) = poly[i];
        let (xj, yj) = poly[j];
        let intersect =
            ((yi > py) != (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi + 1e-6) + xi);
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn min_edge_dist(px: f32, py: f32, poly: &[(f32, f32)]) -> f32 {
    let mut best = f32::MAX;
    for i in 0..poly.len() {
        let (ax, ay) = poly[i];
        let (bx, by) = poly[(i + 1) % poly.len()];
        let dx = bx - ax;
        let dy = by - ay;
        let len_sq = dx * dx + dy * dy;
        let t = if len_sq > 1e-6 {
            (((px - ax) * dx + (py - ay) * dy) / len_sq).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let proj_x = ax + t * dx;
        let proj_y = ay + t * dy;
        let d = ((px - proj_x).powi(2) + (py - proj_y).powi(2)).sqrt();
        best = best.min(d);
    }
    best
}

pub struct SyntheticDesktopCompositor {
    static_rgba: Vec<u8>,
    term_target: Offscreen,
    term_ctx: Context,
    clock_target: Offscreen,
    clock_ctx: Context,
}

impl SyntheticDesktopCompositor {
    pub fn new() -> Result<Self, cpui::Error> {
        let fonts = FontSet::default();
        let mut static_target =
            Offscreen::with_fonts(DESKTOP_W as f32, DESKTOP_H as f32, 1.0, &fonts)?;
        let mut static_ctx = Context::new(Theme::dark());
        static_ctx.set_text_antialias(cpui::TextAntialias::Grayscale);
        let mut static_app = StaticDesktopApp;
        static_ctx.frame(&mut static_target, &mut static_app);
        let static_rgba = snapshot_argb_to_rgba(&static_target.snapshot().pixels);

        let term_target =
            Offscreen::with_fonts(TERM_PATCH_W as f32, TERM_PATCH_H as f32, 1.0, &fonts)?;
        let mut term_ctx = Context::new(Theme::dark());
        term_ctx.set_text_antialias(cpui::TextAntialias::Grayscale);

        let clock_target =
            Offscreen::with_fonts(CLOCK_PATCH_W as f32, CLOCK_PATCH_H as f32, 1.0, &fonts)?;
        let mut clock_ctx = Context::new(Theme::dark());
        clock_ctx.set_text_antialias(cpui::TextAntialias::Grayscale);

        Ok(Self {
            static_rgba,
            term_target,
            term_ctx,
            clock_target,
            clock_ctx,
        })
    }

    pub fn render_frame(&mut self, t_ms: u64) -> Vec<u8> {
        let mut buf = self.static_rgba.clone();

        // 1. Terminal progress bar patch
        let pct = ((t_ms % 9_000) as f32) / 9_000.0;
        let mut term_app = TermPatchApp { pct };
        self.term_target.invalidate();
        self.term_ctx.frame(&mut self.term_target, &mut term_app);
        blit_patch(
            &mut buf,
            DESKTOP_W,
            TERM_PATCH_X,
            TERM_PATCH_Y,
            TERM_PATCH_W,
            TERM_PATCH_H,
            &self.term_target.snapshot().pixels,
        );

        // 2. Taskbar clock patch
        let total_mins = 10 * 60 + 24 + (t_ms / 60_000) as u32;
        let hh = (total_mins / 60) % 24;
        let mm = total_mins % 60;
        let mut clock_app = ClockPatchApp {
            time_label: format!("{hh:02}:{mm:02}"),
            date_label: "12/14/2026".to_owned(),
        };
        self.clock_target.invalidate();
        self.clock_ctx
            .frame(&mut self.clock_target, &mut clock_app);
        blit_patch(
            &mut buf,
            DESKTOP_W,
            CLOCK_PATCH_X,
            CLOCK_PATCH_Y,
            CLOCK_PATCH_W,
            CLOCK_PATCH_H,
            &self.clock_target.snapshot().pixels,
        );

        // 3. Blinking editor caret
        if (t_ms / 530).is_multiple_of(2) {
            for dy in 0..19 {
                let y = CARET_Y + dy;
                for dx in 0..2 {
                    let x = CARET_X + dx;
                    let off = (y * DESKTOP_W as usize + x) * 4;
                    buf[off] = 174;
                    buf[off + 1] = 175;
                    buf[off + 2] = 173;
                    buf[off + 3] = 255;
                }
            }
        }

        // 4. Smooth remote desktop cursor (kept over File Explorer / editor right side)
        let t = t_ms as f32;
        let cx = DESKTOP_W as f32 * 0.62
            + (t / 1700.0).sin() * (DESKTOP_W as f32 * 0.14)
            + (t / 610.0).sin() * 22.0;
        let cy = DESKTOP_H as f32 * 0.46 + (t / 2300.0).cos() * (DESKTOP_H as f32 * 0.16);
        draw_arrow_cursor(&mut buf, DESKTOP_W, DESKTOP_H, cx, cy, 1.3, false);

        buf
    }
}

pub struct DemoWin11Host {
    staging_dir: PathBuf,
    frame_seq: AtomicU32,
    latest_rgba: Mutex<Arc<Vec<u8>>>,
    frame_notify: Notify,
    stop: AtomicBool,
}

impl DemoWin11Host {
    pub fn start(staging_dir: PathBuf) -> Result<Arc<Self>, String> {
        let host = Arc::new(Self {
            staging_dir,
            frame_seq: AtomicU32::new(1),
            latest_rgba: Mutex::new(Arc::new(Vec::new())),
            frame_notify: Notify::new(),
            stop: AtomicBool::new(false),
        });

        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);
        let worker_host = Arc::clone(&host);
        std::thread::Builder::new()
            .name("kuku-lite-demo-win11".to_owned())
            .spawn(move || {
                let mut comp = match SyntheticDesktopCompositor::new() {
                    Ok(c) => c,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err.to_string()));
                        return;
                    }
                };
                let initial = Arc::new(comp.render_frame(1_800));
                if let Ok(mut guard) = worker_host.latest_rgba.lock() {
                    *guard = initial;
                }
                let _ = ready_tx.send(Ok(()));

                let started = Instant::now();
                while !worker_host.stop.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(33));
                    let t_ms = 1_800 + started.elapsed().as_millis() as u64;
                    let rgba = Arc::new(comp.render_frame(t_ms));
                    if let Ok(mut guard) = worker_host.latest_rgba.lock() {
                        *guard = rgba;
                    }
                    worker_host.frame_seq.fetch_add(1, Ordering::Release);
                    worker_host.frame_notify.notify_waiters();
                }
            })
            .map_err(|e| format!("spawn demo desktop worker: {e}"))?;

        ready_rx
            .recv()
            .map_err(|_| "demo desktop worker exited before init".to_owned())??;

        Ok(host)
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

impl RemoteHostBackend for DemoWin11Host {
    fn host_identity(&self) -> (String, String, String) {
        (
            "demo-win11".to_owned(),
            "Alex-Workstation".to_owned(),
            "windows".to_owned(),
        )
    }

    fn requires_pin(&self) -> bool {
        false
    }

    fn verify_pin(&self, _pin: Option<&str>) -> bool {
        true
    }

    fn requires_verification_for(
        &self,
        _client_account_uid: Option<&str>,
        _is_self_hosted: bool,
        _is_lan: bool,
    ) -> bool {
        false
    }

    fn staging_dir(&self) -> PathBuf {
        self.staging_dir.clone()
    }

    fn list_targets(&self) -> Vec<RemoteTargetSummary> {
        vec![RemoteTargetSummary {
            id: "display-0".to_owned(),
            name: "Primary Display".to_owned(),
            status: "running".to_owned(),
            resolution: (DESKTOP_W, DESKTOP_H),
            refresh_rate: 60,
            android_api: None,
            capabilities: TargetCapabilities::for_desktop_host(
                RemoteNodeKind::WindowsDesktop,
                1,
                60,
            ),
            battery_percent: None,
        }]
    }

    fn start_target(&self, _target_id: &str) -> Result<(), String> {
        Ok(())
    }

    fn stop_target(&self, _target_id: &str) -> Result<(), String> {
        Ok(())
    }

    fn clone_target(&self, _target_id: &str, _new_name: Option<&str>) -> Result<String, String> {
        Err("unsupported".to_owned())
    }

    fn list_apps(&self, _target_id: &str) -> Result<Vec<RemoteAppEntry>, String> {
        Ok(Vec::new())
    }

    fn launch_app(
        &self,
        _target_id: &str,
        _package_name: &str,
        _auto_start: bool,
        _orientation: Option<&str>,
    ) -> Result<String, String> {
        Ok("ok".to_owned())
    }

    fn install_staged_package(
        &self,
        _target_id: &str,
        _package_path: &Path,
        _auto_launch: bool,
    ) -> Result<(Option<String>, String), String> {
        Ok((None, "ok".to_owned()))
    }

    fn get_clipboard(&self, _target_id: &str) -> Result<String, String> {
        Ok("cargo test --release -p kuku-stream".to_owned())
    }

    fn set_clipboard(&self, _target_id: &str, _text: &str) -> Result<(), String> {
        Ok(())
    }

    fn latest_frame_seq(&self, _target_id: &str) -> Option<u32> {
        Some(self.frame_seq.load(Ordering::Acquire))
    }

    fn latest_rgba_frame(&self, _target_id: &str) -> Option<(u32, u32, u32, u16, Arc<Vec<u8>>)> {
        let seq = self.frame_seq.load(Ordering::Acquire);
        let rgba = self.latest_rgba.lock().ok().map(|g| Arc::clone(&*g))?;
        Some((DESKTOP_W, DESKTOP_H, seq, 0, rgba))
    }

    fn frame_notify(&self) -> Option<&Notify> {
        Some(&self.frame_notify)
    }

    fn dispatch_input(&self, _target_id: &str, _packet: KrpInputPacket) -> Result<(), String> {
        Ok(())
    }
}
