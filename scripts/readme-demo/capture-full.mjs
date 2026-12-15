#!/usr/bin/env node
/**
 * Captures README screenshots & animated GIFs for the KuKu Remote full client
 * (Tauri 2 + React 19) using the build-gated `VITE_KUKU_DEMO=1` demo runtime.
 *
 * Usage:
 *   node scripts/readme-demo/capture-full.mjs [--locales en,zh] [--only home,stage] [--skip-build]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(SCRIPT_DIR, "../..");
const TMP_ROOT = path.resolve(process.env.KUKU_DEMO_TMP || os.tmpdir());
const DEMO_DIST_DIR = path.join(TMP_ROOT, "kuku-demo-dist");
const WORK_TMP_DIR = path.join(TMP_ROOT, "kuku-demo-capture");
const FFMPEG_BIN =
  process.env.FFMPEG_BIN ||
  (fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg");
const CHROME_CANDIDATE =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
};

const MAX_PNG_BYTES = 700 * 1024;
const MAX_GIF_BYTES = 2 * 1024 * 1024;
const RAW_I18N_KEY_RE =
  /\b(?:bento|proHome|desk|stage|mobile|terminal|wall|theme|kuku|hosts|drawer|agentShield|zeroTrust|mcpHost|portMapping|secondDisplay)\.[A-Za-z0-9_]+\b/;

function parseArgs(argv) {
  let locales = ["en", "zh"];
  let only = null;
  let skipBuild = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--skip-build") {
      skipBuild = true;
    } else if (a === "--locales" && argv[i + 1]) {
      locales = argv[++i]
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s === "en" || s === "zh");
    } else if (a.startsWith("--locales=")) {
      locales = a
        .slice("--locales=".length)
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s === "en" || s === "zh");
    } else if (a === "--only" && argv[i + 1]) {
      only = new Set(
        argv[++i]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      );
    } else if (a.startsWith("--only=")) {
      only = new Set(
        a
          .slice("--only=".length)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      );
    }
  }
  if (locales.length === 0) locales = ["en", "zh"];
  return { locales, only, skipBuild };
}

async function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const candidates = [];
  if (process.env.KUKU_PLAYWRIGHT_MODULE) {
    candidates.push(process.env.KUKU_PLAYWRIGHT_MODULE);
  }
  candidates.push("playwright", "playwright-core");
  let lastErr = null;
  for (const cand of candidates) {
    try {
      const mod = req(cand);
      if (mod?.chromium) return mod;
    } catch (err) {
      lastErr = err;
      try {
        const resolved = req.resolve(cand);
        const mod = await import(pathToFileURL(resolved).href);
        if (mod?.chromium) return mod;
      } catch (err2) {
        lastErr = err2;
      }
    }
  }
  throw new Error(
    `Failed to load playwright/playwright-core (set KUKU_PLAYWRIGHT_MODULE if outside node_modules): ${String(lastErr)}`
  );
}

function resolveOutBaseDir() {
  const ossOverlay = path.join(REPO_DIR, "oss-overlay");
  if (fs.existsSync(ossOverlay)) {
    return path.join(ossOverlay, "assets", "readme");
  }
  return path.join(REPO_DIR, "assets", "readme");
}

function buildDemoBundle() {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const viteJs = path.join(REPO_DIR, "node_modules", "vite", "bin", "vite.js");
  if (!fs.existsSync(viteJs)) {
    throw new Error(`Vite CLI not found at ${viteJs}; run pnpm/npm install first.`);
  }
  console.log(`[demo-build] Building VITE_KUKU_DEMO=1 -> ${DEMO_DIST_DIR}`);
  execFileSync(
    process.execPath,
    [viteJs, "build", "--outDir", DEMO_DIST_DIR, "--emptyOutDir"],
    {
      cwd: REPO_DIR,
      env: {
        ...process.env,
        VITE_KUKU_DEMO: "1",
        TMPDIR: TMP_ROOT,
      },
      stdio: "inherit",
    }
  );
}

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      let relPath = decodeURIComponent(reqUrl.pathname);
      if (relPath === "/" || relPath === "") relPath = "/index.html";
      const filePath = path.resolve(rootDir, "." + relPath);
      if (!filePath.startsWith(path.resolve(rootDir))) {
        res.statusCode = 403;
        res.end("Forbidden");
        return;
      }
      let target = filePath;
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        target = path.join(rootDir, "index.html");
      }
      const ext = path.extname(target).toLowerCase();
      res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
      res.setHeader("Cache-Control", "no-store");
      fs.createReadStream(target).pipe(res);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected server address"));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function runFfmpeg(args) {
  execFileSync(FFMPEG_BIN, ["-v", "error", ...args], { stdio: "pipe" });
}

function downscaleAndOptimizePng(rawPngPath, outPngPath, targetWidth) {
  fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
  runFfmpeg([
    "-y",
    "-i",
    rawPngPath,
    "-vf",
    `scale=${targetWidth}:-1:flags=lanczos`,
    "-compression_level",
    "9",
    outPngPath,
  ]);
  let size = fs.statSync(outPngPath).size;
  if (size > MAX_PNG_BYTES) {
    const palettePath = rawPngPath + ".palette.png";
    const quantPath = rawPngPath + ".quant.png";
    runFfmpeg([
      "-y",
      "-i",
      outPngPath,
      "-vf",
      "palettegen=max_colors=256:stats_mode=single",
      palettePath,
    ]);
    runFfmpeg([
      "-y",
      "-i",
      outPngPath,
      "-i",
      palettePath,
      "-lavfi",
      "paletteuse=dither=sierra2_4a",
      "-compression_level",
      "9",
      quantPath,
    ]);
    const qSize = fs.statSync(quantPath).size;
    if (qSize < size) {
      fs.renameSync(quantPath, outPngPath);
      size = qSize;
    } else {
      fs.rmSync(quantPath, { force: true });
    }
    fs.rmSync(palettePath, { force: true });
  }
  return size;
}

function encodeGifFromFrames(framesDir, outGifPath, fps, width = 960) {
  fs.mkdirSync(path.dirname(outGifPath), { recursive: true });
  const pattern = path.join(framesDir, "frame-%04d.png");
  const palettePath = path.join(framesDir, "palette.png");
  const encodePass = (maxColors, bayerScale) => {
    runFfmpeg([
      "-y",
      "-framerate",
      String(fps),
      "-i",
      pattern,
      "-vf",
      `scale=${width}:-1:flags=lanczos,palettegen=max_colors=${maxColors}:stats_mode=diff`,
      palettePath,
    ]);
    runFfmpeg([
      "-y",
      "-framerate",
      String(fps),
      "-i",
      pattern,
      "-i",
      palettePath,
      "-lavfi",
      `scale=${width}:-1:flags=lanczos [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=${bayerScale}`,
      outGifPath,
    ]);
  };
  encodePass(192, 3);
  let size = fs.statSync(outGifPath).size;
  if (size > MAX_GIF_BYTES) {
    encodePass(128, 2);
    size = fs.statSync(outGifPath).size;
  }
  if (size > MAX_GIF_BYTES) {
    encodePass(96, 1);
    size = fs.statSync(outGifPath).size;
  }
  fs.rmSync(palettePath, { force: true });
  return size;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function withRetry(label, fn, retries = 1) {
  let err = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      err = e;
      console.warn(`[retry] ${label} attempt ${attempt + 1} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw err;
}

async function assertPageClean(page, label) {
  const check = await page.evaluate((reSrc) => {
    const toast = document.querySelector(".ku-toast")?.textContent?.trim() || "";
    const text = document.body?.innerText || "";
    const rawMatch = text.match(new RegExp(reSrc));
    return { toast, rawKey: rawMatch ? rawMatch[0] : "" };
  }, RAW_I18N_KEY_RE.source);

  if (check.toast) {
    throw new Error(`[${label}] Unexpected toast visible: "${check.toast}"`);
  }
  if (check.rawKey) {
    throw new Error(`[${label}] Unresolved i18n key visible in UI: "${check.rawKey}"`);
  }
}

async function openDemoPage(browser, baseUrl, opts) {
  const {
    langCode,
    demoTheme = "light",
    viewport,
    deviceScaleFactor,
    userAgent,
    isMobile = false,
    hasTouch = false,
  } = opts;
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor,
    userAgent,
    isMobile,
    hasTouch,
    locale: langCode,
    colorScheme: demoTheme,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => {
    pageErrors.push(err.message || String(err));
  });
  const url = `${baseUrl}/?demo=1&lang=${encodeURIComponent(langCode)}&demoTheme=${demoTheme}`;
  await page.goto(url, { waitUntil: "networkidle" });
  await page.bringToFront();
  await page.evaluate(() => window.focus());
  await page.waitForFunction(
    () => Boolean(window.__kukuDemo && document.querySelector(".kr-shell")),
    null,
    { timeout: 15_000 }
  );
  return { context, page, pageErrors };
}

async function capturePng(page, rawPath, outPath, targetWidth, label) {
  await assertPageClean(page, label);
  await page.screenshot({ path: rawPath, animations: "allow" });
  const bytes = downscaleAndOptimizePng(rawPath, outPath, targetWidth);
  fs.rmSync(rawPath, { force: true });
  console.log(`[ok] ${label} -> ${path.basename(outPath)} (${(bytes / 1024).toFixed(1)} KB)`);
}

async function ensureDesktopSection(page, pageId) {
  await page.evaluate(() => {
    window.__kukuDemo?.emit("navigate-main-section", "devices");
  });
  await page.waitForSelector(".ku-rail", { timeout: 10_000 });
  if (pageId === "wall" || pageId === "transfer" || pageId === "settings") {
    const isActive =
      (await page
        .locator(`.ku-rail button[data-page="${pageId}"]`)
        .getAttribute("aria-current")) === "page";
    if (!isActive) {
      await page.click(`.ku-rail button[data-page="${pageId}"]`);
    }
  } else {
    await page.click(`.ku-rail button[data-page="${pageId}"]`);
  }
}

async function waitForHomeReady(page) {
  await page.bringToFront();
  await page.evaluate(() => window.focus());
  await ensureDesktopSection(page, "device");
  await page.waitForSelector(".ku-workspace .ku-device", { timeout: 15_000 });
  await page.waitForSelector(".kr-pro-sidebar-list .kr-pro-dev-cell.selected", { timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const img = document.querySelector('.ku-screen img[src^="data:image/"]');
      if (img && img.complete && img.naturalWidth > 0) return true;
      return Boolean(document.querySelector(".ku-screen svg.ku-picture"));
    },
    null,
    { timeout: 12_000 }
  );
  await sleep(250);
}

async function primeHomeDesktopThumbnail(page) {
  const hasImg = await page.evaluate(() => {
    const img = document.querySelector('.ku-screen img[src^="data:image/"]');
    return Boolean(img && img.complete && img.naturalWidth > 0);
  });
  if (hasImg) return;
  await page.click(".kr-pro-sidebar-list .kr-pro-dev-cell:first-of-type");
  await sleep(150);
  await page.click(".ku-device-actions button:first-of-type");
  await waitForLiveStage(page);
  await page.click(".kr-pro-user-chip");
  await waitForHomeReady(page);
  await page.waitForFunction(
    () => {
      const img = document.querySelector('.ku-screen img[src^="data:image/"]');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    },
    null,
    { timeout: 12_000 }
  );
  await page
    .waitForFunction(
      () => !(document.querySelector(".ku-toast")?.textContent?.trim()),
      null,
      { timeout: 4_500 }
    )
    .catch(() => {});
  await sleep(250);
}

async function waitForLiveStage(page) {
  await page.waitForSelector(".kr-stage-viewport-wrap canvas", { timeout: 15_000 });
  await page.waitForFunction(
    () => {
      if (document.querySelector(".ku-stage-entry")) return false;
      const cv = document.querySelector(".kr-stage-viewport-wrap canvas");
      return Boolean(cv && cv.width > 100 && cv.height > 100);
    },
    null,
    { timeout: 15_000 }
  );
  await sleep(700);
}

async function runLocaleCaptures(browser, baseUrl, locale, outDir, onlySet) {
  const langCode = locale === "zh" ? "zh-CN" : "en-US";
  const tmpLocaleDir = path.join(WORK_TMP_DIR, locale);
  fs.mkdirSync(tmpLocaleDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const want = (name) => !onlySet || onlySet.has(name);

  // -------------------------------------------------------------------------
  // 1. Desktop Light Session (home, devices, remote-connect, stage, screen-wall,
  //    terminal, files, toolbox, settings-security, announcements)
  // -------------------------------------------------------------------------
  const desktopNeeded = [
    "home",
    "devices",
    "remote-connect",
    "stage",
    "screen-wall",
    "terminal",
    "files",
    "toolbox",
    "settings-security",
    "announcements",
  ].some(want);

  if (desktopNeeded) {
    const { context, page, pageErrors } = await openDemoPage(browser, baseUrl, {
      langCode,
      demoTheme: "light",
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    try {
      await waitForHomeReady(page);

      if (want("home")) {
        await withRetry(`${locale}/home`, async () => {
          await waitForHomeReady(page);
          await primeHomeDesktopThumbnail(page);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-home.png"),
            path.join(outDir, "home.png"),
            1920,
            `${locale}/home.png`
          );
        });
      }

      if (want("devices")) {
        await withRetry(`${locale}/devices`, async () => {
          await ensureDesktopSection(page, "manager");
          await page.waitForSelector(".ku-manager table.ku-devices tbody tr", { timeout: 10_000 });
          await sleep(250);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-devices.png"),
            path.join(outDir, "devices.png"),
            1920,
            `${locale}/devices.png`
          );
        });
      }

      if (want("remote-connect")) {
        await withRetry(`${locale}/remote-connect`, async () => {
          await ensureDesktopSection(page, "assist");
          await page.waitForSelector(".ku-connection .ku-host-form", { timeout: 10_000 });
          const peerInput = page.locator('.ku-host-form input:not([type="password"])').first();
          await peerInput.fill("482 913 075");
          await sleep(200);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-remote-connect.png"),
            path.join(outDir, "remote-connect.png"),
            1920,
            `${locale}/remote-connect.png`
          );
        });
      }

      if (want("stage")) {
        await withRetry(`${locale}/stage`, async () => {
          await waitForHomeReady(page);
          await page.click('.kr-pro-sidebar-list .kr-pro-dev-cell:first-of-type');
          await sleep(150);
          await page.click(".ku-device-actions button:first-of-type");
          await waitForLiveStage(page);
          await page.click(".kr-pro-control-btn");
          await page.waitForSelector(".kr-pro-control-popover", { timeout: 5_000 });
          await sleep(250);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-stage.png"),
            path.join(outDir, "stage.png"),
            1920,
            `${locale}/stage.png`
          );
          await page.click(".kr-pro-user-chip");
          await waitForHomeReady(page);
        });
      }

      if (want("screen-wall")) {
        await withRetry(`${locale}/screen-wall`, async () => {
          await ensureDesktopSection(page, "wall");
          await page.waitForSelector(".kr-wall-grid.cols-3 .kr-wall-tile", { timeout: 12_000 });
          await page.waitForFunction(
            () => {
              const tiles = document.querySelectorAll(".kr-wall-grid .kr-wall-tile");
              const imgs = Array.from(document.querySelectorAll(".kr-wall-grid img.kr-wall-tile-img"));
              return (
                tiles.length >= 9 &&
                imgs.length >= 6 &&
                imgs.every((img) => img.complete && img.naturalWidth > 0)
              );
            },
            null,
            { timeout: 15_000 }
          );
          await sleep(350);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-screen-wall.png"),
            path.join(outDir, "screen-wall.png"),
            1920,
            `${locale}/screen-wall.png`
          );
          await waitForHomeReady(page);
        });
      }

      if (want("terminal")) {
        await withRetry(`${locale}/terminal`, async () => {
          await waitForHomeReady(page);
          const serverCell = page
            .locator(".kr-pro-sidebar-list .kr-pro-dev-cell")
            .filter({ hasText: /CI builder|编译服务器|build-server-01/ })
            .first();
          await serverCell.click();
          await sleep(150);
          await page.click(".ku-device-actions button:first-of-type");
          await page.waitForFunction(
            () => (document.body.innerText || "").includes("Lowered TLP ceiling"),
            null,
            { timeout: 15_000 }
          );
          await sleep(300);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-terminal.png"),
            path.join(outDir, "terminal.png"),
            1920,
            `${locale}/terminal.png`
          );
          await waitForHomeReady(page);
        });
      }

      if (want("files")) {
        await withRetry(`${locale}/files`, async () => {
          await waitForHomeReady(page);
          await page.click(".kr-pro-sidebar-list .kr-pro-dev-cell:first-of-type");
          await sleep(150);
          await page
            .locator(".ku-device-actions button", { hasText: /File Transfer|文件传输/ })
            .first()
            .click();
          await page.waitForSelector('.kr-fm-pane[data-side="local"] .kr-fm-row', {
            timeout: 10_000,
          });
          await page.waitForSelector('.kr-fm-pane[data-side="remote"] .kr-fm-row', {
            timeout: 10_000,
          });
          await sleep(250);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-files.png"),
            path.join(outDir, "files.png"),
            1920,
            `${locale}/files.png`
          );
        });
      }

      if (want("toolbox")) {
        await withRetry(`${locale}/toolbox`, async () => {
          await waitForHomeReady(page);
          await page.click(".kr-pro-sidebar-list .kr-pro-dev-cell:first-of-type");
          await sleep(100);
          await ensureDesktopSection(page, "toolbox");
          await page.waitForSelector(".ku-toolbox .ku-tool", { timeout: 10_000 });
          await sleep(200);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-toolbox.png"),
            path.join(outDir, "toolbox.png"),
            1920,
            `${locale}/toolbox.png`
          );
        });
      }

      if (want("settings-security")) {
        await withRetry(`${locale}/settings-security`, async () => {
          await ensureDesktopSection(page, "settings");
          await page.waitForSelector('.ku-settings-sections button[data-section="security"]', {
            timeout: 10_000,
          });
          await page.click('.ku-settings-sections button[data-section="security"]');
          await page.waitForSelector(".ku-settings-toc .ku-settings-toc-item", {
            timeout: 10_000,
          });
          await page.waitForFunction(
            () => (document.body.innerText || "").includes("k7m 4q2"),
            null,
            { timeout: 10_000 }
          );
          await sleep(300);
          await page.evaluate(() => {
            const scroller = document.querySelector(".ku-settings-main, .ku-settings .kr-scroll, .kr-pro-split-body .kr-scroll");
            const shield = document.getElementById("sec-sec-host-shield");
            if (shield) {
              shield.scrollIntoView({ behavior: "instant", block: "start" });
            } else if (scroller) {
              scroller.scrollTop = 385;
            }
            scroller?.dispatchEvent(new Event("scroll", { bubbles: false }));
          });
          await sleep(250);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-settings-security.png"),
            path.join(outDir, "settings-security.png"),
            1920,
            `${locale}/settings-security.png`
          );
        });
      }

      if (want("announcements")) {
        await withRetry(`${locale}/announcements`, async () => {
          await waitForHomeReady(page);
          await page.click('.ku-topbar button[aria-haspopup="dialog"]');
          await page.waitForSelector(".ku-announcements", { timeout: 10_000 });
          await sleep(300);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-announcements.png"),
            path.join(outDir, "announcements.png"),
            1920,
            `${locale}/announcements.png`
          );
          await page.keyboard.press("Escape");
          await sleep(150);
        });
      }

      if (pageErrors.length > 0) {
        throw new Error(`Uncaught pageerror(s) in desktop light session: ${pageErrors.join("; ")}`);
      }
    } finally {
      await context.close();
    }
  }

  // -------------------------------------------------------------------------
  // 2. Light Theme Settings -> General Appearance (`settings-appearance.png`)
  // -------------------------------------------------------------------------
  if (want("settings-appearance")) {
    const { context, page, pageErrors } = await openDemoPage(browser, baseUrl, {
      langCode,
      demoTheme: "light",
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    try {
      await waitForHomeReady(page);
      await withRetry(`${locale}/settings-appearance`, async () => {
        await page.click('.ku-rail button[data-page="settings"]');
        await page.waitForSelector(".ku-style-controls", { timeout: 10_000 });
        await page.waitForSelector(".ku-settings-toc .ku-settings-toc-item", { timeout: 10_000 });
        await sleep(300);
        await capturePng(
          page,
          path.join(tmpLocaleDir, "raw-settings-appearance.png"),
          path.join(outDir, "settings-appearance.png"),
          1920,
          `${locale}/settings-appearance.png`
        );
      });
      if (pageErrors.length > 0) {
        throw new Error(`Uncaught pageerror(s) in light settings: ${pageErrors.join("; ")}`);
      }
    } finally {
      await context.close();
    }
  }

  // -------------------------------------------------------------------------
  // 3. Mobile Portrait (`mobile-devices.png`, `mobile-profile.png`)
  // -------------------------------------------------------------------------
  if (want("mobile-devices") || want("mobile-profile")) {
    const { context, page, pageErrors } = await openDemoPage(browser, baseUrl, {
      langCode,
      demoTheme: "light",
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      userAgent: IPHONE_UA,
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.waitForSelector(".ku-mobile-dashboard", { timeout: 15_000 });
      await sleep(450);

      if (want("mobile-devices")) {
        await withRetry(`${locale}/mobile-devices`, async () => {
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-mobile-devices.png"),
            path.join(outDir, "mobile-devices.png"),
            780,
            `${locale}/mobile-devices.png`
          );
        });
      }

      if (want("mobile-profile")) {
        await withRetry(`${locale}/mobile-profile`, async () => {
          await page.click('nav.ku-mobile-tabs button[data-page="settings"]');
          await page.waitForSelector(".ku-mobile-profile", { timeout: 10_000 });
          await sleep(350);
          await capturePng(
            page,
            path.join(tmpLocaleDir, "raw-mobile-profile.png"),
            path.join(outDir, "mobile-profile.png"),
            780,
            `${locale}/mobile-profile.png`
          );
        });
      }

      if (pageErrors.length > 0) {
        throw new Error(`Uncaught pageerror(s) in mobile portrait: ${pageErrors.join("; ")}`);
      }
    } finally {
      await context.close();
    }
  }

  // -------------------------------------------------------------------------
  // 4. Mobile Landscape Stage (`mobile-stage.png`)
  // -------------------------------------------------------------------------
  if (want("mobile-stage")) {
    const { context, page, pageErrors } = await openDemoPage(browser, baseUrl, {
      langCode,
      demoTheme: "light",
      viewport: { width: 844, height: 390 },
      deviceScaleFactor: 3,
      userAgent: IPHONE_UA,
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.waitForSelector(".ku-mobile-dashboard", { timeout: 15_000 });
      await sleep(300);
      await withRetry(`${locale}/mobile-stage`, async () => {
        await page.evaluate(() => {
          window.__kukuDemo?.emit("navigate-main-section", "stage");
        });
        await waitForLiveStage(page);
        await capturePng(
          page,
          path.join(tmpLocaleDir, "raw-mobile-stage.png"),
          path.join(outDir, "mobile-stage.png"),
          1688,
          `${locale}/mobile-stage.png`
        );
      });
      if (pageErrors.length > 0) {
        throw new Error(`Uncaught pageerror(s) in mobile landscape: ${pageErrors.join("; ")}`);
      }
    } finally {
      await context.close();
    }
  }

  // -------------------------------------------------------------------------
  // 5. Animated GIF: `demo-stage.gif`
  // -------------------------------------------------------------------------
  if (want("demo-stage")) {
    const framesDir = path.join(tmpLocaleDir, "frames-stage");
    fs.rmSync(framesDir, { recursive: true, force: true });
    fs.mkdirSync(framesDir, { recursive: true });
    const { context, page, pageErrors } = await openDemoPage(browser, baseUrl, {
      langCode,
      demoTheme: "light",
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    try {
      await waitForHomeReady(page);
      let frameIdx = 0;
      const gifStartedAt = Date.now();
      const snap = async () => {
        const f = path.join(framesDir, `frame-${String(frameIdx++).padStart(4, "0")}.png`);
        await page.screenshot({ path: f, animations: "allow" });
      };
      const recordSpan = async (ms, stepMs = 110) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          const t0 = Date.now();
          await snap();
          const spent = Date.now() - t0;
          if (spent < stepMs) await sleep(stepMs - spent);
        }
      };

      await recordSpan(1100);
      await page.click(".ku-device-actions button:first-of-type");
      await waitForLiveStage(page);
      await recordSpan(2000);
      await page.click(".kr-pro-control-btn");
      await page.waitForSelector(".kr-pro-control-popover", { timeout: 5_000 });
      await recordSpan(1100);
      await page.locator(".kr-pro-control-popover button", { hasText: "2K" }).first().click();
      await recordSpan(1000);
      await page.locator(".kr-pro-control-popover button", { hasText: "144" }).first().click();
      await recordSpan(1500);

      await assertPageClean(page, `${locale}/demo-stage`);
      const elapsedSecs = Math.max(1, (Date.now() - gifStartedAt) / 1000);
      const effectiveFps = Math.max(8, Math.min(10, Math.round(frameIdx / elapsedSecs)));
      const bytes = encodeGifFromFrames(
        framesDir,
        path.join(outDir, "demo-stage.gif"),
        effectiveFps,
        960
      );
      console.log(
        `[ok] ${locale}/demo-stage.gif -> ${frameIdx} frames @ ${effectiveFps}fps (${(bytes / 1024).toFixed(1)} KB)`
      );
      if (pageErrors.length > 0) {
        throw new Error(`Uncaught pageerror(s) in demo-stage: ${pageErrors.join("; ")}`);
      }
    } finally {
      fs.rmSync(framesDir, { recursive: true, force: true });
      await context.close();
    }
  }

  // -------------------------------------------------------------------------
  // 6. Animated GIF: `demo-terminal.gif`
  // -------------------------------------------------------------------------
  if (want("demo-terminal")) {
    const framesDir = path.join(tmpLocaleDir, "frames-terminal");
    fs.rmSync(framesDir, { recursive: true, force: true });
    fs.mkdirSync(framesDir, { recursive: true });
    const { context, page, pageErrors } = await openDemoPage(browser, baseUrl, {
      langCode,
      demoTheme: "light",
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    try {
      await waitForHomeReady(page);
      const serverCell = page
        .locator(".kr-pro-sidebar-list .kr-pro-dev-cell")
        .filter({ hasText: /CI builder|编译服务器|build-server-01/ })
        .first();
      await serverCell.click();
      await sleep(150);
      await page.click(".ku-device-actions button:first-of-type");
      await page.waitForSelector(".ku-terminal", { timeout: 10_000 });

      let frameIdx = 0;
      const startAt = Date.now();
      let settledSince = 0;
      while (Date.now() - startAt < 8500) {
        const t0 = Date.now();
        const f = path.join(framesDir, `frame-${String(frameIdx++).padStart(4, "0")}.png`);
        await page.screenshot({ path: f, animations: "allow" });
        const done = await page.evaluate(() =>
          (document.body.innerText || "").includes("Lowered TLP ceiling")
        );
        if (done) {
          if (!settledSince) settledSince = Date.now();
          if (Date.now() - settledSince >= 1300 && frameIdx >= 55) break;
        }
        const spent = Date.now() - t0;
        if (spent < 110) await sleep(110 - spent);
      }

      await assertPageClean(page, `${locale}/demo-terminal`);
      const elapsedSecs = Math.max(1, (Date.now() - startAt) / 1000);
      const effectiveFps = Math.max(8, Math.min(10, Math.round(frameIdx / elapsedSecs)));
      const bytes = encodeGifFromFrames(
        framesDir,
        path.join(outDir, "demo-terminal.gif"),
        effectiveFps,
        960
      );
      console.log(
        `[ok] ${locale}/demo-terminal.gif -> ${frameIdx} frames @ ${effectiveFps}fps (${(bytes / 1024).toFixed(1)} KB)`
      );
      if (pageErrors.length > 0) {
        throw new Error(`Uncaught pageerror(s) in demo-terminal: ${pageErrors.join("; ")}`);
      }
    } finally {
      fs.rmSync(framesDir, { recursive: true, force: true });
      await context.close();
    }
  }
}

async function main() {
  const { locales, only, skipBuild } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(WORK_TMP_DIR, { recursive: true });
  if (!skipBuild || !fs.existsSync(path.join(DEMO_DIST_DIR, "index.html"))) {
    buildDemoBundle();
  }
  const pw = await loadPlaywright();
  const { server, baseUrl } = await startStaticServer(DEMO_DIST_DIR);
  const launchOpts = {
    headless: true,
    args: ["--no-sandbox", "--disable-gpu-vsync"],
  };
  if (fs.existsSync(CHROME_CANDIDATE)) {
    launchOpts.executablePath = CHROME_CANDIDATE;
  }
  const browser = await pw.chromium.launch(launchOpts);
  try {
    const outBase = resolveOutBaseDir();
    for (const locale of locales) {
      console.log(`\n=== Capturing README assets for locale: ${locale} ===`);
      await runLocaleCaptures(browser, baseUrl, locale, path.join(outBase, locale), only);
    }
  } finally {
    await browser.close().catch(() => {});
    await new Promise((r) => server.close(r));
  }
}

main().catch((err) => {
  console.error("[capture-full] FAILED:", err);
  process.exit(1);
});
