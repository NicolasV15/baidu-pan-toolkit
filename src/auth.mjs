#!/usr/bin/env node
/**
 * 百度网盘 4 模式合一 OAuth 授权与体检工具（零依赖，Node >= 18）
 *
 * 支持 4 种无缝登录体验：
 *   1) 直接输入 Token / API Key：
 *        node src/auth.mjs login --token "<access_token或完整回调URL>"
 *        node src/auth.mjs set-token "<access_token或完整回调URL>"
 *   2) 本地 127.0.0.1 回调（点击链接即自动拿结果，零复制，支持 code 与隐式 #token）：
 *        node src/auth.mjs login --mode callback [--port 18923] [--client-id <AppKey>] [--client-secret <Secret>]
 *   3) Device Code 扫码/点链自动轮询（企业/自建应用，零复制 + refresh_token 自动续期）：
 *        node src/auth.mjs login --mode device --client-id <AppKey> --client-secret <Secret>
 *   4) 官方个人限时体验（零门槛默认模式 + 剪贴板自动捕获）：
 *        node src/auth.mjs login
 *        → 自动拉取官方最新体验 client_id → 自动打开浏览器 → 复制地址栏(⌘L ⌘C)自动捕获验真落盘
 *
 * 其他命令：
 *   node src/auth.mjs status [--json]    # 检查当前登录态、账号、空间容量与过期时间
 *   node src/auth.mjs refresh            # 刷新企业应用 refresh_token
 *   node src/auth.mjs logout [--all]     # 清除本地凭据
 */

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_TRIAL_CLIENT_ID,
  clearEnvAuth,
  findEnvFile,
  maskToken,
  parseTokenFromInput,
  refreshAccessToken,
  resolveAuth,
  writeEnvFile,
} from "./lib/auth-store.mjs";
import { getQuota, getUserInfo } from "./lib/openapi.mjs";

const OFFICIAL_MCP_README_API = "https://api.github.com/repos/baidu-netdisk/mcp/readme";
const OFFICIAL_MCP_README_RAW = "https://raw.githubusercontent.com/baidu-netdisk/mcp/main/README.md";
const VIP_LABELS = { 0: "普通用户", 1: "普通会员 (VIP)", 2: "超级会员 (SVIP)" };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => process.stderr.write(`[auth] ${a.join(" ")}\n`);

function humanBytes(n) {
  n = Number(n) || 0;
  if (n >= 1024 ** 4) return (n / 1024 ** 4).toFixed(2) + " TB";
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + " GB";
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + " MB";
  if (n >= 1024) return (n / 1024).toFixed(0) + " KB";
  return `${n} B`;
}

