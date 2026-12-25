#!/usr/bin/env node
/**
 * 回收站执行器 —— 将指定网盘文件/目录移入百度网盘回收站（可在网盘回收站恢复，非永久清空）。
 *
 * 设计（安全第一）：
 *   - 独立脚本，与 apply.mjs 完全隔离，日常整理绝不会误触发删除
 *   - 默认干跑：不加 --go 只打印待移入回收站清单，绝不动网盘
 *   - 硬保护：永远拒绝操作根目录 "/" 以及系统目录 "/apps"（含其子路径）
 *   - 同步执行（async=0）+ 逐条留痕（trash-log.jsonl），重跑自动跳过已完成项
 *   - 认证失败立即停止，限流自动退避
 *
 * 用法：
 *   node src/trash.mjs --path "/待删目录/foo"                  # 干跑单条
 *   node src/trash.mjs --path "/a" --path "/b" --go            # 真执行（移入回收站）
 *   node src/trash.mjs --list scan-out/待删清单.txt             # 从清单干跑
 *   node src/trash.mjs --list scan-out/待删清单.json --go       # 从 JSON 清单真执行
 *   node src/trash.mjs --list ... --go --batch 5 --gap 2000    # 批量与间隔控制
 *
 * 清单文件支持格式：
 *   - JSON：["/路径1", "/路径2"] 或 { "paths": [...] } 或 { "trash": [...] }
 *   - 文本：每行一个以 "/" 开头的绝对路径，空行与 "#" 开头行自动忽略
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = process.cwd();
const LOG = path.join(CWD, "trash-log.jsonl");
const AUTH_ERRNOS = new Set([-6, 110, 111, 2003]);

function log(...a) {
  process.stderr.write(`[trash] ${a.join(" ")}\n`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 找 token 文件：显式参数 → 环境变量 → 当前目录 → 脚本上一级目录 → 脚本同目录 */
function findEnvFile(explicit) {
  if (explicit) return explicit;
  if (process.env.BAIDU_PAN_ENV_FILE) return process.env.BAIDU_PAN_ENV_FILE;
  const candidates = [
    path.join(CWD, "baidu-pan-mcp.env"),
    path.join(HERE, "..", "baidu-pan-mcp.env"),
    path.join(HERE, "baidu-pan-mcp.env"),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return candidates[0];
}

function token(tokenFile) {
  if (process.env.BAIDU_PAN_TOKEN) return process.env.BAIDU_PAN_TOKEN.trim();
  const f = findEnvFile(tokenFile);
  const txt = fs.readFileSync(f, "utf8");
  const m = /BAIDU_PAN_TOKEN\s*=\s*(.+)/.exec(txt);
  if (!m) throw new Error(`在 ${f} 里找不到 BAIDU_PAN_TOKEN`);
  return m[1].trim();
}

function parseArgs(argv) {
  const o = {
    go: false,
    sync: true,
    batch: 5,
    gapMs: 1500,
    listFile: null,
    tokenFile: null,
    logFile: LOG,
    paths: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--go") o.go = true;
    else if (a === "--async") o.sync = false;
    else if (a === "--sync") o.sync = true;
    else if (a === "--batch") o.batch = Math.max(1, Number(argv[++i]) || 5);
    else if (a === "--gap") o.gapMs = Math.max(0, Number(argv[++i]) || 1500);
    else if (a === "--list") o.listFile = argv[++i];
    else if (a === "--token-file") o.tokenFile = argv[++i];
    else if (a === "--log") o.logFile = argv[++i];
    else if (a === "--path") o.paths.push(argv[++i]);
    else if (a === "-h" || a === "--help") {
      console.log(
        [
          "用法：node src/trash.mjs [--path <网盘绝对路径>]... [--list <清单文件>] [--go] [--batch 5] [--gap 1500]",
          "  不加 --go 默认干跑；加 --go 会调用百度网盘 filemanager opera=delete 移入回收站。",
        ].join("\n")
      );
      process.exit(0);
    }
  }
  return o;
}

function loadListFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  if (filePath.endsWith(".json") || raw.startsWith("[") || raw.startsWith("{")) {
    const data = JSON.parse(raw);
    if (Array.isArray(data)) return data.map((x) => (typeof x === "string" ? x : x?.path)).filter(Boolean);
    const arr = data.paths || data.trash || data.items || [];
    if (!Array.isArray(arr)) throw new Error(`无法解析 JSON 清单：${filePath}`);
    return arr.map((x) => (typeof x === "string" ? x : x?.path)).filter(Boolean);
  }
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

function normalizeAndValidate(rawPaths) {
  const seen = new Set();
  const valid = [];
  const blocked = [];
  for (const raw of rawPaths) {
    let p = String(raw || "").trim();
    if (!p) continue;
    // 去掉末尾多余斜杠（保留根目录 "/"）
    if (p.length > 1) p = p.replace(/\/+$/, "");
    if (!p.startsWith("/")) {
      blocked.push({ path: raw, reason: "必须是网盘绝对路径（以 / 开头）" });
      continue;
    }
    if (p === "/" || p === "/apps" || p.startsWith("/apps/")) {
      blocked.push({ path: p, reason: "受保护路径（根目录或 /apps 系统目录），禁止移入回收站" });
      continue;
    }
    if (seen.has(p)) continue;
    seen.add(p);
    valid.push(p);
  }
  return { valid, blocked };
}

function readDone(logFile) {
  const done = new Set();
  if (!fs.existsSync(logFile)) return done;
  for (const line of fs.readFileSync(logFile, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r.ok && r.path) done.add(r.path);
    } catch {}
  }
  return done;
}

