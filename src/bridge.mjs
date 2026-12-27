#!/usr/bin/env node
/**
 * 百度网盘增强型 MCP 网关（stdio <-> 官方远程 SSE + 本地原生全盘工具增强 + 零配置待授权热加载）
 *
 * 零配置升级亮点：
 *   - 零配置启动：未登录或 Token 失效时不崩溃退出，自动进入「待授权模式」；
 *     用户安装 Antigravity 插件即启用，无需在插件设置页手填 BAIDU_PAN_TOKEN
 *   - 内置 auth_status / auth_login 两个常驻 MCP 授权工具：
 *     直接在 AI 对话里获取最新官方 OAuth 链接并完成授权写入 .env（0600），
 *     授权成功后自动热连接远程 SSE 并发出 tools/list_changed，全程免重启
 *   - 透明保留官方远程 SSE 19 个真实可用的云端工具
 *   - 本地原生接管 3 个壳子工具（file_upload / file_download / file_sharelink_download）
 *     并补齐 4 个高频工具（file_move / file_copy / file_rename / file_read_text）
 *   - 严守安全红线：MCP 层绝不暴露任何删除工具（回收站仅走独立 src/trash.mjs 干跑 + 人工 --go）
 *   - 加 --passthrough 可随时切回纯净透传模式
 *
 * 用法：
 *   node src/bridge.mjs --selftest [--passthrough] [--token-file ./baidu-pan-mcp.env]
 *   node src/bridge.mjs [--passthrough] [--token-file ./baidu-pan-mcp.env]
 */

import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { fetchLatestTrialClientId } from "./auth.mjs";
import {
  ensureValidToken,
  findEnvFile,
  isAuthError,
  maskToken,
  parseTokenFromInput,
  resolveAuth,
  writeEnvFile,
} from "./lib/auth-store.mjs";
import { VERSION, formatVipLabel, humanBytes } from "./lib/format.mjs";
import { DEFAULT_MCP_SSE_URL, createSseParser } from "./lib/mcp-client.mjs";
import { getQuota, getUserInfo, moveOrCopyPath, renamePath } from "./lib/openapi.mjs";
import { downloadPath, readTextFile, sharelinkDownload, uploadPath } from "./lib/transfer.mjs";

const PROTOCOL_VERSION = "2025-06-18";

/** 安全红线：过滤/拦截任何上游可能新增的删除或清空类工具 */
export function isBlockedDeleteTool(name) {
  return /(?:^|[_-])(delete|remove|trash|recycle|purge|unlink|rm)(?:$|[_-])/i.test(String(name || ""));
}

function log(...a) {
  process.stderr.write(`[baidu-pan-bridge] ${a.join(" ")}\n`);
}

function parseArgs(argv) {
  const o = { sseUrl: DEFAULT_MCP_SSE_URL, token: null, tokenFile: null, selftest: false, passthrough: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--sse-url") o.sseUrl = argv[++i];
    else if (a === "--token") o.token = argv[++i];
    else if (a === "--token-file") o.tokenFile = argv[++i];
    else if (a === "--selftest") o.selftest = true;
    else if (a === "--passthrough") o.passthrough = true;
  }
  return o;
}

/**
 * 常驻本地授权工具（无论是否已登录均可用，支持零配置安装 + 对话内一键完成授权并热生效）
 */
export const LOCAL_AUTH_TOOLS = [
  {
    name: "auth_status",
    description:
      "检查百度网盘当前登录状态、账号信息、空间容量、Token 剩余有效期与自动续期状态。若未登录或已过期，同时返回最新的 OAuth 授权链接指引。",
    inputSchema: {
      type: "object",
      properties: {
        offline: { type: "boolean", description: "未登录时是否跳过联网拉取最新体验 client_id，默认 false" },
      },
    },
  },
  {
    name: "auth_login",
    description:
      "完成百度网盘 OAuth 授权（无需手动配置插件变量或重启客户端）：不传 token_or_url 时自动拉取官方最新体验 client_id 并返回可点击的 OAuth 授权链接；传入用户授权后复制的完整回调 URL 或 access_token 后，自动验真、以 0600 权限写入本地 .env 并立即热连接全部网盘工具。",
    inputSchema: {
      type: "object",
      properties: {
        token_or_url: {
          type: "string",
          description: "可选。用户授权后复制的完整回调 URL（含 #access_token=...）或纯 access_token；留空则仅生成最新授权链接",
        },
        client_id: { type: "string", description: "可选。自定义百度开放平台应用 AppKey" },
        client_secret: { type: "string", description: "可选。自定义应用 SecretKey（保存后可配合 CLI 启用自动续期）" },
        offline: { type: "boolean", description: "是否跳过联网拉取官方最新体验 client_id，默认 false" },
      },
    },
  },
];

