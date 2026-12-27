/**
 * 统一凭据、环境变量与回端链接模块（零依赖，Node >= 18）
 *
 * - 统一查找/读写 baidu-pan-mcp.env（写文件自动设为 0600 权限）
 * - 支持 BAIDU_PAN_TOKEN / BAIDU_PAN_TOKEN_EXPIRES_AT / BAIDU_PAN_REFRESH_TOKEN
 *   以及企业应用 BAIDU_PAN_CLIENT_ID / BAIDU_PAN_CLIENT_SECRET
 * - 支持企业应用 refresh_token 自动续期
 * - 统一解析纯 token、完整 login_success#access_token=... URL 与 fragment
 * - 统一生成百度网盘官方网页端直达链接（return_url / return_markdown）
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");

export const DEFAULT_TRIAL_CLIENT_ID = "QHOuRXiepJBMjtk0esLhrPoNlQyYd0mF";
export const AUTH_ERRNOS = new Set([-6, 110, 111, 2003]);

/** 返回跨客户端共享的用户级凭据路径（0600 权限，支持 XDG / Windows APPDATA） */
export function getGlobalEnvFile() {
  if (process.platform === "win32") {
    const base = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(base, "baidu-pan-toolkit", "baidu-pan-mcp.env");
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(xdg, "baidu-pan-toolkit", "baidu-pan-mcp.env");
}

/**
 * 找 token 文件：
 * - 显式参数 → 环境变量 BAIDU_PAN_ENV_FILE → 用户级共享路径(~/.config/baidu-pan-toolkit/) → 仓库根目录 → 仓库 src 目录
 * - 写入模式（forWrite=true）不扫 process.cwd()，防止在任意用户项目目录中误写或被同名文件劫持；
 *   若尚无共享文件且无仓库凭据，默认落盘到用户级共享路径（一次登录，全客户端通用）。
 */
export function findEnvFile(explicit, { forWrite = false } = {}) {
  if (explicit) return path.resolve(explicit);
  if (process.env.BAIDU_PAN_ENV_FILE) return path.resolve(process.env.BAIDU_PAN_ENV_FILE);
  const globalFile = getGlobalEnvFile();
  const candidates = forWrite
    ? [globalFile, path.join(REPO_ROOT, "baidu-pan-mcp.env")]
    : [
        globalFile,
        path.join(REPO_ROOT, "baidu-pan-mcp.env"),
        path.join(REPO_ROOT, "src", "baidu-pan-mcp.env"),
        path.join(process.cwd(), "baidu-pan-mcp.env"),
      ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return globalFile;
}

export function readEnvFile(filePath) {
  const out = {};
  let txt;
  try {
    txt = fs.readFileSync(filePath, "utf8");
  } catch {
    return out;
  }
  for (const line of txt.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

function formatEnvValue(val) {
  const s = String(val ?? "");
  if (/[\s#'"`]/.test(s)) return JSON.stringify(s);
  return s;
}

/**
 * 原子更新 .env 文件，保留原有注释与未改动键，并设置 0600 权限。
 * patch 中值为 null/undefined 表示删除该键。
 */
export function writeEnvFile(filePath, patch) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  let lines = [];
  if (fs.existsSync(resolved)) {
    lines = fs.readFileSync(resolved, "utf8").split(/\r?\n/);
  } else {
    lines = [
      "# 百度网盘凭据配置（本文件已在 .gitignore 中，切勿提交到仓库）",
      "# 生成方式：node src/pan.mjs auth login",
    ];
  }

  const remaining = new Map(Object.entries(patch));
  const nextLines = [];
  for (const line of lines) {
    const m = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/.exec(line);
    if (m && remaining.has(m[2])) {
      const val = remaining.get(m[2]);
      remaining.delete(m[2]);
      if (val === null || val === undefined || val === "") {
        continue;
      }
      nextLines.push(`${m[1]}${m[2]}=${formatEnvValue(val)}`);
    } else {
      nextLines.push(line);
    }
  }

  for (const [k, v] of remaining.entries()) {
    if (v === null || v === undefined || v === "") continue;
    nextLines.push(`${k}=${formatEnvValue(v)}`);
  }

  const content = nextLines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\n*$/, "\n");
  const tmpPath = `${resolved}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {
    // Windows 上忽略 chmod
  }
  fs.renameSync(tmpPath, resolved);
  try {
    fs.chmodSync(resolved, 0o600);
  } catch {}
  return resolved;
}

/** 整组原子持久化一套认证凭据（未提供的关联字段置 null 清除，防止换号后残留旧续期凭据） */
export function persistAuthBundle(
  filePath,
  { accessToken, expiresAt = null, refreshToken = null, clientId = null, clientSecret = null } = {}
) {
  const resolved = findEnvFile(filePath, { forWrite: true });
  writeEnvFile(resolved, {
    BAIDU_PAN_TOKEN: accessToken,
    BAIDU_PAN_TOKEN_EXPIRES_AT: expiresAt || null,
    BAIDU_PAN_REFRESH_TOKEN: refreshToken || null,
    BAIDU_PAN_CLIENT_ID: clientId || null,
    BAIDU_PAN_CLIENT_SECRET: clientSecret || null,
  });
  return resolved;
}

/** 清除本地 .env 中的登录凭据（保留 client_id 等非敏感配置或一并清除可选） */
export function clearEnvAuth(filePath, { clearClient = false } = {}) {
  const resolved = findEnvFile(filePath);
  if (!fs.existsSync(resolved)) return { file: resolved, existed: false };
  const patch = {
    BAIDU_PAN_TOKEN: null,
    BAIDU_PAN_TOKEN_EXPIRES_AT: null,
    BAIDU_PAN_REFRESH_TOKEN: null,
  };
  if (clearClient) {
    patch.BAIDU_PAN_CLIENT_ID = null;
    patch.BAIDU_PAN_CLIENT_SECRET = null;
  }
  writeEnvFile(resolved, patch);
  return { file: resolved, existed: true };
}

/**
 * 从用户输入/剪贴板中提取 access_token 和 expires_in。
 * 兼容：
 *   - 完整回调 URL：https://openapi.baidu.com/oauth/2.0/login_success#expires_in=2592000&access_token=121.xxx...
 *   - URL fragment / query：access_token=121.xxx&expires_in=2592000
 *   - 纯 access_token：121.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.Y...
 *   - 带 BAIDU_PAN_TOKEN=... 的单行文本
 */
export function parseTokenFromInput(raw) {
  const text = String(raw || "").trim().replace(/^['"]+|['"]+$/g, "").trim();
  if (!text) return null;

  // 1) 包含 access_token= 的 URL / fragment / query
  const hashIdx = text.indexOf("#");
  const queryIdx = text.indexOf("?");
  if (/access_token\s*=/.test(text)) {
    const candidateParts = [];
    if (hashIdx >= 0) candidateParts.push(text.slice(hashIdx + 1));
    if (queryIdx >= 0) candidateParts.push(text.slice(queryIdx + 1).split("#")[0]);
    candidateParts.push(text);
    for (const part of candidateParts) {
      try {
        const sp = new URLSearchParams(part);
        const tok = (sp.get("access_token") || "").trim();
        if (tok && isLikelyBaiduToken(tok)) {
          const expRaw = sp.get("expires_in");
          const expiresIn = expRaw && Number(expRaw) > 0 ? Number(expRaw) : null;
          return { accessToken: tok, expiresIn, format: "url" };
        }
      } catch {}
      const m = /(?:^|[&#?])access_token=([A-Za-z0-9._-]{20,})/.exec(part);
      if (m) {
        const em = /(?:^|[&#?])expires_in=(\d+)/.exec(part);
        return {
          accessToken: decodeURIComponent(m[1]),
          expiresIn: em ? Number(em[1]) : null,
          format: "url",
        };
      }
    }
  }

  // 2) BAIDU_PAN_TOKEN=xxx 形式
  const envMatch = /BAIDU_PAN_TOKEN\s*=\s*['"]?([A-Za-z0-9._-]{20,})['"]?/.exec(text);
  if (envMatch) {
    return { accessToken: envMatch[1], expiresIn: null, format: "env" };
  }

  // 3) 纯 token（无空白与 URL 符号）
  const singleLine = text.split(/\r?\n/)[0].trim();
  if (isLikelyBaiduToken(singleLine)) {
    return { accessToken: singleLine, expiresIn: null, format: "raw" };
  }

  return null;
}

/** 粗略校验百度 access_token 格式，避免剪贴板误匹配普通文字 */
export function isLikelyBaiduToken(str) {
  if (!str || typeof str !== "string") return false;
  if (/\s/.test(str) || str.includes("://")) return false;
  // 百度标准 OAuth token 通常形如 121.<32位hex>.<Y/S...>.<timestamp>.<uid> 或长度 >= 24 的安全字符
  if (/^\d{2,3}\.[0-9a-fA-F]{16,}\.[A-Za-z0-9._-]{10,}$/.test(str)) return true;
  if (/^[A-Za-z0-9._-]{32,256}$/.test(str) && str.includes(".")) return true;
  return false;
}

export function resolveAuth(opts = {}) {
  const envFile = findEnvFile(opts.tokenFile);
  const envData = readEnvFile(envFile);

  let token = null;
  let source = "none";
  if (opts.token && String(opts.token).trim()) {
    token = String(opts.token).trim();
    source = "arg";
  } else if (opts.tokenFile) {
    if (envData.BAIDU_PAN_TOKEN && envData.BAIDU_PAN_TOKEN.trim()) {
      token = envData.BAIDU_PAN_TOKEN.trim();
      source = "file";
    }
  } else if (process.env.BAIDU_PAN_TOKEN && process.env.BAIDU_PAN_TOKEN.trim()) {
    token = process.env.BAIDU_PAN_TOKEN.trim();
    source = "env";
  } else if (envData.BAIDU_PAN_TOKEN && envData.BAIDU_PAN_TOKEN.trim()) {
    token = envData.BAIDU_PAN_TOKEN.trim();
    source = "file";
  }

  // 整组按 token 来源隔离解析 refresh_token / client_id / client_secret / expires_at，杜绝显式文件混用异号环境变量续期
  let refreshToken = null;
  let clientId = null;
  let clientSecret = null;
  let expiresAt = null;
  if (source === "arg") {
    refreshToken = (opts.refreshToken || "").trim() || null;
    clientId = (opts.clientId || "").trim() || null;
    clientSecret = (opts.clientSecret || "").trim() || null;
    expiresAt = null;
  } else if (source === "env") {
    refreshToken = (opts.refreshToken || process.env.BAIDU_PAN_REFRESH_TOKEN || "").trim() || null;
    clientId = (opts.clientId || process.env.BAIDU_PAN_CLIENT_ID || "").trim() || null;
    clientSecret = (opts.clientSecret || process.env.BAIDU_PAN_CLIENT_SECRET || "").trim() || null;
    expiresAt = (process.env.BAIDU_PAN_TOKEN_EXPIRES_AT || "").trim() || null;
  } else if (source === "file") {
    refreshToken = (opts.refreshToken || envData.BAIDU_PAN_REFRESH_TOKEN || "").trim() || null;
    clientId = (opts.clientId || envData.BAIDU_PAN_CLIENT_ID || "").trim() || null;
    clientSecret = (opts.clientSecret || envData.BAIDU_PAN_CLIENT_SECRET || "").trim() || null;
    expiresAt = (envData.BAIDU_PAN_TOKEN_EXPIRES_AT || "").trim() || null;
  } else {
    clientId = (opts.clientId || (opts.tokenFile ? envData.BAIDU_PAN_CLIENT_ID : process.env.BAIDU_PAN_CLIENT_ID || envData.BAIDU_PAN_CLIENT_ID) || "").trim() || null;
    clientSecret = (opts.clientSecret || (opts.tokenFile ? envData.BAIDU_PAN_CLIENT_SECRET : process.env.BAIDU_PAN_CLIENT_SECRET || envData.BAIDU_PAN_CLIENT_SECRET) || "").trim() || null;
  }

  return {
    token,
    source,
    envFile,
    refreshToken,
    clientId,
    clientSecret,
    expiresAt,
    canAutoRefresh: Boolean(refreshToken && clientId && clientSecret),
  };
}

export function isAuthError(errOrRes) {
  if (!errOrRes) return false;
  if (typeof errOrRes === "object" && AUTH_ERRNOS.has(errOrRes.errno)) return true;
  const m = String(errOrRes?.message ?? errOrRes);
  return /auth fail|token fail|invalid.?token|errno"?\s*:?\s*(-6|110|111|2003)|401|403/i.test(m);
}

/** 使用 refresh_token 刷新企业应用 token，并回写 .env */
export async function refreshAccessToken(auth, { persist = true } = {}) {
  if (!auth.refreshToken || !auth.clientId || !auth.clientSecret) {
    throw new Error(
      "当前未配置企业应用 refresh_token / client_id / client_secret，无法自动刷新；个人体验模式请运行：node src/pan.mjs auth login"
    );
  }
  const u = new URL("https://openapi.baidu.com/oauth/2.0/token");
  u.searchParams.set("grant_type", "refresh_token");
  u.searchParams.set("refresh_token", auth.refreshToken);
  u.searchParams.set("client_id", auth.clientId);
  u.searchParams.set("client_secret", auth.clientSecret);

  const res = await fetch(u.toString(), {
    headers: { Accept: "application/json", "User-Agent": "pan.baidu.com" },
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || !data.access_token) {
    throw new Error(`刷新 Token 失败：${data.error_description || data.error || `HTTP ${res.status}`}`);
  }
  const expiresAt = data.expires_in
    ? new Date(Date.now() + Number(data.expires_in) * 1000).toISOString()
    : null;
  if (persist && auth.envFile) {
    writeEnvFile(auth.envFile, {
      BAIDU_PAN_TOKEN: data.access_token,
      BAIDU_PAN_REFRESH_TOKEN: data.refresh_token || auth.refreshToken,
      ...(expiresAt ? { BAIDU_PAN_TOKEN_EXPIRES_AT: expiresAt } : {}),
    });
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || auth.refreshToken,
    expiresIn: Number(data.expires_in) || null,
    expiresAt,
  };
}

/**
 * 获取可用 token：
 * - 若不存在则给出清晰的 `node src/pan.mjs auth login` 指引
 * - 若距过期不足 24h 且配置了企业应用 refresh_token，则自动静默续期
 */
export async function ensureValidToken(opts = {}) {
  const auth = resolveAuth(opts);
  if (!auth.token) {
    throw new Error(
      `未找到 BAIDU_PAN_TOKEN（查找位置：${auth.envFile}）。请运行一键登录：node src/pan.mjs auth login`
    );
  }
  if (auth.canAutoRefresh && auth.expiresAt && auth.source === "file") {
    const remainMs = Date.parse(auth.expiresAt) - Date.now();
    if (Number.isFinite(remainMs) && remainMs < 24 * 3600 * 1000) {
      try {
        const refreshed = await refreshAccessToken(auth, { persist: true });
        return refreshed.accessToken;
      } catch {
        // 临期续期失败时仍先尝试现有 token（若彻底过期会由接口触发明确报错）
      }
    }
  }
  return auth.token;
}

/** 构造官方网页端直达链接（return_url / return_markdown） */
export function makeReturnLinks(remotePath, { isdir = false } = {}) {
  let normalized = String(remotePath || "/").trim();
  if (!normalized.startsWith("/")) normalized = "/" + normalized;
  if (normalized.length > 1) normalized = normalized.replace(/\/+$/, "");
  const targetDir = isdir ? normalized : normalized.replace(/\/[^/]+$/, "") || "/";
  const url = `https://pan.baidu.com/disk/main#/index?category=all&path=${encodeURIComponent(targetDir)}`;
  return {
    return_url: url,
    return_hint: "点击查看",
    return_markdown: `[点击查看](${url})`,
  };
}

export function maskToken(tok) {
  if (!tok) return "(未配置)";
  if (tok.length <= 12) return tok.slice(0, 4) + "…";
  return `${tok.slice(0, 8)}…${tok.slice(-4)}`;
}