/** 批量移入回收站：POST xpan/file?method=filemanager&opera=delete */
async function trashFiles(tok, paths, { sync = true } = {}) {
  const u = `https://pan.baidu.com/rest/2.0/xpan/file?method=filemanager&access_token=${encodeURIComponent(tok)}&opera=delete`;
  const body = new URLSearchParams({
    async: sync ? "0" : "1",
    filelist: JSON.stringify(paths),
  });
  const r = await fetch(u, {
    method: "POST",
    headers: { "User-Agent": "pan.baidu.com", Accept: "application/json" },
    body,
    signal: AbortSignal.timeout(120_000),
  });
  const text = await r.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${r.status} 非 JSON 返回：${text.slice(0, 200)}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rawPaths = [...opts.paths];
  if (opts.listFile) rawPaths.push(...loadListFile(opts.listFile));

  if (rawPaths.length === 0) {
    log("未指定任何路径。请传入 --path <绝对路径> 或 --list <清单文件>（加 --help 查看用法）。");
    process.exit(1);
  }

  const { valid, blocked } = normalizeAndValidate(rawPaths);
  if (blocked.length > 0) {
    log(`拦截 ${blocked.length} 条非法/受保护路径：`);
    for (const b of blocked) log(`   [拦截] ${b.path}（${b.reason}）`);
    if (valid.length === 0) process.exit(2);
  }

  const done = readDone(opts.logFile);
  const todo = valid.filter((p) => !done.has(p));

  log(`待移入回收站 ${todo.length} 条（已成功记录 ${done.size}；拦截 ${blocked.length}）${opts.sync ? "；同步模式" : "；异步模式"}`);

  if (!opts.go) {
    log("（干跑）以下路径将被移入百度网盘回收站（可在网盘回收站恢复）：");
    for (const p of todo.slice(0, 30)) log(`   trash ${p}`);
    if (todo.length > 30) log(`   ... 其余 ${todo.length - 30} 条已省略`);
    log(`共 ${todo.length} 条。确认无误后加 --go 执行。`);
    return;
  }

  if (todo.length === 0) {
    log("没有待处理的路径，结束。");
    return;
  }

  const tok = token(opts.tokenFile);
  const ws = fs.createWriteStream(opts.logFile, { flags: "a", encoding: "utf8" });
  let okCount = 0;
  let failCount = 0;

  for (let i = 0; i < todo.length; i += opts.batch) {
    const batch = todo.slice(i, i + opts.batch);
    let res;
    try {
      res = await trashFiles(tok, batch, { sync: opts.sync });
    } catch (err) {
      log(`批次 ${i / opts.batch + 1} 调用失败：${err.message}；等 60s 重试一次`);
      await sleep(60_000);
      try {
        res = await trashFiles(tok, batch, { sync: opts.sync });
      } catch (err2) {
        log(`批次仍失败：${err2.message}；记录后继续下一批`);
        for (const p of batch) ws.write(JSON.stringify({ at: new Date().toISOString(), path: p, ok: false, err: err2.message }) + "\n");
        failCount += batch.length;
        continue;
      }
    }

    if (AUTH_ERRNOS.has(res?.errno)) {
      log(`认证失败（errno=${res.errno} ${res.errmsg || res.show_msg || ""}），请重新授权更新 BAIDU_PAN_TOKEN，立即停止。`);
      await new Promise((r) => ws.end(r));
      process.exit(2);
    }

    const infos = Array.isArray(res?.info) ? res.info : [];
    const infoByPath = new Map();
    for (const item of infos) {
      if (item?.path) infoByPath.set(item.path, item);
    }

    let batchOk = 0;
    for (let k = 0; k < batch.length; k++) {
      const p = batch[k];
      const info = infoByPath.get(p) ?? (infos.length === batch.length ? infos[k] : null);
      const ok = info ? info.errno === 0 : res?.errno === 0;
      const itemErrno = info ? info.errno : res?.errno;
      ws.write(JSON.stringify({ at: new Date().toISOString(), path: p, ok, errno: itemErrno }) + "\n");
      if (ok) {
        okCount++;
        batchOk++;
      } else {
        failCount++;
      }
    }

    log(`批次 ${Math.floor(i / opts.batch) + 1}/${Math.ceil(todo.length / opts.batch)} 完成：本批成功 ${batchOk}/${batch.length}（累计 成功 ${okCount} / 失败 ${failCount}）`);
    if (res?.errno === 31034) {
      log("触发限流，等 90s");
      await sleep(90_000);
    } else if (i + opts.batch < todo.length) {
      await sleep(opts.gapMs);
    }
  }

  await new Promise((r) => ws.end(r));
  log(`执行结束：已移入回收站 ${okCount} 条，失败 ${failCount} 条。日志：${opts.logFile}`);
  if (failCount) log("失败项已记录在日志里，重跑本脚本会自动跳过已成功项并重试失败项。");
}

main().catch((e) => {
  log("失败：", e.stack || e.message);
  process.exit(1);
});