/**
 * 本地原生增强文件工具定义（零 bdpan 依赖，支持全盘 /，绝不包含删除工具）
 */
export const LOCAL_ENHANCED_TOOLS = [
  {
    name: "file_upload",
    description:
      "将本机文件或文件夹原生上传到百度网盘全盘任意目录（零 bdpan 依赖；<=4MB 单步直传，>4MB 4MB 切片上传并自动命中秒传）。默认 ondup=fail 不覆盖同名文件，传入 overwrite=true 才覆盖。",
    inputSchema: {
      type: "object",
      properties: {
        local: { type: "string", description: "本机文件或目录的绝对路径" },
        remote: { type: "string", description: "网盘目标绝对路径（以 / 开头，支持全盘任意目录；以 / 结尾时自动保留原文件名）" },
        overwrite: { type: "boolean", description: "是否覆盖同名文件，默认 false（遇重名报错）" },
      },
      required: ["local", "remote"],
    },
  },
  {
    name: "file_download",
    description:
      "将百度网盘全盘任意文件或文件夹流式下载到本机（零 bdpan 依赖；支持 .part 临时文件原子替换与 Range 断点续传）。默认不覆盖已存在的本机同名文件，overwrite=true 才覆盖。",
    inputSchema: {
      type: "object",
      properties: {
        remote: { type: "string", description: "网盘绝对路径（以 / 开头）或文件 fs_id" },
        local: { type: "string", description: "本机落点绝对路径（文件或目标目录）" },
        overwrite: { type: "boolean", description: "本机已存在同名文件时是否覆盖，默认 false" },
      },
      required: ["remote", "local"],
    },
  },
  {
    name: "file_sharelink_download",
    description:
      "将百度网盘分享链接转存到用户网盘指定目录（不限 /apps/bdpan/），随后原生流式下载到本机目录。转存副本会保留在网盘中。",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "百度网盘分享链接，如 https://pan.baidu.com/s/1xxxx（可带 ?pwd=）" },
        local: { type: "string", description: "本机接收目录的绝对路径" },
        pwd: { type: "string", description: "提取码（链接已含 ?pwd= 时可省略）" },
        transfer_dir: { type: "string", description: "转存到的网盘绝对目录，默认 /分享转存/<当天日期>" },
        overwrite: { type: "boolean", description: "是否覆盖本机同名文件，默认 false" },
      },
      required: ["url", "local"],
    },
  },
  {
    name: "file_move",
    description:
      "将网盘文件或文件夹同步移动到目标目录（直调开放平台 xpan/filemanager opera=move，async=0，默认 ondup=fail，硬保护 / 与 /apps）。大规模整理请优先走五步流水线。",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "源网盘绝对路径（以 / 开头）" },
        dest: { type: "string", description: "目标父目录绝对路径（自动创建不存在的父目录）" },
        newname: { type: "string", description: "移动后的新文件名（可选，默认保留原名；注意这是文件名不是目录名）" },
        ondup: { type: "string", enum: ["fail", "newcopy", "skip"], description: "重名策略，默认 fail" },
      },
      required: ["from", "dest"],
    },
  },
  {
    name: "file_copy",
    description: "将网盘文件或文件夹同步复制到目标目录（直调 xpan/filemanager opera=copy，async=0，默认 ondup=fail）。",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "源网盘绝对路径" },
        dest: { type: "string", description: "目标父目录绝对路径" },
        newname: { type: "string", description: "复制后的文件名（可选，默认保留原名）" },
        ondup: { type: "string", enum: ["fail", "newcopy", "skip"], description: "重名策略，默认 fail" },
      },
      required: ["from", "dest"],
    },
  },
  {
    name: "file_rename",
    description: "同步重命名网盘文件或文件夹（直调 xpan/filemanager opera=rename，async=0，硬保护 / 与 /apps）。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "源文件或目录的网盘绝对路径" },
        newname: { type: "string", description: "新的文件或目录名（不含斜杠 /）" },
        ondup: { type: "string", enum: ["fail", "newcopy", "skip"], description: "重名策略，默认 fail" },
      },
      required: ["path", "newname"],
    },
  },
  {
    name: "file_read_text",
    description:
      "同步直读网盘纯文本文件正文（.txt / .md / .json / .csv / .log / 源代码等，补齐 file_content_create 不支持纯文本的空白；Word/PDF/PPT/Excel 请用 file_content_create + file_content_get）。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "网盘绝对路径或文件 fs_id" },
        max_bytes: { type: "number", description: "最大读取字节数，默认 2097152（2MB）" },
      },
      required: ["path"],
    },
  },
];

