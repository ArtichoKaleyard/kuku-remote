export type ParsedSshHostKeyPrompt =
  | {
      kind: "untrusted";
      fingerprint: string;
      algo: string;
    }
  | {
      kind: "changed";
      expected: string;
      actual: string;
      algo: string;
    };

export function parseSshHostKeyError(err: unknown): ParsedSshHostKeyPrompt | null {
  const msg = String(err ?? "");
  if (msg.includes("SSH_HOST_KEY_UNTRUSTED|")) {
    const seg = msg.slice(msg.indexOf("SSH_HOST_KEY_UNTRUSTED|") + "SSH_HOST_KEY_UNTRUSTED|".length);
    const kv = parseKvSegments(seg);
    if (kv.fingerprint) {
      return {
        kind: "untrusted",
        fingerprint: kv.fingerprint,
        algo: kv.algo || "ssh",
      };
    }
  }
  if (msg.includes("SSH_HOST_KEY_CHANGED|")) {
    const seg = msg.slice(msg.indexOf("SSH_HOST_KEY_CHANGED|") + "SSH_HOST_KEY_CHANGED|".length);
    const kv = parseKvSegments(seg);
    if (kv.actual) {
      return {
        kind: "changed",
        expected: kv.expected || "",
        actual: kv.actual,
        algo: kv.algo || "ssh",
      };
    }
  }
  return null;
}

function parseKvSegments(seg: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of seg.split("|")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

export function isE2eeSyncInitRequiredError(err: unknown): boolean {
  return String(err ?? "").includes("E2EE_SYNC_INIT_REQUIRED");
}

export function isE2eeSyncUnlockRequiredError(err: unknown): boolean {
  return String(err ?? "").includes("E2EE_SYNC_UNLOCK_REQUIRED");
}

/**
 * Extracts a clean hostname/IP hint (stripping scheme, path, and port) from a device's
 * LAN/WAN candidate endpoint strings so the SSH config modal pre-fills `host` nicely.
 */
export function extractSshHostHintFromEndpoints(candidates: Array<string | null | undefined>): string {
  for (const raw of candidates) {
    if (!raw) continue;
    let s = raw.trim();
    if (!s || s.startsWith("peer:") || s.startsWith("relay:")) continue;
    s = s.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
    const slash = s.indexOf("/");
    if (slash >= 0) s = s.slice(0, slash);
    if (s.startsWith("[")) {
      const end = s.indexOf("]");
      if (end > 1) return s.slice(1, end);
      continue;
    }
    const colonCount = (s.match(/:/g) || []).length;
    if (colonCount === 1) {
      s = s.slice(0, s.lastIndexOf(":"));
    }
    if (s && !/\s/.test(s) && s !== "0.0.0.0" && s !== "127.0.0.1" && s !== "localhost") {
      return s;
    }
  }
  return "";
}

export interface ParsedSshQuickTarget {
  host: string;
  port?: number;
  username?: string;
}

/**
 * Parses pasted SSH connection strings such as `user@host:port`, `ssh://user@host:port`,
 * `user@[2001:db8::1]:2222`, or `host:port` so users can fill the form in one paste.
 * Returns `null` for plain hostnames/IPs without `@`, scheme, or `:port` so normal typing
 * is never interrupted.
 */
export function parseSshQuickTarget(raw: string): ParsedSshQuickTarget | null {
  let s = raw.trim();
  if (!s || /\s/.test(s)) return null;
  const hasScheme = /^ssh:\/\//i.test(s);
  if (hasScheme) {
    s = s.replace(/^ssh:\/\//i, "");
  }
  const slash = s.indexOf("/");
  if (slash >= 0) {
    s = s.slice(0, slash);
  }
  let username: string | undefined;
  const at = s.lastIndexOf("@");
  if (at >= 0) {
    const u = s.slice(0, at).trim();
    if (!u || /\s/.test(u)) return null;
    username = u;
    s = s.slice(at + 1).trim();
  }
  if (!s) return null;

  let host = "";
  let port: number | undefined;
  if (s.startsWith("[")) {
    const close = s.indexOf("]");
    if (close <= 1) return null;
    host = s.slice(1, close).trim();
    const rest = s.slice(close + 1);
    if (rest.startsWith(":")) {
      const p = Number(rest.slice(1));
      if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
      port = p;
    } else if (rest.length > 0) {
      return null;
    }
  } else {
    const colonCount = (s.match(/:/g) || []).length;
    if (colonCount === 1) {
      const idx = s.lastIndexOf(":");
      const hostPart = s.slice(0, idx).trim();
      const portStr = s.slice(idx + 1).trim();
      if (!hostPart || !/^\d{1,5}$/.test(portStr)) return null;
      const p = Number(portStr);
      if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
      host = hostPart;
      port = p;
    } else if (colonCount === 0) {
      host = s;
    } else {
      // Bare IPv6 address without brackets: only treat as quick target if scheme/username present
      if (!hasScheme && !username) return null;
      host = s;
    }
  }

  if (!host || /\s/.test(host) || host.includes("@") || host.includes("/")) {
    return null;
  }
  if (!hasScheme && !username && port === undefined) {
    return null;
  }
  const out: ParsedSshQuickTarget = { host };
  if (port !== undefined) out.port = port;
  if (username !== undefined) out.username = username;
  return out;
}