/** 从官方 baidu-netdisk/mcp README 动态提取最新个人限时体验 client_id（离线自动回退内置值） */
export async function fetchLatestTrialClientId({ offline = false } = {}) {
  if (offline) return { clientId: DEFAULT_TRIAL_CLIENT_ID, source: "builtin" };

  const extract = (text) => {
    const m = /openapi\.baidu\.com\/oauth\/2\.0\/authorize\?[^"'\s)]*client_id=([A-Za-z0-9_-]{16,64})/.exec(text);
    return m ? m[1] : null;
  };

  try {
    const res = await fetch(OFFICIAL_MCP_README_API, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "baidu-pan-toolkit" },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const json = await res.json();
      const md = json.content ? Buffer.from(json.content, "base64").toString("utf8") : "";
      const id = extract(md);
      if (id) return { clientId: id, source: "official-mcp-readme" };
    }
  } catch {}

  try {
    const res = await fetch(OFFICIAL_MCP_README_RAW, {
      headers: { "User-Agent": "baidu-pan-toolkit" },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const id = extract(await res.text());
      if (id) return { clientId: id, source: "official-mcp-raw" };
    }
  } catch {}

  return { clientId: DEFAULT_TRIAL_CLIENT_ID, source: "builtin-fallback" };
}

function openBrowser(url) {
  try {
    let cmd;
    let args;
    if (process.platform === "darwin") {
      cmd = "open";
      args = [url];
    } else if (process.platform === "win32") {
      cmd = "cmd";
      args = ["/c", "start", "", url];
    } else {
      cmd = "xdg-open";
      args = [url];
    }
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function readClipboard() {
  return new Promise((resolve) => {
    let candidates;
    if (process.platform === "darwin") {
      candidates = [["pbpaste", []]];
    } else if (process.platform === "win32") {
      candidates = [["powershell", ["-NoProfile", "-Command", "Get-Clipboard"]]];
    } else {
      candidates = [
        ["wl-paste", ["--no-newline"]],
        ["xclip", ["-o", "-selection", "clipboard"]],
        ["xsel", ["--clipboard", "--output"]],
      ];
    }

    const tryNext = (idx) => {
      if (idx >= candidates.length) return resolve(null);
      const [cmd, args] = candidates[idx];
      execFile(cmd, args, { timeout: 1500, maxBuffer: 64 * 1024 }, (err, stdout) => {
        if (!err && typeof stdout === "string") return resolve(stdout);
        tryNext(idx + 1);
      });
    };
    tryNext(0);
  });
}

async function verifyAndPersistToken({
  accessToken,
  expiresIn = null,
  refreshToken = null,
  clientId = null,
  clientSecret = null,
  tokenFile = null,
  jsonOut = false,
}) {
  const uinfo = await getUserInfo(accessToken);
  const expiresAt = expiresIn
    ? new Date(Date.now() + Number(expiresIn) * 1000).toISOString()
    : null;

  const envFile = findEnvFile(tokenFile);
  const patch = { BAIDU_PAN_TOKEN: accessToken };
  if (expiresAt) patch.BAIDU_PAN_TOKEN_EXPIRES_AT = expiresAt;
  if (refreshToken) patch.BAIDU_PAN_REFRESH_TOKEN = refreshToken;
  if (clientId) patch.BAIDU_PAN_CLIENT_ID = clientId;
  if (clientSecret) patch.BAIDU_PAN_CLIENT_SECRET = clientSecret;
  writeEnvFile(envFile, patch);

  const summary = {
    authenticated: true,
    baidu_name: uinfo.baidu_name || uinfo.netdisk_name || "(已登录)",
    vip_type: uinfo.vip_type ?? 0,
    vip_label: VIP_LABELS[uinfo.vip_type] || `VIP(${uinfo.vip_type})`,
    env_file: envFile,
    token_masked: maskToken(accessToken),
    expires_at: expiresAt,
    auto_refresh: Boolean(refreshToken && clientId && clientSecret),
  };

  if (jsonOut) {
    process.stdout.write(JSON.stringify({ code: 0, data: summary }, null, 2) + "\n");
  } else {
    log(`✅ 授权成功！账号：${summary.baidu_name}（${summary.vip_label}）`);
    log(`   凭据已加密权限(0600)写入：${envFile}`);
    if (expiresAt) {
      const days = Math.max(0, Math.round((Date.parse(expiresAt) - Date.now()) / 86400_000));
      log(`   Token 有效期至：${expiresAt.slice(0, 10)}（约 ${days} 天）${summary.auto_refresh ? "，已启用自动续期" : ""}`);
    }
    log(`   下一步自检：node src/bridge.mjs --selftest`);
  }
  return summary;
}

/** 模式 2：本地 127.0.0.1 回调服务器（支持 code 换 token，也支持无 secret 隐式 #access_token 自动回传） */
async function loginViaLocalCallback({ clientId, clientSecret, port = 18923, noOpen = false, tokenFile = null, jsonOut = false }) {
  if (!clientId) {
    throw new Error("本地回调模式需要传入 --client-id <你的AppKey>（并在开放平台应用后台登记 http://127.0.0.1:" + port + "/callback）");
  }
  const state = crypto.randomBytes(18).toString("base64url");
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const useCode = Boolean(clientSecret);

  const authUrl = new URL("https://openapi.baidu.com/oauth/2.0/authorize");
  authUrl.searchParams.set("response_type", useCode ? "code" : "token");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", "basic,netdisk");
  authUrl.searchParams.set("display", "page");
  authUrl.searchParams.set("state", state);

  const successHtml = `<!doctype html><meta charset="utf-8"><title>百度网盘授权成功</title>
  <body style="font-family:system-ui,sans-serif;max-width:460px;margin:80px auto;text-align:center">
  <h2>✅ 百度网盘授权成功</h2><p>凭据已自动写入本地 <code>baidu-pan-mcp.env</code>，可以直接关闭此标签页。</p></body>`;

  const implicitHtml = `<!doctype html><meta charset="utf-8"><title>正在完成授权…</title>
  <body style="font-family:system-ui,sans-serif;max-width:460px;margin:80px auto;text-align:center">
  <h2 id="t">正在将授权结果传回本地终端…</h2><p id="m"></p>
  <script>
  (async () => {
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    const body = {
      access_token: hash.get('access_token'),
      expires_in: hash.get('expires_in'),
      state: hash.get('state'),
      error: hash.get('error'),
      error_description: hash.get('error_description')
    };
    const r = await fetch('/submit', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body) });
    if (r.ok) {
      document.getElementById('t').textContent = '✅ 百度网盘授权成功';
      document.getElementById('m').textContent = '凭据已自动保存，可以直接关闭此标签页。';
    } else {
      document.getElementById('t').textContent = '❌ 授权失败';
      document.getElementById('m').textContent = await r.text();
    }
  })();
  </script></body>`;

  let resolveDone;
  let rejectDone;
  const donePromise = new Promise((res, rej) => {
    resolveDone = res;
    rejectDone = rej;
  });

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      if (req.method === "GET" && u.pathname === "/callback") {
        if (!useCode) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(implicitHtml);
          return;
        }
        const err = u.searchParams.get("error");
        if (err) {
          const msg = u.searchParams.get("error_description") || err;
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(`授权失败：${msg}`);
          rejectDone(new Error(`用户取消或授权失败：${msg}`));
          return;
        }
        if (u.searchParams.get("state") !== state) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("state 校验失败");
          return;
        }
        const code = u.searchParams.get("code");
        const tokenUrl = new URL("https://openapi.baidu.com/oauth/2.0/token");
        tokenUrl.searchParams.set("grant_type", "authorization_code");
        tokenUrl.searchParams.set("code", code);
        tokenUrl.searchParams.set("client_id", clientId);
        tokenUrl.searchParams.set("client_secret", clientSecret);
        tokenUrl.searchParams.set("redirect_uri", redirectUri);
        const tr = await fetch(tokenUrl.toString(), { headers: { Accept: "application/json" } });
        const td = await tr.json();
        if (!tr.ok || td.error || !td.access_token) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(`换取 Token 失败：${td.error_description || td.error || tr.status}`);
          rejectDone(new Error(`换取 Token 失败：${td.error_description || td.error || tr.status}`));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(successHtml);
        resolveDone({
          accessToken: td.access_token,
          refreshToken: td.refresh_token || null,
          expiresIn: Number(td.expires_in) || null,
        });
        return;
      }

      if (req.method === "POST" && u.pathname === "/submit") {
        let raw = "";
        for await (const c of req) raw += c;
        const payload = JSON.parse(raw || "{}");
        if (payload.error) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(payload.error_description || payload.error);
          rejectDone(new Error(`授权失败：${payload.error_description || payload.error}`));
          return;
        }
        if (payload.state !== state || !payload.access_token) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("state 不匹配或缺少 access_token");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("ok");
        resolveDone({
          accessToken: payload.access_token,
          refreshToken: null,
          expiresIn: Number(payload.expires_in) || null,
        });
        return;
      }

      res.writeHead(404);
      res.end("Not Found");
    } catch (err) {
      res.writeHead(500);
      res.end(String(err.message || err));
      rejectDone(err);
    }
  });

  await new Promise((res, rej) => {
    server.once("error", rej);
    server.listen(port, "127.0.0.1", res);
  });

  log(`本地回调服务已启动：${redirectUri}（${useCode ? "授权码模式 + 自动续期" : "简化模式"}）`);
  log(`授权链接：${authUrl.toString()}`);
  if (!noOpen) {
    if (openBrowser(authUrl.toString())) log("已自动打开浏览器，请在页面点击「授权」…");
  }

  const timer = setTimeout(() => rejectDone(new Error("等待浏览器授权超时（5 分钟）")), 5 * 60_000);
  try {
    const result = await donePromise;
    return await verifyAndPersistToken({
      ...result,
      clientId,
      clientSecret,
      tokenFile,
      jsonOut,
    });
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

/** 模式 3：Device Code 扫码/点链自动轮询（企业/自建应用，零复制 + 自动续期） */
async function loginViaDeviceCode({ clientId, clientSecret, noOpen = false, tokenFile = null, jsonOut = false }) {
  if (!clientId || !clientSecret) {
    throw new Error("Device Code 自动轮询模式需要 --client-id <AppKey> 和 --client-secret <SecretKey>");
  }
  const u = new URL("https://openapi.baidu.com/oauth/2.0/device/code");
  u.searchParams.set("response_type", "device_code");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("scope", "basic,netdisk");

  const res = await fetch(u.toString(), { headers: { Accept: "application/json" } });
  const dc = await res.json();
  if (!res.ok || !dc.device_code) {
    throw new Error(`申请 Device Code 失败：${dc.error_description || dc.error || res.status}`);
  }

  log(`请打开以下链接或扫码完成授权（授权后终端将自动拿到凭据，无需复制）：`);
  log(`  授权页：${dc.verification_url}   输入授权码：${dc.user_code}`);
  if (dc.qrcode_url) log(`  二维码：${dc.qrcode_url}`);
  if (!noOpen) openBrowser(dc.qrcode_url || dc.verification_url);

  const intervalMs = Math.max(5, Number(dc.interval) || 5) * 1000;
  const deadline = Date.now() + (Number(dc.expires_in) || 300) * 1000;

  while (Date.now() < deadline) {
    await sleep(intervalMs);
    const tu = new URL("https://openapi.baidu.com/oauth/2.0/token");
    tu.searchParams.set("grant_type", "device_token");
    tu.searchParams.set("code", dc.device_code);
    tu.searchParams.set("client_id", clientId);
    tu.searchParams.set("client_secret", clientSecret);
    const tr = await fetch(tu.toString(), { headers: { Accept: "application/json" } });
    const td = await tr.json().catch(() => ({}));
    if (td.access_token) {
      return await verifyAndPersistToken({
        accessToken: td.access_token,
        refreshToken: td.refresh_token || null,
        expiresIn: Number(td.expires_in) || null,
        clientId,
        clientSecret,
        tokenFile,
        jsonOut,
      });
    }
    if (td.error === "authorization_pending" || td.error === "slow_down") continue;
    throw new Error(`Device 授权失败：${td.error_description || td.error || tr.status}`);
  }
  throw new Error("Device Code 已过期，请重新运行登录");
}

/** 模式 4：官方个人限时体验（自动拉最新 client_id + 自动开页 + 后台剪贴板自动捕获 + 粘贴双通道） */
async function loginViaTrialOob({
  clientId = null,
  offline = false,
  noOpen = false,
  printUrlOnly = false,
  clipboardNow = false,
  tokenFile = null,
  jsonOut = false,
}) {
  const resolved = clientId
    ? { clientId, source: "arg" }
    : await fetchLatestTrialClientId({ offline });

  const authUrl = new URL("https://openapi.baidu.com/oauth/2.0/authorize");
  authUrl.searchParams.set("response_type", "token");
  authUrl.searchParams.set("client_id", resolved.clientId);
  authUrl.searchParams.set("redirect_uri", "oob");
  authUrl.searchParams.set("scope", "basic,netdisk");
  authUrl.searchParams.set("display", "popup");

  if (printUrlOnly) {
    if (jsonOut) {
      process.stdout.write(
        JSON.stringify(
          {
            code: 0,
            data: {
              mode: "trial",
              client_id_source: resolved.source,
              auth_url: authUrl.toString(),
              next_step: "在浏览器点击授权后，复制跳转后的完整地址栏并执行：node src/pan.mjs auth set-token '<回调URL或token>'",
            },
          },
          null,
          2
        ) + "\n"
      );
    } else {
      process.stdout.write(authUrl.toString() + "\n");
    }
    return;
  }

  // 直接从剪贴板读取模式
  if (clipboardNow) {
    const clip = await readClipboard();
    const parsed = parseTokenFromInput(clip);
    if (!parsed) {
      throw new Error("剪贴板中未检测到百度网盘回调 URL 或 access_token，请先在浏览器授权并复制地址栏后重试。");
    }
    return await verifyAndPersistToken({
      accessToken: parsed.accessToken,
      expiresIn: parsed.expiresIn,
      tokenFile,
      jsonOut,
    });
  }

  log(`已获取官方个人限时体验 client_id（来源：${resolved.source}）`);
  log(`授权链接：${authUrl.toString()}`);

  const initialClip = await readClipboard();
  if (!noOpen) {
    if (openBrowser(authUrl.toString())) {
      log("已自动打开浏览器。请在页面点击「授权」，跳转后按 ⌘L → ⌘C（Windows: Ctrl+L → Ctrl+C）复制地址栏。");
    }
  }
  log("正在等待授权结果：");
  log("  • 本机模式：复制完地址栏后无需粘贴，本终端将自动从剪贴板捕获并保存；");
  log("  • 远程/SSH 模式：直接在此粘贴完整跳转 URL 或 access_token 后回车即可。");

  const captured = await new Promise((resolve, reject) => {
    let finished = false;
    let pollTimer = null;
    let timeoutTimer = null;
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });

    const finish = (err, val) => {
      if (finished) return;
      finished = true;
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      try {
        rl.close();
      } catch {}
      if (err) reject(err);
      else resolve(val);
    };

    // 通道 A：后台自动监听剪贴板变化
    let lastClip = initialClip;
    pollTimer = setInterval(async () => {
      const cur = await readClipboard();
      if (!cur || cur === lastClip) return;
      lastClip = cur;
      const parsed = parseTokenFromInput(cur);
      if (parsed) {
        log("检测到剪贴板中的授权结果，正在验真并保存…");
        finish(null, parsed);
      }
    }, 800);

    // 通道 B：终端直接输入/粘贴（直接回车也会立即读一次剪贴板）
    rl.on("line", async (line) => {
      const trimmed = line.trim();
      const target = trimmed || (await readClipboard()) || "";
      const parsed = parseTokenFromInput(target);
      if (parsed) {
        finish(null, parsed);
      } else {
        log("未识别到有效的回调 URL 或 access_token，请复制完整地址栏后重试（或 Ctrl+C 取消）：");
      }
    });
    rl.on("SIGINT", () => finish(new Error("已取消授权")));
    rl.on("close", () => {
      if (!finished) finish(new Error("输入流已结束，未收到授权结果"));
    });

    timeoutTimer = setTimeout(() => finish(new Error("等待授权超时（5 分钟）")), 5 * 60_000);
  });

  return await verifyAndPersistToken({
    accessToken: captured.accessToken,
    expiresIn: captured.expiresIn,
    tokenFile,
    jsonOut,
  });
}

