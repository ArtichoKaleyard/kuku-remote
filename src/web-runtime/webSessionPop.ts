/**
 * Non-extractable WebCrypto `ECDSA P-256` (`ES256`) session Proof-of-Possession (`DPoP`) and
 * server clock offset calibration for the pure browser controller (`web-remote.kukuvm.com`).
 *
 * Wire format matches `kuku-proto` `session_pop.rs` (`v1.es256.<iat_ms>.<jti>.<pk_b64url>.<sig_b64url>`)
 * so `KuKu Cloud` verifies signatures via `ring::signature::ECDSA_P256_SHA256_FIXED` (64-byte IEEE P1363)
 * and 65-byte uncompressed SEC1 P-256 public keys.
 */

export const WEB_SESSION_POP_DB = "kuku_web_security_v1";
export const WEB_SESSION_POP_STORE = "session_pop";
export const WEB_SESSION_POP_KEY = "primary_es256";
export const WEB_NATIVE_COMPAT_VERSION = "0.1.9.011";

interface WebSessionPopKeyRecord {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  rawPub65: Uint8Array;
  pubkeyB64Url: string;
  jkt: string;
  hwFp: string;
  hwSummary: string;
}

export interface WebSessionPopHeaders {
  dpop: string;
  jkt: string;
  hwFp: string;
  bind?: string;
}

let cachedRecordPromise: Promise<WebSessionPopKeyRecord | null> | null = null;
let serverClockOffsetMs = 0;
let jtiCounter = 0;

export function base64urlEncodeNoPad(bytes: Uint8Array): string {
  const TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  let i = 0;
  for (; i + 3 <= bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      TABLE[(n >>> 18) & 0x3f]! +
      TABLE[(n >>> 12) & 0x3f]! +
      TABLE[(n >>> 6) & 0x3f]! +
      TABLE[n & 0x3f]!;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i]! << 16;
    out += TABLE[(n >>> 18) & 0x3f]! + TABLE[(n >>> 12) & 0x3f]!;
  } else if (rem === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out +=
      TABLE[(n >>> 18) & 0x3f]! +
      TABLE[(n >>> 12) & 0x3f]! +
      TABLE[(n >>> 6) & 0x3f]!;
  }
  return out;
}

function hexEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function utf8Bytes(text: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(text);
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
}

export function calibrateWebServerClockFromEpochMs(serverEpochMs: number): void {
  if (!Number.isFinite(serverEpochMs) || serverEpochMs < 1_700_000_000_000) {
    return;
  }
  serverClockOffsetMs = serverEpochMs - Date.now();
}

export function calibrateWebServerClockFromHttpDate(dateHeader: string | null | undefined): void {
  if (!dateHeader) return;
  const parsed = Date.parse(dateHeader.trim());
  if (Number.isFinite(parsed) && parsed >= 1_700_000_000_000) {
    calibrateWebServerClockFromEpochMs(parsed);
  }
}

export function estimatedWebServerNowMs(): number {
  return Math.max(0, Math.round(Date.now() + serverClockOffsetMs));
}

export async function computeWebSessionJkt(rawPub65: Uint8Array): Promise<string> {
  const prefix = utf8Bytes("kuku-jkt-v1:es256:");
  const combined = new Uint8Array(new ArrayBuffer(prefix.length + rawPub65.length));
  combined.set(prefix, 0);
  combined.set(rawPub65, prefix.length);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", combined));
  return base64urlEncodeNoPad(digest.subarray(0, 24));
}

export async function computeAccessTokenHash16(accessToken?: string | null): Promise<string> {
  const clean = accessToken?.trim();
  if (!clean) return "";
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", utf8Bytes(clean))
  );
  return hexEncode(digest.subarray(0, 8));
}

function nextDpopJti(): string {
  jtiCounter = (jtiCounter + 1) & 0xffffffff;
  const raw = new Uint8Array(10);
  raw[0] = jtiCounter & 0xff;
  raw[1] = (jtiCounter >>> 8) & 0xff;
  raw[2] = (jtiCounter >>> 16) & 0xff;
  raw[3] = (jtiCounter >>> 24) & 0xff;
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(raw.subarray(4));
  }
  return base64urlEncodeNoPad(raw);
}

async function openPopDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  return await new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (!settled) {
        settled = true;
        resolve(db);
      }
    };
    const timer = setTimeout(() => finish(null), 1500);
    try {
      const req = indexedDB.open(WEB_SESSION_POP_DB, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(WEB_SESSION_POP_STORE)) {
            db.createObjectStore(WEB_SESSION_POP_STORE);
          }
        } catch {
          // ignore
        }
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        finish(req.result);
      };
      req.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };
      req.onblocked = () => {
        clearTimeout(timer);
        finish(null);
      };
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

