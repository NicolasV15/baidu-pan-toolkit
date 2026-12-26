#!/usr/bin/env node
/**
 * 百度网盘目录树扫描器 —— 把整个网盘的文件清单落到本地文件，供后续分析。
 *
 * 用法：
 *   node scan.mjs --probe                 # 只探一次接口，看返回结构（不写文件）
 *   node scan.mjs                         # 全量扫描，写 ./out/文件清单.jsonl
 *   node scan.mjs --max-pages 5           # 限制页数（试跑用）
 * 依赖：只用 Node 内置 fetch。Token 从同目录 baidu-pan-mcp.env 读。
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { ensureValidToken } from "./lib/auth-store.mjs";

function log(...a) {
  process.stderr.write(`[scan] ${a.join(" ")}\n`);
}

function parseArgs(argv) {
  const o = {
    probe: false,
    fresh: false,
    maxPages: Number.POSITIVE_INFINITY,
    limit: 1000,
    outDir: path.join(process.cwd(), "scan-out"),
    delayMs: 1500,
    start: 0,
    startExplicit: false,
    limitWaitMs: 30_000,
    limitRetries: 6,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--probe") o.probe = true;
    else if (a === "--fresh") o.fresh = true;
    else if (a === "--max-pages") o.maxPages = Number(argv[++i]);
    else if (a === "--limit") o.limit = Number(argv[++i]);
    else if (a === "--out-dir") o.outDir = argv[++i];
    else if (a === "--delay") o.delayMs = Number(argv[++i]);
    else if (a === "--start") {
      o.start = Number(argv[++i]);
      o.startExplicit = true;
    } else if (a === "--limit-wait") o.limitWaitMs = Number(argv[++i]);
  }
  return o;
}

function getApiErrCode(json) {
  if (!json || typeof json !== "object") return 0;
  if (json.errno !== undefined && json.errno !== null && Number(json.errno) !== 0) return Number(json.errno);
  if (json.error_code !== undefined && json.error_code !== null && Number(json.error_code) !== 0) return Number(json.error_code);
  return 0;
}

const API = "https://pan.baidu.com/rest/2.0/xpan/file";
const API_MULTIMEDIA = "https://pan.baidu.com/rest/2.0/xpan/multimedia";

async function listAllPage({ token, start, limit, dir = "/", recursion = 1, retries = 3, api = API, pathParam = false }) {
  const url = new URL(api);
  url.searchParams.set("method", "listall");
  url.searchParams.set("access_token", token);
  url.searchParams.set(pathParam ? "path" : "dir", dir);
  url.searchParams.set("recursion", String(recursion));
  url.searchParams.set("start", String(start));
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("web", "1");

  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url.toString(), {
        headers: { Accept: "application/json", "User-Agent": "pan.baidu.com" },
      });
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`HTTP ${res.status} 非 JSON 返回：${text.slice(0, 200)}`);
      }
      const errCode = getApiErrCode(json);
      if (errCode !== 0) {
        const fatal = [-6, 110, 111, 2003, 42211, 42212, 31064].includes(errCode);
        if (!fatal && attempt <= retries) {
          log(`接口错误 code=${errCode}（${json.error_msg || json.errmsg || json.show_msg || ""}），第 ${attempt} 次重试`);
          await new Promise((r) => setTimeout(r, 800 * attempt));
          continue;
        }
      }
      return json;
    } catch (err) {
      if (attempt > retries) throw err;
      log(`请求失败（第 ${attempt} 次）：${err.message}`);
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
}

/** 遇到限流（31034）时长退避；返回 null 表示放弃。 */
async function listAllWithRateLimit(opts, { token, start }) {
  for (let round = 1; round <= opts.limitRetries; round++) {
    const json = await listAllPage({ token, start, limit: opts.limit, api: API_MULTIMEDIA, pathParam: true });
    if (json.errno === 31034 || json.errno === 31062) {
      log(`触发限流 errno=${json.errno}（${json.errmsg || ""}），等 ${Math.round(opts.limitWaitMs / 1000)}s 后重试（第 ${round}/${opts.limitRetries} 轮）`);
      await new Promise((r) => setTimeout(r, opts.limitWaitMs));
      continue;
    }
    return json;
  }
  return null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let token;
  try {
    token = await ensureValidToken();
  } catch (err) {
    log(err.message);
    process.exit(2);
  }

  if (opts.probe) {
    const variants = [
      { label: "xpan/file + dir", api: API, pathParam: false },
      { label: "xpan/multimedia + path", api: API_MULTIMEDIA, pathParam: true },
      { label: "xpan/file + path", api: API, pathParam: true },
    ];
    for (const v of variants) {
      log(`--- ${v.label} ---`);
      const json = await listAllPage({ token, start: 0, limit: 5, api: v.api, pathParam: v.pathParam });
      const list = json.list || [];
      log("errno =", json.errno, "| error_code =", json.error_code, "| error_msg =", json.error_msg ?? json.errmsg ?? json.show_msg ?? "");
      log("顶层字段：", Object.keys(json).join(", "));
      log("本页条数：", list.length, "| has_more =", json.has_more, "| cursor =", json.cursor);
      if (list[0]) log("条目字段：", Object.keys(list[0]).join(", "));
      if (list[0]) log("示例条目：", JSON.stringify(list[0]).slice(0, 400));
    }
    process.exit(0);
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  const jsonlPath = path.join(opts.outDir, "文件清单.jsonl");
  const progressPath = path.join(opts.outDir, "进度.json");

  let start = opts.start;
  let resuming = false;
  if (!opts.fresh) {
    if (opts.startExplicit) {
      resuming = start > 0;
    } else if (fs.existsSync(progressPath)) {
      try {
        const prev = JSON.parse(fs.readFileSync(progressPath, "utf8"));
        if (!prev.completed && Number.isFinite(Number(prev.nextStart)) && Number(prev.nextStart) > 0) {
          start = Number(prev.nextStart);
          resuming = true;
          log(`检测到未完成进度，自动从 start=${start} 断点续扫（如需从头重扫请加 --fresh）`);
        }
      } catch {}
    }
  }
  if (!resuming && fs.existsSync(jsonlPath)) fs.rmSync(jsonlPath); // 全新一轮：清掉旧清单
  const stream = fs.createWriteStream(jsonlPath, { flags: resuming ? "a" : "w", encoding: "utf8" });

  let page = 0;
  let total = 0;
  let dirs = 0;
  let bytes = 0;
  const t0 = Date.now();

  const saveProgress = (note, { completed = false } = {}) => {
    fs.writeFileSync(
      progressPath,
      JSON.stringify({ nextStart: start, sessionEntries: total, completed, note, updatedAt: new Date().toISOString() }, null, 2),
      "utf8"
    );
  };

  while (page < opts.maxPages) {
    const json = await listAllWithRateLimit(opts, { token, start });
    if (!json) {
      saveProgress("限流放弃，等会儿重跑自动续扫或用 --start 续扫", { completed: false });
      await new Promise((r) => stream.end(r));
      log(`限流多次仍未通过，已保存进度（下次从 start=${start} 续）。`);
      process.exit(4);
    }
    const errCode = getApiErrCode(json);
    if (errCode !== 0) {
      const errMsg = json.error_msg ?? json.errmsg ?? json.show_msg ?? "";
      log(`接口返回错误 code=${errCode} ${errMsg}，中止扫描。`);
      saveProgress(`error=${errCode}`, { completed: false });
      await new Promise((r) => stream.end(r));
      process.exit(3);
    }
    const list = json.list || [];
    if (list.length === 0) {
      saveProgress("已到末尾", { completed: true });
      break;
    }
    for (const it of list) {
      const rec = {
        path: it.path,
        name: it.server_filename,
        isdir: it.isdir === 1,
        size: it.size ?? 0,
        md5: it.md5 || "",
        category: it.category ?? null,
        mtime: it.server_mtime ?? null,
        fsid: it.fs_id ?? null,
      };
      stream.write(JSON.stringify(rec) + "\n");
      total++;
      if (rec.isdir) dirs++;
      else bytes += rec.size;
    }
    page++;
    if (typeof json.cursor === "number" && json.cursor >= 0) start = json.cursor;
    else start += list.length;
    saveProgress(`第 ${page} 页完成`, { completed: false });
    log(`第 ${page} 页：+${list.length} 条（本次累计 ${total}，续扫位置 start=${start}）`);
    if (!json.has_more) {
      saveProgress("has_more=0，已到末尾", { completed: true });
      break;
    }
    await new Promise((r) => setTimeout(r, opts.delayMs));
  }

  await new Promise((r) => stream.end(r));
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  log(`本轮完成：${total} 条（目录 ${dirs}，文件 ${total - dirs}），文件合计 ${(bytes / 1024 ** 4).toFixed(2)} TB，用时 ${secs}s`);
  log(`清单：${jsonlPath}｜下一轮续扫：--start ${start}`);
}

main().catch((err) => {
  log("失败：", err.stack || err.message);
  process.exit(1);
});