async function cmdStatus(opts) {
  const auth = resolveAuth(opts);
  const out = {
    authenticated: false,
    token_source: auth.source,
    env_file: auth.envFile,
    token_masked: maskToken(auth.token),
    expires_at: auth.expiresAt,
    days_remaining: null,
    auto_refresh: auth.canAutoRefresh,
    user: null,
    quota: null,
    error: null,
  };

  if (auth.expiresAt) {
    const ms = Date.parse(auth.expiresAt) - Date.now();
    if (Number.isFinite(ms)) out.days_remaining = Number((ms / 86400_000).toFixed(1));
  }

  if (!auth.token) {
    out.error = "未配置 BAIDU_PAN_TOKEN，请运行：node src/pan.mjs auth login";
  } else {
    try {
      const [uinfo, quota] = await Promise.all([getUserInfo(auth.token), getQuota(auth.token)]);
      out.authenticated = true;
      out.user = {
        name: uinfo.baidu_name || uinfo.netdisk_name || "(已登录)",
        vip_type: uinfo.vip_type ?? 0,
        vip_label: VIP_LABELS[uinfo.vip_type] || `VIP(${uinfo.vip_type})`,
      };
      out.quota = {
        total_bytes: quota.total,
        used_bytes: quota.used,
        remaining_bytes: quota.remaining,
        total_display: humanBytes(quota.total),
        used_display: humanBytes(quota.used),
        remaining_display: humanBytes(quota.remaining),
        usage_percent: quota.usage_percent,
        expire_soon: quota.expire,
      };
    } catch (err) {
      out.error = err.message;
    }
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify({ code: out.authenticated ? 0 : 1, data: out }, null, 2) + "\n");
  } else if (out.authenticated) {
    console.log(`✅ 百度网盘已登录`);
    console.log(`   账号：${out.user.name}（${out.user.vip_label}）`);
    console.log(
      `   容量：已用 ${out.quota.used_display} / 总计 ${out.quota.total_display}（剩余 ${out.quota.remaining_display}，使用率 ${out.quota.usage_percent}%）`
    );
    console.log(`   凭据：${out.token_masked}（来源：${out.token_source}，文件：${out.env_file}）`);
    if (out.expires_at) {
      console.log(`   有效期：至 ${out.expires_at.slice(0, 10)}（剩余约 ${out.days_remaining} 天）`);
    }
    console.log(`   自动续期：${out.auto_refresh ? "已开启（企业应用 refresh_token）" : "未开启（个人体验模式，到期重跑 auth login）"}`);
  } else {
    console.log(`❌ 未登录或 Token 无效：${out.error}`);
    process.exitCode = 1;
  }
  return out;
}