async function loadKeyFromIdb(
  db: IDBDatabase
): Promise<{ privateKey: CryptoKey; publicKey: CryptoKey; rawPub65: Uint8Array } | null> {
  return await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 1200);
    try {
      const tx = db.transaction(WEB_SESSION_POP_STORE, "readonly");
      const store = tx.objectStore(WEB_SESSION_POP_STORE);
      const req = store.get(WEB_SESSION_POP_KEY);
      req.onsuccess = () => {
        clearTimeout(timer);
        const val = req.result as
          | { privateKey?: CryptoKey; publicKey?: CryptoKey; rawPub65?: Uint8Array | ArrayBuffer }
          | undefined;
        if (val?.privateKey && val?.publicKey && val?.rawPub65) {
          const pubArr =
            val.rawPub65 instanceof Uint8Array
              ? val.rawPub65
              : new Uint8Array(val.rawPub65);
          if (pubArr.length === 65 && pubArr[0] === 0x04) {
            resolve({
              privateKey: val.privateKey,
              publicKey: val.publicKey,
              rawPub65: pubArr,
            });
            return;
          }
        }
        resolve(null);
      };
      req.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function saveKeyToIdb(
  db: IDBDatabase,
  val: { privateKey: CryptoKey; publicKey: CryptoKey; rawPub65: Uint8Array }
): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => resolve(), 1200);
    try {
      const tx = db.transaction(WEB_SESSION_POP_STORE, "readwrite");
      const store = tx.objectStore(WEB_SESSION_POP_STORE);
      store.put(val, WEB_SESSION_POP_KEY);
      tx.oncomplete = () => {
        clearTimeout(timer);
        resolve();
      };
      tx.onerror = () => {
        clearTimeout(timer);
        resolve();
      };
      tx.onabort = () => {
        clearTimeout(timer);
        resolve();
      };
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

export async function computeWebHwFingerprint(
  jkt: string
): Promise<{ hwFp: string; hwSummary: string }> {
  const nav =
    typeof navigator !== "undefined"
      ? navigator
      : ({} as Partial<Navigator>);
  const platform = String(nav.platform || "web").trim();
  const cores =
    typeof nav.hardwareConcurrency === "number" && nav.hardwareConcurrency > 0
      ? nav.hardwareConcurrency
      : 0;
  const scr =
    typeof screen !== "undefined"
      ? `${screen.width || 0}x${screen.height || 0}x${screen.colorDepth || 0}`
      : "0x0x0";
  const tz =
    typeof Intl !== "undefined"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || ""
      : "";
  const rawAnchor = `kuku-web-fp-v1:${jkt}:${platform}:${cores}:${scr}:${tz}`;
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", utf8Bytes(rawAnchor))
  );
  const hwFp = `hfp1w_${hexEncode(digest).slice(0, 48)}`;
  const hwSummary = `web/wasm32 · ${platform}${cores > 0 ? ` · ${cores}C` : ""} · ${scr}`.slice(0, 120);
  return { hwFp, hwSummary };
}

async function ensureWebSessionPopKey(): Promise<WebSessionPopKeyRecord | null> {
  if (typeof globalThis === "undefined" || !globalThis.crypto?.subtle) {
    return null;
  }
  if (!cachedRecordPromise) {
    cachedRecordPromise = (async (): Promise<WebSessionPopKeyRecord | null> => {
      try {
        const db = await openPopDb();
        let loaded = db ? await loadKeyFromIdb(db) : null;
        if (!loaded) {
          const pair = await globalThis.crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["sign", "verify"]
          );
          const rawBuf = await globalThis.crypto.subtle.exportKey("raw", pair.publicKey);
          const rawPub65 = new Uint8Array(rawBuf);
          if (rawPub65.length !== 65 || rawPub65[0] !== 0x04) {
            db?.close();
            return null;
          }
          loaded = {
            privateKey: pair.privateKey,
            publicKey: pair.publicKey,
            rawPub65,
          };
          if (db) {
            await saveKeyToIdb(db, loaded);
          }
        }
        db?.close();
        const pubkeyB64Url = base64urlEncodeNoPad(loaded.rawPub65);
        const jkt = await computeWebSessionJkt(loaded.rawPub65);
        const { hwFp, hwSummary } = await computeWebHwFingerprint(jkt);
        return {
          privateKey: loaded.privateKey,
          publicKey: loaded.publicKey,
          rawPub65: loaded.rawPub65,
          pubkeyB64Url,
          jkt,
          hwFp,
          hwSummary,
        };
      } catch {
        return null;
      }
    })();
  }
  return cachedRecordPromise;
}

export async function buildWebSessionPopHeaders(
  method: string,
  path: string,
  accessToken?: string | null,
  includeBind = false,
  nativeVer = WEB_NATIVE_COMPAT_VERSION
): Promise<WebSessionPopHeaders | null> {
  const rec = await ensureWebSessionPopKey();
  if (!rec) return null;

  const cleanMethod = method.trim().toUpperCase() || "GET";
  const cleanPath = path.trim() || "/";
  const iatMs = estimatedWebServerNowMs();
  const jti = nextDpopJti();
  const ath = await computeAccessTokenHash16(accessToken);
  const signingInput = `kuku-dpop-v1:es256:${cleanMethod}:${cleanPath}:${iatMs}:${jti}:${ath}`;

  const sigBuf = await globalThis.crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    rec.privateKey,
    utf8Bytes(signingInput)
  );
  const sigBytes = new Uint8Array(sigBuf);
  if (sigBytes.length !== 64) {
    return null;
  }

  const dpop = `v1.es256.${iatMs}.${jti}.${rec.pubkeyB64Url}.${base64urlEncodeNoPad(sigBytes)}`;
  if (!includeBind) {
    return { dpop, jkt: rec.jkt, hwFp: rec.hwFp };
  }

  const bindEnvelope = {
    alg: "ES256",
    pubkey_b64url: rec.pubkeyB64Url,
    jkt: rec.jkt,
    native_ver: nativeVer,
    os: "web",
    arch: "wasm32",
    hw_fp: rec.hwFp,
    hw_summary: rec.hwSummary,
  };
  const bind = base64urlEncodeNoPad(utf8Bytes(JSON.stringify(bindEnvelope)));
  return { dpop, jkt: rec.jkt, hwFp: rec.hwFp, bind };
}

export function resetWebSessionPopStateForTests(): void {
  cachedRecordPromise = null;
  serverClockOffsetMs = 0;
  jtiCounter = 0;
}