export const ALL_LOCAL_TOOLS = [...LOCAL_AUTH_TOOLS, ...LOCAL_ENHANCED_TOOLS];
export const LOCAL_AUTH_TOOL_MAP = new Map(LOCAL_AUTH_TOOLS.map((t) => [t.name, t]));
export const LOCAL_TOOL_MAP = new Map(ALL_LOCAL_TOOLS.map((t) => [t.name, t]));

/**
 * 百度官方 MCP 的 make_dir schema 误写着「需要urlencode」，但服务端不会解码，
 * 传入 %2F... 会在根目录直接建出字面量 /%2F... 文件夹。
 * 桥接层双保险：
 *   1) tools/list 修正 make_dir.path 的说明；
 *   2) tools/call(make_dir) 自动把误编码的 path 解码还原为原始 UTF-8 路径。
 */
export function normalizeMakeDirArgs(params) {
  if (!params || params.name !== "make_dir" || !params.arguments || typeof params.arguments.path !== "string") {
    return params;
  }
  const orig = params.arguments.path;
  if (!/%[0-9A-Fa-f]{2}/.test(orig)) return params;
  const candidate = orig.startsWith("/%2F") || orig.startsWith("/%2f") ? orig.slice(1) : orig;
  try {
    let decoded = candidate;
    for (let i = 0; i < 2 && /%[0-9A-Fa-f]{2}/.test(decoded); i++) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
    if (decoded.startsWith("/") && decoded !== orig) {
      log(`make_dir.path 检测到误 urlencode，已自动解码：${orig.slice(0, 60)} -> ${decoded}`);
      return { ...params, arguments: { ...params.arguments, path: decoded } };
    }
  } catch {
    // 含字面量 %（如 100%完成），保持原样
  }
  return params;
}

export function patchToolsListResult(result) {
  if (!result || !Array.isArray(result.tools)) return result;
  const filtered = [];
  for (const tool of result.tools) {
    if (isBlockedDeleteTool(tool?.name)) {
      log(`安全护栏已过滤上游删除类工具：${tool.name}`);
      continue;
    }
    if (tool?.name === "make_dir" && tool?.inputSchema?.properties?.path) {
      tool.inputSchema.properties.path.description =
        "创建文件夹的绝对路径，直接传原始 UTF-8 路径（以 / 开头），不要手动 urlencode（百度服务端不会解码，传 %2F 会在根目录误建字面量文件夹；桥接层已内置自动解码兜底）。";
    }
    filtered.push(tool);
  }
  return { ...result, tools: filtered };
}

/** 合并官方远端工具清单与本地原生增强工具（替换壳子 + 补齐缺失 + 注入常驻授权工具 + 过滤删除工具） */
export function mergeEnhancedTools(remoteTools) {
  const out = [];
  const seen = new Set();
  for (const t of remoteTools || []) {
    if (isBlockedDeleteTool(t?.name)) continue;
    if (LOCAL_TOOL_MAP.has(t.name)) {
      out.push(LOCAL_TOOL_MAP.get(t.name));
      seen.add(t.name);
    } else {
      out.push(t);
      seen.add(t.name);
    }
  }
  for (const lt of ALL_LOCAL_TOOLS) {
    if (!seen.has(lt.name)) out.push(lt);
  }
  return out;
}

async function buildTrialAuthPayload({ clientId = null, offline = false } = {}) {
  const resolved = clientId ? { clientId, source: "arg" } : await fetchLatestTrialClientId({ offline });
  const authUrl = new URL("https://openapi.baidu.com/oauth/2.0/authorize");
  authUrl.searchParams.set("response_type", "token");
  authUrl.searchParams.set("client_id", resolved.clientId);
  authUrl.searchParams.set("redirect_uri", "oob");
  authUrl.searchParams.set("scope", "basic,netdisk");
  authUrl.searchParams.set("display", "popup");
  const urlStr = authUrl.toString();
  return {
    client_id_source: resolved.source,
    auth_url: urlStr,
    auth_markdown: `[点击此处完成百度网盘授权](${urlStr})`,
  };
}

