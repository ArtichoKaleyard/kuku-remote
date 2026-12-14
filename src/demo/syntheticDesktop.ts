/**
 * Synthetic remote desktops for the README demo runtime.
 *
 * Draws convincing, fully fictional desktop scenes with Canvas 2D so the real
 * stage renderer, Bento snapshots and Screen Wall tiles have live pixels to show
 * without any remote host. Static layers are cached; only the clock, cursor and
 * progress bars are redrawn per frame.
 */

export type DemoSceneKind = "windows" | "macos" | "android" | "vm" | "server";

type Ctx = CanvasRenderingContext2D;

const FONT = '"Inter Variable", "Segoe UI", -apple-system, system-ui, sans-serif';
const MONO = '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace';

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function ctx2d(c: HTMLCanvasElement, readback = false): Ctx {
  const ctx = c.getContext("2d", readback ? { willReadFrequently: true } : undefined);
  if (!ctx) throw new Error("canvas 2d unavailable");
  return ctx;
}

function rr(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function fillRR(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient) {
  rr(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

function text(ctx: Ctx, s: string, x: number, y: number, size: number, color: string, weight = 400, font = FONT, align: CanvasTextAlign = "left") {
  ctx.font = `${weight} ${size}px ${font}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(s, x, y);
}

function shadow(ctx: Ctx, blur: number, oy: number, color = "rgba(0,0,0,0.45)") {
  ctx.shadowColor = color;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = oy;
  ctx.shadowOffsetX = 0;
}

function noShadow(ctx: Ctx) {
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

function clockText(date: Date, seconds = false): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return seconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
}

function drawArrowCursor(ctx: Ctx, x: number, y: number, s: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  shadow(ctx, 4, 1, "rgba(0,0,0,0.35)");
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 22);
  ctx.lineTo(5.5, 17);
  ctx.lineTo(9.5, 26);
  ctx.lineTo(13, 24.5);
  ctx.lineTo(9, 15.5);
  ctx.lineTo(16, 15.5);
  ctx.closePath();
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  noShadow(ctx);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = "#111111";
  ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Windows 11-style desktop (design space 2560×1440)
// ---------------------------------------------------------------------------

const RUST_LINES: Array<Array<[string, string]>> = [
  [["use ", "#c586c0"], ["kuku_proto", "#4ec9b0"], ["::{Frame, ", "#d4d4d4"], ["SessionConfig", "#4ec9b0"], ["};", "#d4d4d4"]],
  [["use ", "#c586c0"], ["std::time::", "#d4d4d4"], ["Instant", "#4ec9b0"], [";", "#d4d4d4"]],
  [],
  [["/// Adaptive pacer keeps the stream under the RTT budget.", "#6a9955"]],
  [["pub struct ", "#569cd6"], ["FramePacer", "#4ec9b0"], [" {", "#d4d4d4"]],
  [["    target_fps", "#9cdcfe"], [": ", "#d4d4d4"], ["u32", "#4ec9b0"], [",", "#d4d4d4"]],
  [["    budget_ms", "#9cdcfe"], [": ", "#d4d4d4"], ["f32", "#4ec9b0"], [",", "#d4d4d4"]],
  [["    last_sent", "#9cdcfe"], [": ", "#d4d4d4"], ["Instant", "#4ec9b0"], [",", "#d4d4d4"]],
  [["}", "#d4d4d4"]],
  [],
  [["impl ", "#569cd6"], ["FramePacer", "#4ec9b0"], [" {", "#d4d4d4"]],
  [["    pub fn ", "#569cd6"], ["new", "#dcdcaa"], ["(cfg: &", "#d4d4d4"], ["SessionConfig", "#4ec9b0"], [") -> ", "#d4d4d4"], ["Self", "#4ec9b0"], [" {", "#d4d4d4"]],
  [["        Self", "#4ec9b0"], [" { target_fps: cfg.fps, budget_ms: ", "#d4d4d4"], ["1000.0", "#b5cea8"], [" / cfg.fps ", "#d4d4d4"], ["as ", "#569cd6"], ["f32", "#4ec9b0"], [", last_sent: ", "#d4d4d4"], ["Instant", "#4ec9b0"], ["::now() }", "#d4d4d4"]],
  [["    }", "#d4d4d4"]],
  [],
  [["    pub fn ", "#569cd6"], ["should_send", "#dcdcaa"], ["(&", "#d4d4d4"], ["mut ", "#569cd6"], ["self", "#569cd6"], [", frame: &", "#d4d4d4"], ["Frame", "#4ec9b0"], [") -> ", "#d4d4d4"], ["bool", "#4ec9b0"], [" {", "#d4d4d4"]],
  [["        let ", "#569cd6"], ["elapsed", "#9cdcfe"], [" = ", "#d4d4d4"], ["self", "#569cd6"], [".last_sent.elapsed().as_secs_f32() * ", "#d4d4d4"], ["1000.0", "#b5cea8"], [";", "#d4d4d4"]],
  [["        if ", "#c586c0"], ["frame.is_keyframe() || elapsed >= ", "#d4d4d4"], ["self", "#569cd6"], [".budget_ms {", "#d4d4d4"]],
  [["            self", "#569cd6"], [".last_sent = ", "#d4d4d4"], ["Instant", "#4ec9b0"], ["::now();", "#d4d4d4"]],
  [["            return ", "#c586c0"], ["true", "#569cd6"], [";", "#d4d4d4"]],
  [["        }", "#d4d4d4"]],
  [["        false", "#569cd6"]],
  [["    }", "#d4d4d4"]],
  [["}", "#d4d4d4"]],
];

function drawWin11Wallpaper(ctx: Ctx, W: number, H: number) {
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, "#0b1d3a");
  g.addColorStop(0.5, "#123a73");
  g.addColorStop(1, "#071327");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // Soft "bloom" petals
  const cx = W * 0.56;
  const cy = H * 0.52;
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 0.3;
    const px = cx + Math.cos(a) * H * 0.12;
    const py = cy + Math.sin(a) * H * 0.12;
    const rg = ctx.createRadialGradient(px, py, 0, px, py, H * 0.36);
    rg.addColorStop(0, i % 2 ? "rgba(96,165,250,0.42)" : "rgba(56,189,248,0.36)");
    rg.addColorStop(1, "rgba(37,99,235,0)");
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.ellipse(px, py, H * 0.38, H * 0.16, a, 0, Math.PI * 2);
    ctx.fill();
  }
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, H * 0.22);
  core.addColorStop(0, "rgba(191,219,254,0.55)");
  core.addColorStop(1, "rgba(191,219,254,0)");
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, W, H);
}

function drawWinIcon(ctx: Ctx, kind: string, x: number, y: number, s: number) {
  ctx.save();
  switch (kind) {
    case "start": {
      const q = s * 0.21;
      const gap = s * 0.04;
      const ox = x + (s - (q * 2 + gap)) / 2;
      const oy = y + (s - (q * 2 + gap)) / 2;
      const g = ctx.createLinearGradient(ox, oy, ox + q * 2, oy + q * 2);
      g.addColorStop(0, "#60a5fa");
      g.addColorStop(1, "#2563eb");
      ctx.fillStyle = g;
      ctx.fillRect(ox, oy, q, q);
      ctx.fillRect(ox + q + gap, oy, q, q);
      ctx.fillRect(ox, oy + q + gap, q, q);
      ctx.fillRect(ox + q + gap, oy + q + gap, q, q);
      break;
    }
    case "folder":
      fillRR(ctx, x + s * 0.22, y + s * 0.3, s * 0.28, s * 0.12, s * 0.03, "#f59e0b");
      fillRR(ctx, x + s * 0.22, y + s * 0.36, s * 0.56, s * 0.36, s * 0.05, "#fbbf24");
      break;
    case "browser": {
      const g = ctx.createLinearGradient(x, y, x + s, y + s);
      g.addColorStop(0, "#22d3ee");
      g.addColorStop(1, "#16a34a");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x + s / 2, y + s / 2, s * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.beginPath();
      ctx.arc(x + s / 2 + s * 0.05, y + s / 2 + s * 0.04, s * 0.12, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "code":
      fillRR(ctx, x + s * 0.2, y + s * 0.2, s * 0.6, s * 0.6, s * 0.12, "#2563eb");
      text(ctx, "</>", x + s / 2, y + s * 0.6, s * 0.26, "#ffffff", 700, MONO, "center");
      break;
    case "terminal":
      fillRR(ctx, x + s * 0.2, y + s * 0.22, s * 0.6, s * 0.56, s * 0.08, "#1f2937");
      text(ctx, ">_", x + s * 0.3, y + s * 0.6, s * 0.24, "#e5e7eb", 700, MONO);
      break;
    case "kuku": {
      const g = ctx.createLinearGradient(x, y, x + s, y + s);
      g.addColorStop(0, "#0ea5e9");
      g.addColorStop(1, "#6366f1");
      fillRR(ctx, x + s * 0.2, y + s * 0.2, s * 0.6, s * 0.6, s * 0.16, g);
      text(ctx, "K", x + s / 2, y + s * 0.62, s * 0.32, "#ffffff", 800, FONT, "center");
      break;
    }
    case "music":
      fillRR(ctx, x + s * 0.2, y + s * 0.2, s * 0.6, s * 0.6, s * 0.3, "#ec4899");
      text(ctx, "♪", x + s / 2, y + s * 0.63, s * 0.34, "#ffffff", 700, FONT, "center");
      break;
    case "search":
      ctx.strokeStyle = "#e5e7eb";
      ctx.lineWidth = s * 0.06;
      ctx.beginPath();
      ctx.arc(x + s * 0.46, y + s * 0.46, s * 0.14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + s * 0.56, y + s * 0.56);
      ctx.lineTo(x + s * 0.68, y + s * 0.68);
      ctx.stroke();
      break;
  }
  ctx.restore();
}

function drawWinWindowFrame(ctx: Ctx, x: number, y: number, w: number, h: number, title: string, dark: boolean) {
  shadow(ctx, 60, 18, "rgba(0,0,0,0.55)");
  fillRR(ctx, x, y, w, h, 14, dark ? "#1e1e1e" : "#f3f4f6");
  noShadow(ctx);
  ctx.save();
  rr(ctx, x, y, w, h, 14);
  ctx.clip();
  ctx.fillStyle = dark ? "#2b2b2b" : "#e5e7eb";
  ctx.fillRect(x, y, w, 52);
  text(ctx, title, x + 24, y + 33, 18, dark ? "#e5e7eb" : "#111827", 500);
  // caption buttons
  const by = y + 26;
  ctx.strokeStyle = dark ? "#d1d5db" : "#374151";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x + w - 152, by);
  ctx.lineTo(x + w - 136, by);
  ctx.stroke();
  ctx.strokeRect(x + w - 96, by - 8, 16, 16);
  ctx.beginPath();
  ctx.moveTo(x + w - 46, by - 8);
  ctx.lineTo(x + w - 30, by + 8);
  ctx.moveTo(x + w - 30, by - 8);
  ctx.lineTo(x + w - 46, by + 8);
  ctx.stroke();
  ctx.restore();
}

function drawCodeEditor(ctx: Ctx, x: number, y: number, w: number, h: number) {
  drawWinWindowFrame(ctx, x, y, w, h, "pacer.rs — kuku-stream — Code Editor", true);
  ctx.save();
  rr(ctx, x, y, w, h, 14);
  ctx.clip();
  // activity bar + sidebar
  ctx.fillStyle = "#333333";
  ctx.fillRect(x, y + 52, 64, h - 52);
  ctx.fillStyle = "#252526";
  ctx.fillRect(x + 64, y + 52, 300, h - 52);
  for (let i = 0; i < 5; i++) {
    fillRR(ctx, x + 18, y + 80 + i * 64, 28, 28, 6, i === 0 ? "#d4d4d4" : "#6b7280");
  }
  text(ctx, "EXPLORER", x + 88, y + 92, 15, "#bbbbbb", 600);
  const tree = [
    ["▾ kuku-stream", "#cccccc"],
    ["  ▾ src", "#cccccc"],
    ["      capture.rs", "#cccccc"],
    ["      encoder.rs", "#cccccc"],
    ["      pacer.rs", "#ffffff"],
    ["      transport.rs", "#cccccc"],
    ["  ▸ tests", "#cccccc"],
    ["    Cargo.toml", "#cccccc"],
    ["    README.md", "#cccccc"],
  ];
  tree.forEach(([s, c], i) => {
    if (i === 4) {
      ctx.fillStyle = "#37373d";
      ctx.fillRect(x + 64, y + 112 + i * 34, 300, 34);
    }
    text(ctx, s, x + 88, y + 136 + i * 34, 16, c, 400);
  });
  // tabs
  ctx.fillStyle = "#2d2d2d";
  ctx.fillRect(x + 364, y + 52, w - 364, 44);
  ctx.fillStyle = "#1e1e1e";
  ctx.fillRect(x + 364, y + 52, 170, 44);
  text(ctx, "pacer.rs", x + 388, y + 80, 15, "#ffffff", 500);
  text(ctx, "encoder.rs", x + 558, y + 80, 15, "#9ca3af", 400);
  // code
  const lh = 30;
  RUST_LINES.forEach((parts, i) => {
    const ly = y + 132 + i * lh;
    if (ly > y + h - 260) return;
    text(ctx, String(i + 1).padStart(2, " "), x + 384, ly, 16, "#6e7681", 400, MONO);
    let cx = x + 440;
    ctx.font = `400 17px ${MONO}`;
    for (const [s, c] of parts) {
      ctx.fillStyle = c;
      ctx.textAlign = "left";
      ctx.fillText(s, cx, ly);
      cx += ctx.measureText(s).width;
    }
  });
  // terminal panel
  const py = y + h - 230;
  ctx.fillStyle = "#181818";
  ctx.fillRect(x + 364, py, w - 364, 206);
  ctx.fillStyle = "#2b2b2b";
  ctx.fillRect(x + 364, py, w - 364, 1);
  text(ctx, "TERMINAL", x + 388, py + 32, 14, "#e5e7eb", 600);
  text(ctx, "PROBLEMS   OUTPUT   DEBUG CONSOLE", x + 500, py + 32, 14, "#8b949e", 500);
  text(ctx, "PS C:\\dev\\kuku-stream> cargo test --release", x + 388, py + 72, 16, "#d4d4d4", 400, MONO);
  text(ctx, "   Compiling kuku-stream v0.4.2 (C:\\dev\\kuku-stream)", x + 388, py + 100, 16, "#4ade80", 400, MONO);
  // status bar
  ctx.fillStyle = "#0e639c";
  ctx.fillRect(x, y + h - 24, w, 24);
  text(ctx, "  main ✓   Rust   Ln 17, Col 42   UTF-8   LF", x + 12, y + h - 7, 13, "#ffffff", 500);
  ctx.restore();
}

function drawExplorer(ctx: Ctx, x: number, y: number, w: number, h: number) {
  drawWinWindowFrame(ctx, x, y, w, h, "Downloads — File Explorer", true);
  ctx.save();
  rr(ctx, x, y, w, h, 14);
  ctx.clip();
  ctx.fillStyle = "#202020";
  ctx.fillRect(x, y + 52, w, h - 52);
  // toolbar
  ctx.fillStyle = "#2a2a2a";
  ctx.fillRect(x, y + 52, w, 56);
  fillRR(ctx, x + 150, y + 64, w - 330, 32, 6, "#1b1b1b");
  text(ctx, "This PC  ›  Downloads", x + 166, y + 86, 15, "#d1d5db");
  fillRR(ctx, x + w - 166, y + 64, 146, 32, 6, "#1b1b1b");
  text(ctx, "Search", x + w - 150, y + 86, 15, "#6b7280");
  // nav pane
  ctx.fillStyle = "#1c1c1c";
  ctx.fillRect(x, y + 108, 190, h - 108);
  ["Home", "Desktop", "Downloads", "Documents", "Pictures", "This PC"].forEach((s, i) => {
    if (i === 2) fillRR(ctx, x + 10, y + 124 + i * 40, 170, 34, 6, "#2f3542");
    drawWinIcon(ctx, "folder", x + 18, y + 122 + i * 40, 36);
    text(ctx, s, x + 60, y + 148 + i * 40, 15, "#e5e7eb");
  });
  const files: Array<[string, string, string]> = [
    ["kuku-remote-0.1.9-x64.msi", "Today 10:12", "41.8 MB"],
    ["scene-capture-4k.mp4", "Today 09:47", "812 MB"],
    ["project-backup-2026-12.zip", "Yesterday", "1.86 GB"],
    ["release-notes-0.1.9.pdf", "Yesterday", "1.2 MB"],
    ["kuku-remote-full-0.1.9.apk", "Mon", "25.3 MB"],
    ["wallpaper-bloom.png", "Mon", "6.4 MB"],
  ];
  text(ctx, "Name", x + 214, y + 142, 14, "#9ca3af", 600);
  text(ctx, "Date modified", x + w - 300, y + 142, 14, "#9ca3af", 600);
  text(ctx, "Size", x + w - 110, y + 142, 14, "#9ca3af", 600);
  files.forEach(([n, d, s], i) => {
    const ry = y + 160 + i * 44;
    if (ry + 40 > y + h) return;
    if (i === 1) fillRR(ctx, x + 200, ry, w - 214, 40, 6, "#26303f");
    fillRR(ctx, x + 214, ry + 10, 20, 22, 3, i === 2 ? "#facc15" : i === 1 ? "#a78bfa" : "#93c5fd");
    text(ctx, n, x + 246, ry + 27, 15, "#e5e7eb");
    text(ctx, d, x + w - 300, ry + 27, 15, "#9ca3af");
    text(ctx, s, x + w - 110, ry + 27, 15, "#9ca3af");
  });
  ctx.restore();
}

function drawWindowsStatic(ctx: Ctx, W: number, H: number) {
  drawWin11Wallpaper(ctx, W, H);
  // desktop icons
  const icons: Array<[string, string]> = [
    ["folder", "Projects"],
    ["kuku", "KuKu Remote"],
    ["browser", "Browser"],
    ["terminal", "Terminal"],
  ];
  icons.forEach(([k, label], i) => {
    drawWinIcon(ctx, k, 32, 32 + i * 128, 84);
    shadow(ctx, 4, 1, "rgba(0,0,0,0.8)");
    text(ctx, label, 74, 136 + i * 128, 16, "#ffffff", 500, FONT, "center");
    noShadow(ctx);
  });
  drawCodeEditor(ctx, 300, 110, 1460, 1010);
  drawExplorer(ctx, 1640, 520, 820, 560);
  // taskbar
  ctx.fillStyle = "rgba(24, 28, 38, 0.86)";
  ctx.fillRect(0, H - 72, W, 72);
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.fillRect(0, H - 72, W, 1);
  const tb = ["start", "search", "folder", "browser", "code", "terminal", "kuku", "music"];
  const iconS = 56;
  const startX = W / 2 - (tb.length * (iconS + 10)) / 2;
  tb.forEach((k, i) => {
    const ix = startX + i * (iconS + 10);
    if (k === "code" || k === "folder") fillRR(ctx, ix, H - 66, iconS, iconS, 8, "rgba(255,255,255,0.08)");
    drawWinIcon(ctx, k, ix, H - 66, iconS);
    if (k === "code" || k === "folder" || k === "kuku") fillRR(ctx, ix + iconS / 2 - 8, H - 8, 16, 4, 2, k === "code" ? "#60a5fa" : "#9ca3af");
  });
  // tray
  text(ctx, "ENG", W - 330, H - 28, 15, "#e5e7eb", 500);
  ctx.strokeStyle = "#e5e7eb";
  ctx.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(W - 262, H - 24, 6 + i * 6, Math.PI * 1.25, Math.PI * 1.75);
    ctx.stroke();
  }
  fillRR(ctx, W - 232, H - 44, 26, 14, 3, "#e5e7eb");
}

function drawWindowsDynamic(ctx: Ctx, W: number, H: number, t: number) {
  const now = new Date();
  text(ctx, clockText(now), W - 40, H - 42, 16, "#ffffff", 500, FONT, "right");
  text(ctx, now.toLocaleDateString("en-US", { month: "numeric", day: "numeric", year: "numeric" }), W - 40, H - 18, 15, "#d1d5db", 400, FONT, "right");
  // build progress in editor terminal
  const px = 300 + 388;
  const py = 110 + 1010 - 230 + 128;
  const pct = (t / 9000) % 1;
  const barW = 520;
  ctx.fillStyle = "#181818";
  ctx.fillRect(px - 4, py - 22, 1060, 70);
  text(ctx, "    Building", px, py, 16, "#22d3ee", 700, MONO);
  ctx.fillStyle = "#30363d";
  ctx.fillRect(px + 140, py - 14, barW, 16);
  ctx.fillStyle = "#4ade80";
  ctx.fillRect(px + 140, py - 14, barW * pct, 16);
  const done = Math.round(pct * 214);
  text(ctx, `${done}/214: kuku-stream(test)`, px + 680, py, 16, "#d4d4d4", 400, MONO);
  text(ctx, "     Running 38 tests", px, py + 30, 16, pct > 0.8 ? "#d4d4d4" : "#181818", 400, MONO);
  // caret blink in editor
  if (Math.floor(t / 530) % 2 === 0) {
    ctx.fillStyle = "#aeafad";
    ctx.fillRect(300 + 440 + 640, 110 + 132 + 16 * 30 - 20, 2, 26);
  }
  // cursor path
  const cx = W * 0.5 + Math.sin(t / 1700) * W * 0.22 + Math.sin(t / 610) * 40;
  const cy = H * 0.45 + Math.cos(t / 2300) * H * 0.2;
  drawArrowCursor(ctx, cx, cy, 1.6);
}

// ---------------------------------------------------------------------------
// macOS-style desktop (design space 3024×1964)
// ---------------------------------------------------------------------------

function drawMacStatic(ctx: Ctx, W: number, H: number) {
  const g = ctx.createLinearGradient(0, 0, W * 0.3, H);
  g.addColorStop(0, "#1e1b4b");
  g.addColorStop(0.45, "#7c3aed");
  g.addColorStop(0.75, "#f472b6");
  g.addColorStop(1, "#fb923c");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    ctx.moveTo(0, H * (0.45 + i * 0.11));
    ctx.bezierCurveTo(W * 0.3, H * (0.3 + i * 0.12), W * 0.7, H * (0.7 + i * 0.05), W, H * (0.4 + i * 0.1));
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fillStyle = `rgba(${30 + i * 30}, ${20 + i * 10}, ${80 + i * 10}, 0.18)`;
    ctx.fill();
  }
  // menu bar
  ctx.fillStyle = "rgba(20, 20, 30, 0.35)";
  ctx.fillRect(0, 0, W, 48);
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(46, 24, 11, 0, Math.PI * 2);
  ctx.fill();
  ["Safari", "File", "Edit", "View", "History", "Bookmarks", "Window", "Help"].forEach((s, i) => {
    text(ctx, s, 92 + i * 118 + (i === 0 ? 0 : 20), 33, 22, "#ffffff", i === 0 ? 700 : 400);
  });
  // windows: browser
  const bx = 360;
  const by = 170;
  const bw = 1800;
  const bh = 1180;
  shadow(ctx, 80, 30, "rgba(0,0,0,0.5)");
  fillRR(ctx, bx, by, bw, bh, 22, "#ffffff");
  noShadow(ctx);
  ctx.save();
  rr(ctx, bx, by, bw, bh, 22);
  ctx.clip();
  ctx.fillStyle = "#f1f1f4";
  ctx.fillRect(bx, by, bw, 92);
  ["#ff5f57", "#febc2e", "#28c840"].forEach((c, i) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(bx + 40 + i * 34, by + 46, 11, 0, Math.PI * 2);
    ctx.fill();
  });
  fillRR(ctx, bx + 560, by + 24, 680, 44, 10, "#e4e4e9");
  text(ctx, "dashboard.example.com", bx + 900, by + 54, 20, "#3f3f46", 500, FONT, "center");
  // page content: analytics dashboard
  ctx.fillStyle = "#fafafa";
  ctx.fillRect(bx, by + 92, bw, bh - 92);
  text(ctx, "Weekly Overview", bx + 80, by + 190, 44, "#111827", 700);
  text(ctx, "Sessions, latency and bandwidth across all devices", bx + 80, by + 236, 22, "#6b7280");
  const cards: Array<[string, string, string]> = [
    ["Active sessions", "128", "#2563eb"],
    ["Median RTT", "6 ms", "#16a34a"],
    ["P2P direct", "94 %", "#7c3aed"],
    ["Data relayed", "2.1 TB", "#ea580c"],
  ];
  cards.forEach(([k, v, c], i) => {
    const cx = bx + 80 + i * 420;
    fillRR(ctx, cx, by + 290, 390, 180, 18, "#ffffff");
    ctx.strokeStyle = "#e5e7eb";
    ctx.lineWidth = 2;
    rr(ctx, cx, by + 290, 390, 180, 18);
    ctx.stroke();
    text(ctx, k, cx + 30, by + 346, 22, "#6b7280", 500);
    text(ctx, v, cx + 30, by + 426, 56, c, 700);
  });
  // chart
  fillRR(ctx, bx + 80, by + 510, bw - 160, 560, 18, "#ffffff");
  ctx.strokeStyle = "#e5e7eb";
  rr(ctx, bx + 80, by + 510, bw - 160, 560, 18);
  ctx.stroke();
  ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const px = bx + 140 + (i / 40) * (bw - 280);
    const py = by + 900 - (Math.sin(i / 4) * 0.5 + 0.5) * 220 - i * 4;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = "#6366f1";
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.restore();
  // notes window
  const nx = 2060;
  const ny = 760;
  shadow(ctx, 70, 26, "rgba(0,0,0,0.5)");
  fillRR(ctx, nx, ny, 820, 760, 22, "#fffbea");
  noShadow(ctx);
  ctx.save();
  rr(ctx, nx, ny, 820, 760, 22);
  ctx.clip();
  ctx.fillStyle = "#f5eec8";
  ctx.fillRect(nx, ny, 820, 76);
  ["#ff5f57", "#febc2e", "#28c840"].forEach((c, i) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(nx + 40 + i * 34, ny + 38, 11, 0, Math.PI * 2);
    ctx.fill();
  });
  text(ctx, "Release checklist", nx + 60, ny + 160, 38, "#1f2937", 700);
  ["✓ Multi-tab stage QA", "✓ Boss Key on all desktops", "✓ Lite build for Windows 7", "○ Record README demos", "○ Publish changelog"].forEach((s, i) => {
    text(ctx, s, nx + 60, ny + 240 + i * 70, 28, s.startsWith("✓") ? "#6b7280" : "#1f2937", 500);
  });
  ctx.restore();
  // dock
  const dockN = 11;
  const ds = 108;
  const dw = dockN * (ds + 18) + 36;
  const dx = (W - dw) / 2;
  const dy = H - ds - 46;
  fillRR(ctx, dx, dy - 18, dw, ds + 36, 36, "rgba(255,255,255,0.24)");
  const dockColors = ["#3b82f6", "#22c55e", "#f97316", "#a855f7", "#ef4444", "#0ea5e9", "#eab308", "#14b8a6", "#6366f1", "#ec4899", "#64748b"];
  dockColors.forEach((c, i) => {
    const ix = dx + 36 + i * (ds + 18);
    const gg = ctx.createLinearGradient(ix, dy, ix, dy + ds);
    gg.addColorStop(0, c);
    gg.addColorStop(1, "#111827");
    fillRR(ctx, ix, dy, ds, ds, 26, gg);
    if (i === 0 || i === 3 || i === 8) {
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.beginPath();
      ctx.arc(ix + ds / 2, dy + ds + 12, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function drawMacDynamic(ctx: Ctx, W: number, _H: number, t: number) {
  const now = new Date();
  const day = now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  text(ctx, `${day}  ${clockText(now)}`, W - 40, 33, 22, "#ffffff", 500, FONT, "right");
  fillRR(ctx, W - 420, 14, 44, 20, 5, "rgba(255,255,255,0.9)");
  const cx = W * 0.45 + Math.sin(t / 1900) * W * 0.18;
  const cy = 900 + Math.cos(t / 1500) * 300;
  drawArrowCursor(ctx, cx, cy, 2);
}

// ---------------------------------------------------------------------------
// Android home screen (design space 1280×2856 portrait)
// ---------------------------------------------------------------------------

const APP_TILES: Array<[string, string]> = [
  ["Phone", "#22c55e"], ["Messages", "#3b82f6"], ["Camera", "#64748b"], ["Photos", "#f59e0b"],
  ["Maps", "#10b981"], ["Mail", "#ef4444"], ["Calendar", "#2563eb"], ["Clock", "#0f172a"],
  ["Music", "#ec4899"], ["Files", "#0ea5e9"], ["Settings", "#6b7280"], ["KuKu", "#6366f1"],
  ["Notes", "#eab308"], ["Weather", "#38bdf8"], ["Store", "#16a34a"], ["Games", "#a855f7"],
];

function drawAndroidStatic(ctx: Ctx, W: number, H: number) {
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, "#0f766e");
  g.addColorStop(0.5, "#155e75");
  g.addColorStop(1, "#1e1b4b");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const rg = ctx.createRadialGradient(W * 0.8, H * 0.2, 0, W * 0.8, H * 0.2, W);
  rg.addColorStop(0, "rgba(253,224,71,0.35)");
  rg.addColorStop(1, "rgba(253,224,71,0)");
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, W, H);
  // search bar
  fillRR(ctx, 80, H - 520, W - 160, 130, 65, "rgba(255,255,255,0.92)");
  text(ctx, "Search", 190, H - 438, 46, "#475569", 500);
  // app grid
  const cols = 4;
  const cell = (W - 120) / cols;
  APP_TILES.forEach(([label, color], i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const cx = 60 + c * cell + cell / 2;
    const cy = 1060 + r * 300;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx, cy, 82, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.beginPath();
    ctx.arc(cx, cy, 30, 0, Math.PI * 2);
    ctx.fill();
    shadow(ctx, 6, 2, "rgba(0,0,0,0.6)");
    text(ctx, label, cx, cy + 140, 38, "#ffffff", 500, FONT, "center");
    noShadow(ctx);
  });
  // dock
  ["#22c55e", "#3b82f6", "#f97316", "#64748b"].forEach((c, i) => {
    const cx = 60 + i * cell + cell / 2;
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(cx, H - 250, 84, 0, Math.PI * 2);
    ctx.fill();
  });
  fillRR(ctx, W / 2 - 150, H - 60, 300, 14, 7, "rgba(255,255,255,0.8)");
}

function drawAndroidDynamic(ctx: Ctx, W: number, _H: number, t: number) {
  const now = new Date();
  text(ctx, clockText(now), 70, 92, 46, "#ffffff", 500);
  fillRR(ctx, W - 170, 58, 80, 38, 8, "rgba(255,255,255,0.9)");
  text(ctx, "82", W - 210, 92, 40, "#ffffff", 500, FONT, "right");
  // big clock widget
  shadow(ctx, 10, 2, "rgba(0,0,0,0.35)");
  text(ctx, clockText(now), W / 2, 520, 260, "#ffffff", 300, FONT, "center");
  text(ctx, now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }), W / 2, 620, 56, "#e0f2fe", 400, FONT, "center");
  noShadow(ctx);
  // touch ripple
  const tx = W * (0.3 + 0.4 * ((Math.sin(t / 1400) + 1) / 2));
  const ty = 1360 + Math.cos(t / 1100) * 260;
  ctx.fillStyle = "rgba(255,255,255,0.25)";
  ctx.beginPath();
  ctx.arc(tx, ty, 60 + 20 * Math.sin(t / 200), 0, Math.PI * 2);
  ctx.fill();
}

// ---------------------------------------------------------------------------
// KuKuVM game-like scene (design space 2400×1080 landscape)
// ---------------------------------------------------------------------------

function drawVmStatic(ctx: Ctx, W: number, H: number) {
  const sky = ctx.createLinearGradient(0, 0, 0, H * 0.55);
  sky.addColorStop(0, "#0c4a6e");
  sky.addColorStop(0.6, "#f97316");
  sky.addColorStop(1, "#fde68a");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H * 0.55);
  ctx.fillStyle = "#fef3c7";
  ctx.beginPath();
  ctx.arc(W * 0.62, H * 0.47, 90, 0, Math.PI * 2);
  ctx.fill();
  const mtn = (base: number, amp: number, color: string, seed: number) => {
    ctx.beginPath();
    ctx.moveTo(0, H * 0.55);
    for (let x = 0; x <= W; x += 40) {
      const y = H * base - Math.abs(Math.sin(x / (180 + seed) + seed)) * amp - Math.sin(x / 70 + seed) * amp * 0.15;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(W, H * 0.55);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  mtn(0.55, 200, "#7c2d12", 1);
  mtn(0.55, 120, "#431407", 3);
  const ground = ctx.createLinearGradient(0, H * 0.55, 0, H);
  ground.addColorStop(0, "#14532d");
  ground.addColorStop(1, "#052e16");
  ctx.fillStyle = ground;
  ctx.fillRect(0, H * 0.55, W, H * 0.45);
  ctx.beginPath();
  ctx.moveTo(W * 0.47, H * 0.55);
  ctx.lineTo(W * 0.53, H * 0.55);
  ctx.lineTo(W * 0.92, H);
  ctx.lineTo(W * 0.08, H);
  ctx.closePath();
  ctx.fillStyle = "#1f2937";
  ctx.fill();
}

function drawVmDynamic(ctx: Ctx, W: number, H: number, t: number) {
  // road stripes moving toward viewer
  for (let i = 0; i < 9; i++) {
    const p = ((i / 9 + t / 1600) % 1);
    const y0 = H * 0.55 + Math.pow(p, 2.2) * H * 0.45;
    const y1 = H * 0.55 + Math.pow(Math.min(1, p + 0.045), 2.2) * H * 0.45;
    const w0 = 4 + p * 26;
    ctx.fillStyle = "#fde047";
    ctx.fillRect(W / 2 - w0 / 2, y0, w0, Math.max(2, y1 - y0));
  }
  // car
  const sway = Math.sin(t / 700) * 60;
  const cx = W / 2 + sway;
  const cy = H * 0.82;
  shadow(ctx, 30, 10, "rgba(0,0,0,0.6)");
  fillRR(ctx, cx - 170, cy - 70, 340, 120, 30, "#dc2626");
  noShadow(ctx);
  fillRR(ctx, cx - 110, cy - 120, 220, 70, 24, "#991b1b");
  fillRR(ctx, cx - 90, cy - 110, 180, 48, 14, "#1e293b");
  fillRR(ctx, cx - 150, cy - 40, 60, 24, 8, "#fde68a");
  fillRR(ctx, cx + 90, cy - 40, 60, 24, 8, "#fde68a");
  // HUD
  fillRR(ctx, 40, 40, 420, 120, 20, "rgba(0,0,0,0.45)");
  text(ctx, "LAP 2/3", 70, 92, 36, "#ffffff", 800);
  text(ctx, `01:${String(Math.floor((t / 1000) % 60)).padStart(2, "0")}.${String(Math.floor((t % 1000) / 10)).padStart(2, "0")}`, 70, 140, 34, "#fde047", 700, MONO);
  fillRR(ctx, W - 300, 40, 260, 70, 18, "rgba(0,0,0,0.45)");
  text(ctx, "144 FPS", W - 170, 88, 34, "#4ade80", 800, MONO, "center");
  const speed = 212 + Math.round(Math.sin(t / 900) * 14);
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.arc(W - 200, H - 170, 120, Math.PI * 0.8, Math.PI * 2.2);
  ctx.stroke();
  ctx.strokeStyle = "#f97316";
  ctx.beginPath();
  ctx.arc(W - 200, H - 170, 120, Math.PI * 0.8, Math.PI * (0.8 + 1.4 * (speed / 300)));
  ctx.stroke();
  text(ctx, String(speed), W - 200, H - 160, 64, "#ffffff", 800, FONT, "center");
  text(ctx, "km/h", W - 200, H - 112, 26, "#d1d5db", 600, FONT, "center");
  // touch controls
  ctx.fillStyle = "rgba(255,255,255,0.14)";
  ctx.beginPath();
  ctx.arc(220, H - 220, 130, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.arc(220 + Math.sin(t / 700) * 50, H - 220, 56, 0, Math.PI * 2);
  ctx.fill();
}

// ---------------------------------------------------------------------------
// Headless server "screen" (only used for thumbnails)
// ---------------------------------------------------------------------------

function drawServerStatic(ctx: Ctx, W: number, H: number) {
  ctx.fillStyle = "#0b1020";
  ctx.fillRect(0, 0, W, H);
  const lines: Array<[string, string]> = [
    ["alex@build-server-01:~/kuku$ cargo build --release", "#e5e7eb"],
    ["   Compiling kuku-proto v0.1.9", "#4ade80"],
    ["   Compiling kuku-core v0.1.9", "#4ade80"],
    ["   Compiling kuku-relay v0.1.9", "#4ade80"],
    ["    Finished `release` profile [optimized] in 1m 42s", "#4ade80"],
    ["alex@build-server-01:~/kuku$ ", "#e5e7eb"],
  ];
  lines.forEach(([s, c], i) => text(ctx, s, 40, 80 + i * 56, 34, c, 400, MONO));
  ctx.fillStyle = "#16a34a";
  ctx.fillRect(0, H - 60, W, 60);
  text(ctx, "[kuku] 0:build*  1:claude", 30, H - 18, 30, "#04130a", 600, MONO);
}

// ---------------------------------------------------------------------------
// Scene renderer
// ---------------------------------------------------------------------------

interface SceneSpec {
  designW: number;
  designH: number;
  drawStatic: (ctx: Ctx, W: number, H: number) => void;
  drawDynamic: (ctx: Ctx, W: number, H: number, t: number) => void;
}

const SPECS: Record<DemoSceneKind, SceneSpec> = {
  windows: { designW: 2560, designH: 1440, drawStatic: drawWindowsStatic, drawDynamic: drawWindowsDynamic },
  macos: { designW: 3024, designH: 1964, drawStatic: drawMacStatic, drawDynamic: drawMacDynamic },
  android: { designW: 1280, designH: 2856, drawStatic: drawAndroidStatic, drawDynamic: drawAndroidDynamic },
  vm: { designW: 2400, designH: 1080, drawStatic: drawVmStatic, drawDynamic: drawVmDynamic },
  server: { designW: 1920, designH: 1080, drawStatic: drawServerStatic, drawDynamic: () => {} },
};

const staticCache = new Map<DemoSceneKind, HTMLCanvasElement>();

function staticLayer(kind: DemoSceneKind): HTMLCanvasElement {
  let c = staticCache.get(kind);
  if (!c) {
    const spec = SPECS[kind];
    c = makeCanvas(spec.designW, spec.designH);
    spec.drawStatic(ctx2d(c), spec.designW, spec.designH);
    staticCache.set(kind, c);
  }
  return c;
}

/** Draws the full scene (static layer + animated overlay) at design resolution onto `ctx` scaled to `w×h`. */
function paintScene(kind: DemoSceneKind, ctx: Ctx, w: number, h: number, t: number) {
  const spec = SPECS[kind];
  ctx.save();
  ctx.drawImage(staticLayer(kind), 0, 0, w, h);
  ctx.scale(w / spec.designW, h / spec.designH);
  spec.drawDynamic(ctx, spec.designW, spec.designH, t);
  ctx.restore();
}

export function sceneAspect(kind: DemoSceneKind): number {
  const spec = SPECS[kind];
  return spec.designW / spec.designH;
}

interface FrameState {
  canvas: HTMLCanvasElement;
  ctx: Ctx;
  seq: number;
  lastAt: number;
}

const frameStates = new Map<string, FrameState>();

/**
 * Returns a `[u32 w][u32 h][u32 seq] + RGBA` frame buffer exactly like `poll_remote_frame`,
 * or an empty buffer if `lastSeq` is already current and the frame interval has not elapsed.
 */
export function renderSceneFrame(
  key: string,
  kind: DemoSceneKind,
  frameW: number,
  frameH: number,
  lastSeq: number,
  intervalMs = 100
): ArrayBuffer {
  let st = frameStates.get(key);
  if (!st || st.canvas.width !== frameW || st.canvas.height !== frameH) {
    const canvas = makeCanvas(frameW, frameH);
    st = { canvas, ctx: ctx2d(canvas, true), seq: st?.seq ?? 0, lastAt: 0 };
    frameStates.set(key, st);
  }
  const now = performance.now();
  if (lastSeq === st.seq && st.seq > 0 && now - st.lastAt < intervalMs) {
    return new ArrayBuffer(0);
  }
  paintScene(kind, st.ctx, frameW, frameH, Date.now());
  st.seq += 1;
  st.lastAt = now;
  const img = st.ctx.getImageData(0, 0, frameW, frameH);
  const out = new ArrayBuffer(12 + img.data.byteLength);
  const dv = new DataView(out);
  dv.setUint32(0, frameW, true);
  dv.setUint32(4, frameH, true);
  dv.setUint32(8, st.seq, true);
  new Uint8Array(out, 12).set(img.data);
  return out;
}

/** JPEG data-URL snapshot used by Bento / Screen Wall thumbnails. */
export function renderSceneThumbnail(kind: DemoSceneKind, maxWidth: number): string {
  const spec = SPECS[kind];
  const w = Math.max(160, Math.min(1600, Math.round(maxWidth || 640)));
  const h = Math.round((w * spec.designH) / spec.designW);
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c);
  ctx.imageSmoothingQuality = "high";
  paintScene(kind, ctx, w, h, Date.now());
  return c.toDataURL("image/jpeg", 0.86);
}