function parseAuthArgs(argv) {
  const o = {
    sub: argv[0] && !argv[0].startsWith("-") ? argv[0] : "status",
    positional: [],
    mode: null,
    token: null,
    tokenFile: null,
    clientId: null,
    clientSecret: null,
    port: 18923,
    noOpen: false,
    printUrl: false,
    clipboard: false,
    offline: false,
    all: false,
    json: false,
    help: false,
  };
  const start = argv[0] && !argv[0].startsWith("-") ? 1 : 0;
  for (let i = start; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--mode") o.mode = argv[++i];
    else if (a === "--token") o.token = argv[++i];
    else if (a === "--token-file") o.tokenFile = argv[++i];
    else if (a === "--client-id") o.clientId = argv[++i];
    else if (a === "--client-secret") o.clientSecret = argv[++i];
    else if (a === "--port") o.port = Number(argv[++i]) || 18923;
    else if (a === "--no-open") o.noOpen = true;
    else if (a === "--print-url") o.printUrl = true;
    else if (a === "--clipboard") o.clipboard = true;
    else if (a === "--offline") o.offline = true;
    else if (a === "--all") o.all = true;
    else if (a === "--json") o.json = true;
    else if (a === "-h" || a === "--help") o.help = true;
    else o.positional.push(a);
  }
  return o;
}

