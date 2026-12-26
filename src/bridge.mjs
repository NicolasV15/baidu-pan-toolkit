#!/usr/bin/env node
/**
 * 百度网盘增强型 MCP 网关（stdio <-> 官方远程 SSE + 本地原生全盘工具增强）
 *
 * v3.0.0 升级亮点：
 *   - 透明保留官方远程 SSE 19 个真实可用的云端工具（列目录、分类列表、关键词/语义/正文/OCR搜索、
 *     PDF/Office 正文解析、分享与浏览转存、URL/文本上传、建目录、配额与用户信息）
 *   - 本地原生接管官方 3 个「仅返回提示词要求装 bdpan」的壳子工具：
 *     file_upload / file_download / file_sharelink_download → 突破 /apps/bdpan/ 沙箱，支持全盘 /
 *   - 本地原生补齐官方下线的 4 个高频工具：
 *     file_move / file_copy / file_rename / file_read_text（同步 async=0、ondup=fail、硬保护 / 与 /apps）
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

import { ensureValidToken, isAuthError, makeReturnLinks, maskToken, resolveAuth } from "./lib/auth-store.mjs";
import { fileManager, joinRemotePath, mkdirp, normalizeRemotePath } from "./lib/openapi.mjs";
import { downloadPath, readTextFile, sharelinkDownload, uploadPath } from "./lib/transfer.mjs";

const DEFAULT_SSE = "https://mcp-pan.baidu.com/sse";
const PROTOCOL_VERSION = "2025-06-18";

function log(...a) {
  process.stderr.write(`[baidu-pan-bridge] ${a.join(" ")}\n`);
}

function parseArgs(argv) {
  const o = { sseUrl: DEFAULT_SSE, token: null, tokenFile: null, selftest: false, passthrough: false };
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

/** 极简 SSE 事件解析：按空行分帧，取 event/data 字段（data 可多行）。 */
function makeSseParser(onEvent) {
  let buf = "";
  const sep = /\r?\n\r?\n/;
  return (chunk) => {
    buf += chunk;
    let m;
    while ((m = sep.exec(buf)) !== null) {
      const frame = buf.slice(0, m.index);
      buf = buf.slice(m.index + m[0].length);
      let event = "message";
      const dataLines = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "event") event = value;
        else if (field === "data") dataLines.push(value);
      }
      onEvent(event, dataLines.join("\n"));
    }
  };
}

/**
 * 本地原生增强工具定义（零 bdpan 依赖，支持全盘 /，绝不包含删除工具）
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

export const LOCAL_TOOL_MAP = new Map(LOCAL_ENHANCED_TOOLS.map((t) => [t.name, t]));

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
  for (const tool of result.tools) {
    if (tool?.name === "make_dir" && tool?.inputSchema?.properties?.path) {
      tool.inputSchema.properties.path.description =
        "创建文件夹的绝对路径，直接传原始 UTF-8 路径（以 / 开头），不要手动 urlencode（百度服务端不会解码，传 %2F 会在根目录误建字面量文件夹；桥接层已内置自动解码兜底）。";
    }
  }
  return result;
}

/** 合并官方远端工具清单与本地原生增强工具（替换壳子 + 补齐缺失） */
export function mergeEnhancedTools(remoteTools) {
  const out = [];
  const seen = new Set();
  for (const t of remoteTools || []) {
    if (LOCAL_TOOL_MAP.has(t.name)) {
      out.push(LOCAL_TOOL_MAP.get(t.name));
      seen.add(t.name);
    } else {
      out.push(t);
      seen.add(t.name);
    }
  }
  for (const lt of LOCAL_ENHANCED_TOOLS) {
    if (!seen.has(lt.name)) out.push(lt);
  }
  return out;
}