/** 执行本地授权工具（auth_status / auth_login），无需预先登录 */
export async function executeAuthTool(name, args = {}, opts = {}) {
  if (name === "auth_status") {
    const auth = resolveAuth({ token: opts.token, tokenFile: opts.tokenFile });
    const daysRemaining =
      auth.expiresAt && Number.isFinite(Date.parse(auth.expiresAt))
        ? Number(((Date.parse(auth.expiresAt) - Date.now()) / 86400_000).toFixed(1))
        : null;

    if (auth.token) {
      try {
        const [uinfo, quota] = await Promise.all([getUserInfo(auth.token), getQuota(auth.token)]);
        if (opts.onAuthenticated) await opts.onAuthenticated(auth.token);
        return {
          authenticated: true,
          user: {
            name: uinfo.baidu_name || uinfo.netdisk_name || "(已登录)",
            vip_type: uinfo.vip_type ?? 0,
            vip_label: formatVipLabel(uinfo.vip_type ?? 0),
          },
          quota: {
            total_display: humanBytes(quota.total),
            used_display: humanBytes(quota.used),
            remaining_display: humanBytes(quota.remaining),
            usage_percent: quota.usage_percent,
            expire_soon: quota.expire,
          },
          token_masked: maskToken(auth.token),
          token_source: auth.source,
          env_file: auth.envFile,
          expires_at: auth.expiresAt,
          days_remaining: daysRemaining,
          auto_refresh: auth.canAutoRefresh,
        };
      } catch (err) {
        const authLink = await buildTrialAuthPayload({ offline: Boolean(args.offline) });
        return {
          authenticated: false,
          reason: err.message,
          env_file: auth.envFile,
          ...authLink,
          next_steps: [
            "1. 打开上方授权链接并点击「授权」；",
            "2. 复制跳转后的完整地址栏（含 #access_token=...），粘贴回对话即可自动完成授权并热生效；",
            "3. 或在本机终端运行：node src/pan.mjs auth login（支持剪贴板自动捕获与企业应用扫码续期）。",
          ],
        };
      }
    }

    const authLink = await buildTrialAuthPayload({ offline: Boolean(args.offline) });
    return {
      authenticated: false,
      reason: "尚未登录百度网盘（未找到 BAIDU_PAN_TOKEN）",
      env_file: auth.envFile,
      ...authLink,
      next_steps: [
        "1. 点击上方授权链接完成百度账号授权；",
        "2. 复制跳转后的完整地址栏（或已有 access_token），发回对话由 auth_login 自动验真并热生效；",
        "3. 或在本机终端运行：node src/pan.mjs auth login（支持剪贴板自动捕获、本地回调与扫码自动续期）。",
      ],
    };
  }

  if (name === "auth_login") {
    const raw = args.token_or_url ? String(args.token_or_url).trim() : "";
    if (!raw) {
      const authLink = await buildTrialAuthPayload({
        clientId: args.client_id || null,
        offline: Boolean(args.offline),
      });
      return {
        status: "authorization_required",
        ...authLink,
        instructions:
          "请打开上方链接登录百度账号并点击「授权」。页面跳转后，复制浏览器完整地址栏（含 #access_token=...）发给我，我会调用 auth_login 自动验真、写入本地 0600 凭据并立即热激活全部 28 个网盘工具（也可在终端运行 node src/pan.mjs auth login 体验剪贴板自动捕获或企业应用扫码自动续期）。",
      };
    }

    const parsed = parseTokenFromInput(raw);
    if (!parsed) {
      throw new Error("无法从 token_or_url 中识别出有效的百度网盘 access_token，请粘贴完整跳转回调 URL 或纯 access_token");
    }

    const uinfo = await getUserInfo(parsed.accessToken);
    const expiresAt = parsed.expiresIn
      ? new Date(Date.now() + Number(parsed.expiresIn) * 1000).toISOString()
      : null;
    const envFile = findEnvFile(opts.tokenFile);
    const patch = { BAIDU_PAN_TOKEN: parsed.accessToken };
    if (expiresAt) patch.BAIDU_PAN_TOKEN_EXPIRES_AT = expiresAt;
    if (args.client_id) patch.BAIDU_PAN_CLIENT_ID = String(args.client_id).trim();
    if (args.client_secret) patch.BAIDU_PAN_CLIENT_SECRET = String(args.client_secret).trim();
    writeEnvFile(envFile, patch);

    let mcpHotConnected = false;
    if (opts.onAuthenticated) {
      mcpHotConnected = Boolean(await opts.onAuthenticated(parsed.accessToken));
    }

    return {
      status: "authenticated",
      baidu_name: uinfo.baidu_name || uinfo.netdisk_name || "(已登录)",
      vip_type: uinfo.vip_type ?? 0,
      vip_label: formatVipLabel(uinfo.vip_type ?? 0),
      token_masked: maskToken(parsed.accessToken),
      expires_at: expiresAt,
      env_file: envFile,
      mcp_hot_connected: mcpHotConnected,
      message: mcpHotConnected
        ? "授权成功！凭据已写入本地 .env（0600 权限），远程网盘网关已热连接生效，无需重启。"
        : "授权成功！凭据已写入本地 .env（0600 权限），现在可以直接使用全部网盘能力。",
    };
  }

  throw new Error(`未知本地授权工具：${name}`);
}