function printHelp() {
  console.log(
    [
      "用法：node src/auth.mjs <login|set-token|status|refresh|logout> [选项]",
      "",
      "子命令：",
      "  login                一键 OAuth 授权（默认个人体验+剪贴板自动捕获；支持 --mode trial|callback|device）",
      "  set-token <值>       直接输入 access_token 或完整回调 URL，验真后写入 baidu-pan-mcp.env",
      "  status [--json]      检查登录态、账号、空间容量与 Token 剩余有效期",
      "  refresh              使用 refresh_token 刷新企业应用 Token",
      "  logout [--all]       清除本地 .env 中的登录凭据（--all 同时清除 client_id/secret）",
      "",
      "常用选项：",
      "  --token <值>         直接以 Token / 回调 URL 登录",
      "  --mode <模式>        trial（默认）| callback（本地127.0.0.1回调）| device（扫码自动轮询）",
      "  --client-id <id>     自定义开放平台 AppKey",
      "  --client-secret <sk> 自定义开放平台 SecretKey（启用扫码轮询与自动续期）",
      "  --port <端口>        callback 模式本地端口（默认 18923）",
      "  --print-url          仅输出最新授权链接，不打开浏览器（适合 AI 对话展示）",
      "  --clipboard          直接从当前剪贴板提取 Token 并保存",
      "  --no-open            不自动拉起浏览器",
      "  --offline            不联网拉取最新体验 client_id，使用内置值",
      "  --token-file <路径>  指定 .env 文件路径",
      "  --json               JSON 格式输出",
    ].join("\n")
  );
}

