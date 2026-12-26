/**
 * 共享轻量远程 MCP(SSE) 客户端（零依赖，Node >= 18）
 *
 * 用于让 CLI（src/pan.mjs）和网关（src/bridge.mjs）按需调用官方云端独有 MCP 工具：
 *   - file_semantics_search（含文档正文关键词 sources=[11]、OCR [5]、音视频/文档向量 [7,8,9]）
 *   - file_content_create / file_content_get（PDF/Word/PPT/Excel 异步正文解析）
 *   - file_sharelink_set / verify / list / transfer / taskquery（分享与转存全家桶）
 */

import { VERSION } from "./format.mjs";

export const DEFAULT_MCP_SSE_URL = "https://mcp-pan.baidu.com/sse";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 共享 SSE 事件流解析器（按空行分帧，支持多行 data，供 mcp-client 与 bridge 共用） */
export function createSseParser(onEvent) {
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
        const idx = line.indexOf(":");
        const field = idx === -1 ? line : line.slice(0, idx);
        let val = idx === -1 ? "" : line.slice(idx + 1);
        if (val.startsWith(" ")) val = val.slice(1);
        if (field === "event") event = val;
        else if (field === "data") dataLines.push(val);
      }
      onEvent(event, dataLines.join("\n"));
    }
  };
}

export function parseMcpToolResult(res) {
  const t = res?.content?.[0]?.text;
  if (typeof t !== "string") return res;
  try {
    return JSON.parse(t);
  } catch {
    return { raw: t };
  }
}

/** 统一校验 MCP 工具返回是否出错（isError / 非零 errno / error_no / error_code / error） */
export function assertMcpToolOk(callRes, label = "MCP 工具") {
  const raw = callRes?.raw;
  const parsed = callRes?.parsed;
  if (raw?.isError) {
    const detail = parsed?.error_msg || parsed?.errmsg || parsed?.error || parsed?.raw || JSON.stringify(parsed ?? raw);
    throw new Error(`${label} 调用失败：${detail}`);
  }
  if (parsed && typeof parsed === "object") {
    for (const k of ["errno", "error_no", "error_code"]) {
      if (parsed[k] !== undefined && parsed[k] !== null && Number(parsed[k]) !== 0) {
        const msg = parsed.errmsg || parsed.error_msg || parsed.show_msg || parsed.message || "";
        throw new Error(`${label} 失败（${k}=${parsed[k]}）${msg ? `：${msg}` : ""}`);
      }
    }
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      throw new Error(`${label} 失败：${parsed.error}`);
    }
  }
  return parsed;
}

export class McpSseClient {
  constructor(token, { sseUrl = DEFAULT_MCP_SSE_URL, clientName = "baidu-pan-toolkit", clientVersion = VERSION } = {}) {
    this.token = token;
    this.sseUrl = sseUrl;
    this.clientName = clientName;
    this.clientVersion = clientVersion;
    this.endpoint = null;
    this.pending = new Map();
    this.nextId = 1;
    this.abort = new AbortController();
    this.streamError = null;
  }

  async connect({ connectTimeoutMs = 20_000 } = {}) {
    const u = new URL(this.sseUrl);
    u.searchParams.set("access_token", this.token);
    const res = await fetch(u.toString(), {
      headers: { Accept: "text/event-stream", "Cache-Control": "no-cache" },
      signal: this.abort.signal,
    });
    if (!res.ok) {
      let detail = "";
      try {
        detail = (await res.text()).slice(0, 300);
      } catch {}
      throw new Error(`MCP SSE 连接失败 HTTP ${res.status} ${detail}`);
    }
    if (!res.body) throw new Error("MCP SSE 响应无可读流");

    const feed = createSseParser((event, payload) => {
      if (event === "endpoint") {
        this.endpoint = new URL(payload, this.sseUrl).toString();
      } else if (payload && event !== "ping") {
        let msg;
        try {
          msg = JSON.parse(payload);
        } catch {
          return;
        }
        if (msg && msg.id !== undefined && msg.id !== null) {
          const p = this.pending.get(msg.id);
          if (p) {
            this.pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else p.resolve(msg.result);
          }
        }
      }
    });

    const dec = new TextDecoder();
    (async () => {
      try {
        for await (const c of res.body) feed(dec.decode(c, { stream: true }));
      } catch (err) {
        if (!this.abort.signal.aborted) this.streamError = err;
      }
    })();

    const deadline = Date.now() + connectTimeoutMs;
    while (!this.endpoint && !this.streamError && Date.now() < deadline) {
      await sleep(100);
    }
    if (this.streamError) throw this.streamError;
    if (!this.endpoint) throw new Error("20 秒内未拿到 MCP 会话端点（Token 可能已失效）");

    await this.rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: this.clientName, version: this.clientVersion },
    });
    await fetch(this.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    })
      .then((r) => r.arrayBuffer())
      .catch(() => {});
  }

  async rpc(method, params, { timeoutMs = 120_000 } = {}) {
    if (!this.endpoint) throw new Error("MCP 会话尚未就绪");
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });

    const r = await fetch(this.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (!r.ok && r.status !== 202) {
      let detail = "";
      try {
        detail = (await r.text()).slice(0, 200);
      } catch {}
      const p = this.pending.get(id);
      if (p) {
        this.pending.delete(id);
        p.reject(new Error(`MCP POST 失败 HTTP ${r.status} ${detail}`));
      }
    } else {
      try {
        await r.arrayBuffer();
      } catch {}
    }
    return promise;
  }

  async listTools() {
    const res = await this.rpc("tools/list", {});
    return res?.tools || [];
  }

  async callTool(name, args = {}, opts = {}) {
    const raw = await this.rpc("tools/call", { name, arguments: args }, opts);
    return { raw, parsed: parseMcpToolResult(raw) };
  }

  close() {
    try {
      this.abort.abort();
    } catch {}
    for (const [, p] of this.pending) {
      p.reject(new Error("MCP 客户端已关闭"));
    }
    this.pending.clear();
  }
}

/** 一次性调用一个或多个远程 MCP 工具并自动关闭连接 */
export async function withMcpClient(token, fn, opts = {}) {
  const cli = new McpSseClient(token, opts);
  try {
    await cli.connect();
    return await fn(cli);
  } finally {
    cli.close();
  }
}