/** 执行本地增强文件工具调用 */
export async function executeLocalTool(name, args = {}, opts = {}) {
  if (LOCAL_AUTH_TOOL_MAP.has(name)) {
    return await executeAuthTool(name, args, opts);
  }

  const tok = await ensureValidToken({ token: opts.token, tokenFile: opts.tokenFile });

  if (name === "file_upload") {
    const remote = args.remote || args.remote_dir;
    if (!args.local || !remote) throw new Error("缺少必填参数 local 和 remote");
    return await uploadPath(tok, args.local, remote, {
      ondup: args.overwrite ? "overwrite" : "fail",
    });
  }

  if (name === "file_download") {
    if (!args.remote || !args.local) throw new Error("缺少必填参数 remote 和 local");
    return await downloadPath(tok, args.remote, args.local, {
      overwrite: Boolean(args.overwrite),
      resume: true,
    });
  }

  if (name === "file_sharelink_download") {
    if (!args.url || !args.local) throw new Error("缺少必填参数 url 和 local");
    return await sharelinkDownload(tok, args.url, args.local, {
      pwd: args.pwd || null,
      transferDir: args.transfer_dir || null,
      overwrite: Boolean(args.overwrite),
      sseUrl: opts.sseUrl,
    });
  }

  if (name === "file_move" || name === "file_copy") {
    if (!args.from || !args.dest) throw new Error("缺少必填参数 from 和 dest");
    const opera = name === "file_move" ? "move" : "copy";
    return await moveOrCopyPath(tok, opera, {
      from: args.from,
      dest: args.dest,
      newname: args.newname || null,
      ondup: args.ondup || "fail",
    });
  }

  if (name === "file_rename") {
    return await renamePath(tok, {
      path: args.path,
      newname: args.newname,
      ondup: args.ondup || "fail",
    });
  }

  if (name === "file_read_text") {
    if (!args.path) throw new Error("缺少必填参数 path");
    return await readTextFile(tok, args.path, {
      maxBytes: Number(args.max_bytes) || 2 * 1024 * 1024,
    });
  }

  throw new Error(`未知本地工具：${name}`);
}

/**
 * 与百度 SSE 端点的一个会话：GET /sse 拿到 endpoint 事件，之后 POST JSON-RPC，
 * 响应通过 SSE 的 message 事件回来。
 */
class BaiduSseSession {
  constructor({ sseUrl, token, onMessage, onNotification, onAuthFailure = null, retry = true }) {
    this.sseUrl = sseUrl;
    this.token = token;
    this.onMessage = onMessage;
    this.onNotification = onNotification;
    this.onAuthFailure = onAuthFailure;
    this.retry = retry;
    this.endpoint = null;
    this.pendingUntilEndpoint = [];
    this.stopped = false;
    this.abort = new AbortController();
  }

  get url() {
    const u = new URL(this.sseUrl);
    u.searchParams.set("access_token", this.token);
    return u.toString();
  }

  async run() {
    let attempt = 0;
    while (!this.stopped) {
      try {
        await this.connectOnce();
        attempt = 0;
      } catch (err) {
        if (this.stopped) return;
        if (isAuthError(err)) {
          log("认证失败，已停止自动重试并切回待授权模式（无需重启，重新授权即热恢复）：", err.message);
          this.stopped = true;
          try {
            this.abort.abort();
          } catch {}
          if (this.onAuthFailure) {
            this.onAuthFailure(err);
            return;
          }
          if (!this.retry) throw err;
          return;
        }
        attempt++;
        if (!this.retry) throw err;
        const wait = Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5));
        log(`连接失败（第 ${attempt} 次）：${err.message}；${Math.round(wait / 1000)}s 后重试`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  async connectOnce() {
    const res = await fetch(this.url, {
      headers: { Accept: "text/event-stream", "Cache-Control": "no-cache" },
      signal: this.abort.signal,
    });
    if (!res.ok) {
      let detail = "";
      try {
        detail = (await res.text()).slice(0, 300);
      } catch {}
      throw new Error(`HTTP ${res.status} ${res.statusText}${detail ? ` | ${detail}` : ""}`);
    }
    if (!res.body) throw new Error("响应没有可读流");

    log("已连接百度网盘官方 MCP（SSE）");
    const feed = createSseParser((event, data) => this.handleEvent(event, data));
    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
      feed(decoder.decode(chunk, { stream: true }));
    }
    this.endpoint = null;
    throw new Error("SSE 流已结束");
  }

  handleEvent(event, data) {
    if (event === "endpoint") {
      const abs = new URL(data, this.sseUrl).toString();
      this.endpoint = abs;
      log("已拿到会话端点");
      const queue = this.pendingUntilEndpoint.splice(0);
      for (const item of queue) {
        this.post(item.body, item.id).catch((e) => log("排队请求发送失败：", e.message));
      }
      return;
    }
    if (event === "ping" || !data) return;
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      log("忽略无法解析的事件：", data.slice(0, 120));
      return;
    }
    if (msg && msg.id !== undefined && msg.id !== null) this.onMessage(msg);
    else if (msg && msg.method) this.onNotification(msg);
  }