export async function runAuthCommand(argv) {
  const opts = parseAuthArgs(argv);
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.sub === "status") {
    await cmdStatus(opts);
    return;
  }

  if (opts.sub === "logout") {
    const res = clearEnvAuth(opts.tokenFile, { clearClient: opts.all });
    if (opts.json) {
      process.stdout.write(JSON.stringify({ code: 0, data: res }, null, 2) + "\n");
    } else {
      console.log(res.existed ? `✅ 已清除本地凭据：${res.file}` : `当前不存在凭据文件：${res.file}`);
    }
    return;
  }

  if (opts.sub === "refresh") {
    const auth = resolveAuth(opts);
    const refreshed = await refreshAccessToken(auth, { persist: true });
    if (opts.json) {
      process.stdout.write(
        JSON.stringify(
          { code: 0, data: { token_masked: maskToken(refreshed.accessToken), expires_at: refreshed.expiresAt } },
          null,
          2
        ) + "\n"
      );
    } else {
      console.log(`✅ Token 刷新成功（${maskToken(refreshed.accessToken)}），有效期至 ${refreshed.expiresAt || "未知"}`);
    }
    return;
  }

  if (opts.sub === "set-token") {
    const raw = opts.token || opts.positional[0];
    if (!raw) throw new Error("请提供 access_token 或完整回调 URL：node src/auth.mjs set-token '<值>'");
    const parsed = parseTokenFromInput(raw);
    if (!parsed) throw new Error("无法从输入中识别出有效的百度网盘 access_token");
    await verifyAndPersistToken({
      accessToken: parsed.accessToken,
      expiresIn: parsed.expiresIn,
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
      tokenFile: opts.tokenFile,
      jsonOut: opts.json,
    });
    return;
  }

  if (opts.sub === "login") {
    const direct = opts.token || opts.positional[0];
    if (direct) {
      const parsed = parseTokenFromInput(direct);
      if (!parsed) throw new Error("无法从 --token 中识别出有效的百度网盘 access_token");
      await verifyAndPersistToken({
        accessToken: parsed.accessToken,
        expiresIn: parsed.expiresIn,
        clientId: opts.clientId,
        clientSecret: opts.clientSecret,
        tokenFile: opts.tokenFile,
        jsonOut: opts.json,
      });
      return;
    }

    const existing = resolveAuth(opts);
    const clientId = opts.clientId || existing.clientId;
    const clientSecret = opts.clientSecret || existing.clientSecret;
    const mode = opts.mode || (clientId && clientSecret ? "device" : "trial");

    if (mode === "callback") {
      await loginViaLocalCallback({
        clientId,
        clientSecret,
        port: opts.port,
        noOpen: opts.noOpen,
        tokenFile: opts.tokenFile,
        jsonOut: opts.json,
      });
    } else if (mode === "device") {
      await loginViaDeviceCode({
        clientId,
        clientSecret,
        noOpen: opts.noOpen,
        tokenFile: opts.tokenFile,
        jsonOut: opts.json,
      });
    } else {
      await loginViaTrialOob({
        clientId: opts.clientId,
        offline: opts.offline,
        noOpen: opts.noOpen,
        printUrlOnly: opts.printUrl,
        clipboardNow: opts.clipboard,
        tokenFile: opts.tokenFile,
        jsonOut: opts.json,
      });
    }
    return;
  }

  throw new Error(`未知 auth 子命令：${opts.sub}（加 --help 查看用法）`);
}

const isDirect = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirect) {
  runAuthCommand(process.argv.slice(2)).catch((err) => {
    log(`失败：${err.message}`);
    process.exit(1);
  });
}
