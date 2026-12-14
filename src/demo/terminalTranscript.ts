/**
 * Canned ANSI terminal transcript for the README demo runtime.
 *
 * Uses standard VT100 / 256-color SGR sequences supported by `VtClientEngine`:
 * a pinned tmux status bar on the bottom row, `git pull`, `cargo build`,
 * and an AI CLI coding session (`claude`).
 */

export interface TranscriptChunk {
  /** Milliseconds after session attach/start before this chunk is emitted. */
  atMs: number;
  text: string;
}

const ESC = "\x1b";
const RESET = `${ESC}[0m`;
const BOLD = `${ESC}[1m`;
const DIM = `${ESC}[2m`;
const RED = `${ESC}[31m`;
const GREEN = `${ESC}[32m`;
const YELLOW = `${ESC}[33m`;
const CYAN = `${ESC}[36m`;
const BRIGHT_GREEN = `${ESC}[92m`;
const BRIGHT_BLUE = `${ESC}[94m`;
const BRIGHT_MAGENTA = `${ESC}[95m`;
const BRIGHT_CYAN = `${ESC}[96m`;
const WHITE = `${ESC}[97m`;

export const TERMINAL_PROMPT =
  `${BOLD}${BRIGHT_GREEN}alex@build-server-01${RESET}:${BOLD}${BRIGHT_BLUE}~/kuku${RESET}$ `;

export function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function renderTmuxStatusBar(cols: number, rows: number, clearPrevRow?: number): string {
  const safeCols = Math.max(40, Math.min(240, Math.round(cols || 100)));
  const safeRows = Math.max(10, Math.min(120, Math.round(rows || 30)));
  const left = " [kuku] 0:zsh  1:claude*";
  const right = '"build-server-01" 14:28 14-Dec ';
  const padLen = Math.max(1, safeCols - left.length - right.length);
  const line = (left + " ".repeat(padLen) + right).slice(0, safeCols);
  const clearOld =
    clearPrevRow && clearPrevRow !== safeRows && clearPrevRow >= 1
      ? `${ESC}[${clearPrevRow};1H${ESC}[2K`
      : "";
  return (
    `${ESC}[s` +
    clearOld +
    `${ESC}[${safeRows};1H` +
    `${ESC}[48;5;22m${ESC}[38;5;156m${BOLD}${line}${RESET}` +
    `${ESC}[u`
  );
}

export function buildTerminalInitialSnapshot(): string {
  return (
    `${ESC}]0;tmux: [kuku] 1:claude* — build-server-01\x07` +
    `${ESC}[2J` +
    `${ESC}[1;1H` +
    TERMINAL_PROMPT
  );
}

export const TERMINAL_STREAM_CHUNKS: readonly TranscriptChunk[] = [
  { atMs: 180, text: "git " },
  { atMs: 320, text: "pull" },
  { atMs: 480, text: "\r\n" },
  {
    atMs: 650,
    text:
      `${DIM}remote: Counting objects: 100% (28/28), done.${RESET}\r\n` +
      `Updating 8c4e12a..3f9b7d0 · Fast-forward\r\n` +
      ` crate/src/pacer.rs | 18 ${GREEN}++++++++++++++${RED}----${RESET}\r\n` +
      ` 1 file changed, 14 insertions(+), 4 deletions(-)\r\n` +
      TERMINAL_PROMPT,
  },
  { atMs: 1120, text: "cargo build " },
  { atMs: 1300, text: "--release -p kuku-remote-agent" },
  { atMs: 1480, text: "\r\n" },
  {
    atMs: 1680,
    text: `   ${BOLD}${GREEN}Compiling${RESET} kuku-proto v0.1.9\r\n`,
  },
  {
    atMs: 1940,
    text: `   ${BOLD}${GREEN}Compiling${RESET} kuku-core v0.1.9\r\n`,
  },
  {
    atMs: 2220,
    text: `   ${BOLD}${GREEN}Compiling${RESET} kuku-remote-agent v0.1.9\r\n`,
  },
  {
    atMs: 2560,
    text:
      `    ${BOLD}${GREEN}Finished${RESET} \`release\` profile [optimized] in 12.48s\r\n` +
      TERMINAL_PROMPT,
  },
  { atMs: 2920, text: "claude" },
  { atMs: 3120, text: "\r\n" },
  {
    atMs: 3320,
    text:
      `${BRIGHT_MAGENTA}╭────────────────────────────────────────────────────────────────────────────╮${RESET}\r\n` +
      `${BRIGHT_MAGENTA}│${RESET} ${BOLD}${WHITE}Claude Code${RESET} ${DIM}v2.1 · ~/kuku · agent-cli + pacer${RESET}                              ${BRIGHT_MAGENTA}│${RESET}\r\n` +
      `${BRIGHT_MAGENTA}╰────────────────────────────────────────────────────────────────────────────╯${RESET}\r\n` +
      `${BOLD}${BRIGHT_CYAN}>${RESET} ${WHITE}Tighten KRP-UDP tail-loss probe interval & verify agent-cli tests${RESET}\r\n`,
  },
  {
    atMs: 3780,
    text:
      `${CYAN}●${RESET} ${BOLD}Read${RESET}(${DIM}crate/src/pacer.rs${RESET})\r\n` +
      `  ${DIM}└─ Read 148 lines (tail_probe_ms = 24, fec_window = 16)${RESET}\r\n`,
  },
  {
    atMs: 4180,
    text:
      `${CYAN}●${RESET} ${BOLD}Update${RESET}(${DIM}crate/src/pacer.rs${RESET})\r\n` +
      `  ${DIM}├─ 62${RESET} ${RED}-    let tlp_ms = (srtt_ms * 1.5).clamp(18.0, 48.0);${RESET}\r\n` +
      `  ${DIM}└─ 62${RESET} ${GREEN}+    let tlp_ms = (srtt_ms * 1.25).clamp(10.0, 28.0);${RESET}\r\n`,
  },
  {
    atMs: 4620,
    text:
      `${CYAN}●${RESET} ${BOLD}Bash${RESET}(${DIM}cargo test -p kuku-remote-agent --locked${RESET})\r\n` +
      `  ${GREEN}✓${RESET} ${DIM}running 42 tests ...${RESET} ${BOLD}${BRIGHT_GREEN}42 passed; 0 failed${RESET} ${DIM}(0.84s)${RESET}\r\n`,
  },
  {
    atMs: 5050,
    text:
      `${YELLOW}●${RESET} Lowered TLP ceiling to ${BOLD}28 ms${RESET} and verified ${BOLD}42/42${RESET} agent tests pass.\r\n` +
      `  ${DIM}E2EE tunnel stays alive across reconnects via tmux session 1:claude.${RESET}\r\n` +
      `${BOLD}${BRIGHT_CYAN}>${RESET} `,
  },
];