  cancelPending(reqId) {
    if (reqId === undefined || reqId === null) return;
    this.pendingUntilEndpoint = this.pendingUntilEndpoint.filter((item) => item.id !== reqId);
  }

  async post(body, reqId = null) {
    if (!this.endpoint) {
      this.pendingUntilEndpoint.push({ id: reqId, body });
      return;
    }
    const res = await fetch(this.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (!res.ok && res.status !== 202) {
      let detail = "";
      try {
        detail = (await res.text()).slice(0, 300);
      } catch {}
      log(`POST 失败 HTTP ${res.status}${detail ? ` | ${detail}` : ""}`);
    } else {
      try {
        await res.arrayBuffer();
      } catch {}
    }
  }

  stop() {
    this.stopped = true;
    try {
      this.abort.abort();
    } catch {}
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const auth = resolveAuth({ token: opts.token, tokenFile: opts.tokenFile });
  let activeToken = auth.token;
  if (activeToken) {
    try {
      activeToken = await ensureValidToken({ token: opts.token, tokenFile: opts.tokenFile });
    } catch {}
  }

  const pending = new Map();
  let nextId = 1;
  let session = null;
  let remoteInitialized = false;
  let clientInitParams = null;

  const write = (msg) => {
    process.stdout.write(JSON.stringify(msg) + "\n");
  };

  const rejectAllPending = (reason) => {
    for (const [id, p] of pending.entries()) {
      clearTimeout(p.timer);
      pending.delete(id);
      p.reject(new Error(reason));
    }
  };

  const callRemote = (method, params) => {
    const id = nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        session?.cancelPending(id);
        reject(new Error(`请求超时：${method}`));
      }, 60_000);
      pending.set(id, { resolve, reject, timer, method });
      if (!session || session.stopped) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error("尚未登录百度网盘或连接已断开；请先调用 auth_login 完成授权（或运行 node src/pan.mjs auth login）"));
        return;
      }
      session.post(body, id).catch((err) => {
        clearTimeout(timer);
        pending.delete(id);
        session?.cancelPending(id);
        reject(err);
      });
    });
  };

  const startSseSession = (tok) => {
    if (session) {
      session.stop();
      session = null;
    }
    remoteInitialized = false;
    activeToken = tok;
    const s = new BaiduSseSession({
      sseUrl: opts.sseUrl,
      token: tok,
      onMessage: (msg) => {
        const p = pending.get(msg.id);
        if (!p) {
          write(msg);
          return;
        }
        clearTimeout(p.timer);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      },
      onNotification: (msg) => write(msg),
      onAuthFailure: (err) => {
        if (session === s) {
          session = null;
          remoteInitialized = false;
          rejectAllPending(`百度网盘认证已失效（${err.message}），请调用 auth_login 重新授权`);
          write({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
        }
      },
    });
    session = s;
    void s.run();
    return s;
  };

  /** 等待 SSE 拿到端点并完成远端 initialize 握手（供热登录与按需热加载复用） */
  const ensureRemoteReady = async (tok, { notifyListChanged = false } = {}) => {
    if (!tok) return false;
    if (!session || session.stopped || activeToken !== tok) {
      startSseSession(tok);
    }
    const deadline = Date.now() + 15_000;
    while (session && !session.stopped && !session.endpoint && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!session || session.stopped || !session.endpoint) return false;
    if (!remoteInitialized) {
      const initParams = clientInitParams || {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "baidu-pan-toolkit-bridge", version: VERSION },
      };
      await callRemote("initialize", initParams);
      await session.post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      remoteInitialized = true;
    }
    if (notifyListChanged) {
      write({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    }
    return true;
  };

  /** 若当前在待授权模式，检查磁盘 .env 是否刚由 CLI 完成登录并尝试热恢复 */
  const tryReloadTokenFromDisk = async () => {
    if (session && !session.stopped && remoteInitialized) return true;
    const latest = resolveAuth({ token: opts.token, tokenFile: opts.tokenFile });
    if (!latest.token) return false;
    if (latest.token === activeToken && !session) {
      // 旧 token 刚认证失败过，避免重复撞同一个失效 token
      return false;
    }
    try {
      const validTok = await ensureValidToken({ token: opts.token, tokenFile: opts.tokenFile });
      return await ensureRemoteReady(validTok, { notifyListChanged: true });
    } catch {
      return false;
    }
  };

  // ── selftest 模式 ───────────────────────────────────────────────────────
  if (opts.selftest) {
    if (!activeToken) {
      log("没有找到 Access Token。请运行一键登录：node src/pan.mjs auth login（或在对话里调用 auth_login）。");
      process.exit(2);
    }
    try {
      const s = new BaiduSseSession({
        sseUrl: opts.sseUrl,
        token: activeToken,
        retry: false,
        onMessage: (msg) => {
          const p = pending.get(msg.id);
          if (!p) return;
          clearTimeout(p.timer);
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        },
        onNotification: () => {},
      });
      session = s;
      let runErr = null;
      s.run().catch((err) => {
        runErr = err;
        s.stop();
      });
      const deadline = Date.now() + 20_000;
      while (!s.endpoint && !runErr && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
      if (runErr) throw runErr;
      if (!s.endpoint) throw new Error("20 秒内没拿到会话端点（Token 可能无效）");
      const init = await callRemote("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "baidu-pan-toolkit-bridge-selftest", version: VERSION },
      });
      log("握手成功：", JSON.stringify(init.serverInfo ?? {}), "protocolVersion=", init.protocolVersion);
      await s.post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      const tools = patchToolsListResult(await callRemote("tools/list", {}));
      const remoteList = tools.tools || [];
      const finalList = opts.passthrough ? remoteList : mergeEnhancedTools(remoteList);
      const names = finalList.map((t) => (LOCAL_TOOL_MAP.has(t.name) && !opts.passthrough ? `${t.name} [local-native]` : t.name));
      log(
        opts.passthrough
          ? `纯净透传模式｜官方工具数：${remoteList.length}`
          : `增强网关模式｜官方远端 ${remoteList.length} 个 → 合并后 ${finalList.length} 个（其中本地原生工具 ${ALL_LOCAL_TOOLS.length} 个：含 2 个授权工具 + 7 个全盘文件工具）`
      );
      process.stdout.write(names.join("\n") + "\n");
      s.stop();
      process.exitCode = 0;
    } catch (err) {
      log("自检失败：", err.message);
      try {
        session?.stop();
      } catch {}
      process.exitCode = 3;
    }
    return;
  }

  // ── 正常 stdio MCP 服务模式 ─────────────────────────────────────────────
  const handleLine = async (line) => {
    const text = line.trim();
    if (!text) return;
    let req;
    try {
      req = JSON.parse(text);
    } catch {
      log("stdin 收到非 JSON 内容，已忽略");
      return;
    }

    if (req.id === undefined || req.id === null) {
      if (req.method && session && !session.stopped && remoteInitialized) {
        session.post(JSON.stringify(req)).catch((e) => log("转发通知失败：", e.message));
      }
      return;
    }

    try {
      // 1) initialize：在待授权模式下也能本地优雅完成握手，绝不报错崩溃
      if (req.method === "initialize") {
        clientInitParams = req.params || {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "baidu-pan-toolkit-client", version: VERSION },
        };
        if (activeToken && session && !session.stopped) {
          try {
            const remoteInit = await callRemote("initialize", clientInitParams);
            remoteInitialized = true;
            write({
              jsonrpc: "2.0",
              id: req.id,
              result: {
                ...remoteInit,
                capabilities: {
                  ...(remoteInit?.capabilities || {}),
                  tools: { ...(remoteInit?.capabilities?.tools || {}), listChanged: true },
                },
              },
            });
            return;
          } catch (err) {
            log(`远端 initialize 失败，回退至待授权模式：${err.message}`);
          }
        }
        write({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            protocolVersion: clientInitParams.protocolVersion || PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: "baidu-pan-toolkit-gateway", version: VERSION },
          },
        });
        return;
      }

      // 2) 安全红线：拦截删除类工具
      if (req.method === "tools/call" && isBlockedDeleteTool(req.params?.name)) {
        write({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  { error: `安全红线已拦截删除类工具调用（${req.params.name}）；如需移入可恢复回收站请人工执行独立脚本 src/trash.mjs` },
                  null,
                  2
                ),
              },
            ],
          },
        });
        return;
      }

      // 3) tools/list：若已连远端则合并返回全套工具；待授权模式下尝试热检测 .env，否则返回本地工具（含 auth_status / auth_login）
      if (req.method === "tools/list") {
        if (!session || session.stopped || !remoteInitialized) {
          await tryReloadTokenFromDisk();
        }
        if (session && !session.stopped && remoteInitialized) {
          const remoteRes = patchToolsListResult(await callRemote("tools/list", req.params || {}));
          const tools = opts.passthrough ? remoteRes?.tools || [] : mergeEnhancedTools(remoteRes?.tools || []);
          write({ jsonrpc: "2.0", id: req.id, result: { ...remoteRes, tools } });
          return;
        }
        // 待授权模式：暴露常驻授权工具 + 本地增强工具（提示用户先 auth_login，登录完即通过 list_changed 刷新全套云端工具）
        write({
          jsonrpc: "2.0",
          id: req.id,
          result: { tools: opts.passthrough ? LOCAL_AUTH_TOOLS : ALL_LOCAL_TOOLS },
        });
        return;
      }

      // 4) tools/call：本地授权工具（始终可用）+ 本地增强工具
      if (req.method === "tools/call" && (LOCAL_AUTH_TOOL_MAP.has(req.params?.name) || (!opts.passthrough && LOCAL_TOOL_MAP.has(req.params?.name)))) {
        try {
          const data = await executeLocalTool(req.params.name, req.params.arguments || {}, {
            token: opts.token || null,
            tokenFile: opts.tokenFile,
            sseUrl: opts.sseUrl,
            onAuthenticated: async (newTok) => {
              try {
                return await ensureRemoteReady(newTok, { notifyListChanged: true });
              } catch (e) {
                log(`热连接远程 SSE 失败（凭据已写入，下次调用将自动重试）：${e.message}`);
                return false;
              }
            },
          });
          write({
            jsonrpc: "2.0",
            id: req.id,
            result: {
              content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            },
          });
        } catch (toolErr) {
          write({
            jsonrpc: "2.0",
            id: req.id,
            result: {
              isError: true,
              content: [{ type: "text", text: JSON.stringify({ error: toolErr.message, errno: toolErr.errno ?? null }, null, 2) }],
            },
          });
        }
        return;
      }

      // 5) 其余远端云端工具：若尚未连接，先尝试从磁盘热加载新 token
      if (!session || session.stopped || !remoteInitialized) {
        const recovered = await tryReloadTokenFromDisk();
        if (!recovered) {
          write({
            jsonrpc: "2.0",
            id: req.id,
            result: {
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      error: "当前尚未登录百度网盘或 Token 已失效，请先调用 auth_login 工具获取 OAuth 授权链接并完成登录（或在终端执行 node src/pan.mjs auth login）。",
                    },
                    null,
                    2
                  ),
                },
              ],
            },
          });
          return;
        }
      }

      const forwardParams = req.method === "tools/call" ? normalizeMakeDirArgs(req.params) : req.params;
      const result = await callRemote(req.method, forwardParams);
      write({ jsonrpc: "2.0", id: req.id, result });
    } catch (err) {
      write({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32000, message: `百度网盘 MCP 转接失败：${err.message}` },
      });
    }
  };

  let inBuf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    inBuf += chunk;
    let idx;
    while ((idx = inBuf.indexOf("\n")) !== -1) {
      const line = inBuf.slice(0, idx);
      inBuf = inBuf.slice(idx + 1);
      void handleLine(line);
    }
  });
  process.stdin.on("end", () => process.exit(0));

  if (activeToken) {
    log(
      `启动（${opts.passthrough ? "纯净透传模式" : "增强全盘网关模式"}）：sseUrl=${opts.sseUrl} token=${maskToken(activeToken)}`
    );
    startSseSession(activeToken);
  } else {
    log(
      `启动（待授权模式，未检测到 BAIDU_PAN_TOKEN）：可通过 MCP 工具 auth_login 或运行 node src/pan.mjs auth login 一键完成授权，授权后自动热生效，无需重启。`
    );
  }
}

const isDirect = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirect) {
  main().catch((err) => {
    log("致命错误：", err.message);
    process.exit(1);
  });
}