/** 执行本地增强工具调用 */
export async function executeLocalTool(name, args = {}, opts = {}) {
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
    const normFrom = normalizeRemotePath(args.from);
    const normDest = normalizeRemotePath(args.dest);
    const newname = args.newname || path.posix.basename(normFrom);
    await mkdirp(tok, normDest);
    const opera = name === "file_move" ? "move" : "copy";
    await fileManager(tok, opera, [{ path: normFrom, dest: normDest, newname }], {
      sync: true,
      ondup: args.ondup || "fail",
    });
    const to = joinRemotePath(normDest, newname);
    return { ok: true, opera, from: normFrom, to, ...makeReturnLinks(to, { isdir: false }) };
  }

  if (name === "file_rename") {
    if (!args.path || !args.newname) throw new Error("缺少必填参数 path 和 newname");
    if (String(args.newname).includes("/")) throw new Error("newname 不能包含斜杠 /（移动请用 file_move）");
    const norm = normalizeRemotePath(args.path);
    await fileManager(tok, "rename", [{ path: norm, newname: String(args.newname) }], {
      sync: true,
      ondup: args.ondup || "fail",
    });
    const parent = norm.replace(/\/[^/]+$/, "") || "/";
    const to = joinRemotePath(parent, String(args.newname));
    return { ok: true, opera: "rename", from: norm, to, ...makeReturnLinks(to, { isdir: false }) };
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
  constructor({ sseUrl, token, onMessage, onNotification, retry = true }) {
    this.sseUrl = sseUrl;
    this.token = token;
    this.onMessage = onMessage;
    this.onNotification = onNotification;
    this.retry = retry;
    this.endpoint = null;
    this.pendingUntilEndpoint = [];
    this.stopped = false;
    this.connectedOnce = false;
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
          log("认证失败，已停止自动重试（需要重新授权）：", err.message);
          log("→ 请运行一键登录：node src/pan.mjs auth login（更新后重启 AI 客户端里的百度网盘连接）。");
          this.stopped = true;
          try {
            this.abort.abort();
          } catch {}
          setTimeout(() => process.exit(5), 200);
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

    this.connectedOnce = true;
    log("已连接百度网盘官方 MCP（SSE）");
    const feed = makeSseParser((event, data) => this.handleEvent(event, data));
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
      for (const body of queue) this.post(body).catch((e) => log("排队请求发送失败：", e.message));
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

  async post(body) {
    if (!this.endpoint) {
      this.pendingUntilEndpoint.push(body);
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
  let token = auth.token;
  if (token) {
    try {
      token = await ensureValidToken({ token: opts.token, tokenFile: opts.tokenFile });
    } catch {}
  }

  if (!token) {
    log("没有找到 Access Token。请运行一键登录：node src/pan.mjs auth login（或通过 --token / BAIDU_PAN_TOKEN 传入）。进程退出。");
    process.exit(2);
  }

  const pending = new Map();
  let nextId = 1;
  let session = null;

  const write = (msg) => {
    process.stdout.write(JSON.stringify(msg) + "\n");
  };

  const callRemote = (method, params) => {
    const id = nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`请求超时：${method}`));
      }, 60_000);
      pending.set(id, { resolve, reject, timer, method });
      if (!session) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error("尚未连接到百度网盘 MCP"));
        return;
      }
      session.post(body).catch((err) => {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      });
    });
  };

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
      if (req.method && session) session.post(JSON.stringify(req)).catch((e) => log("转发通知失败：", e.message));
      return;
    }

    try {
      // 增强模式：本地接管/注入 7 个原生全盘工具（同时保留 make_dir 描述修正）
      if (!opts.passthrough && req.method === "tools/list") {
        const remoteRes = patchToolsListResult(await callRemote("tools/list", req.params || {}));
        const merged = mergeEnhancedTools(remoteRes?.tools || []);
        write({ jsonrpc: "2.0", id: req.id, result: { ...remoteRes, tools: merged } });
        return;
      }

      if (!opts.passthrough && req.method === "tools/call" && LOCAL_TOOL_MAP.has(req.params?.name)) {
        try {
          const data = await executeLocalTool(req.params.name, req.params.arguments || {}, {
            token: opts.token || token,
            tokenFile: opts.tokenFile,
            sseUrl: opts.sseUrl,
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

      const forwardParams = req.method === "tools/call" ? normalizeMakeDirArgs(req.params) : req.params;
      let result = await callRemote(req.method, forwardParams);
      if (req.method === "tools/list") result = patchToolsListResult(result);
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
  if (!opts.selftest) {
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
  }

  if (opts.selftest) {
    try {
      const s = new BaiduSseSession({
        sseUrl: opts.sseUrl,
        token,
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
        clientInfo: { name: "baidu-pan-toolkit-bridge-selftest", version: "3.0.0" },
      });
      log("握手成功：", JSON.stringify(init.serverInfo ?? {}), "protocolVersion=", init.protocolVersion);
      await s.post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      const tools = await callRemote("tools/list", {});
      const remoteList = tools.tools || [];
      const finalList = opts.passthrough ? remoteList : mergeEnhancedTools(remoteList);
      const names = finalList.map((t) => (LOCAL_TOOL_MAP.has(t.name) && !opts.passthrough ? `${t.name} [local-native]` : t.name));
      log(
        opts.passthrough
          ? `纯净透传模式｜官方工具数：${remoteList.length}`
          : `增强网关模式｜官方远端 ${remoteList.length} 个 → 合并后 ${finalList.length} 个（其中本地原生接管/补齐 ${LOCAL_ENHANCED_TOOLS.length} 个）`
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

  session = new BaiduSseSession({
    sseUrl: opts.sseUrl,
    token,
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
  });
  log(
    `启动（${opts.passthrough ? "纯净透传模式" : "增强全盘网关模式"}）：sseUrl=${opts.sseUrl} token=${maskToken(token)}`
  );
  void session.run();
}

const isDirect = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirect) {
  main().catch((err) => {
    log("致命错误：", err.message);
    process.exit(1);
  });
}
