#!/usr/bin/env node
/**
 * 迁移执行器 —— 按 scan-out/迁移清单.json 真实移动网盘目录。
 *
 * 设计（安全第一）：
 *   - 只改路径（元数据移动），不下载/上传，不删除任何文件
 *   - ondup=fail：遇到重名宁可报错，绝不静默改名
 *   - 每步写 apply-log.jsonl；重跑时自动跳过已成功的 → 可断点续做
 *   - 被限流就停下等，不硬刷
 *   - 干跑：默认只打印计划；加 --go 才真动
 *   - 保留项：配置 keep 的目录、apps（系统目录）
 *
 * 用法：
 *   node apply.mjs                 # 干跑，看要做什么
 *   node apply.mjs --go            # 真执行
 *   node apply.mjs --go --batch 8  # 每批 8 个
 *   node apply.mjs --verify        # 执行后核对结果
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { AUTH_ERRNOS, ensureValidToken } from "./lib/auth-store.mjs";
import { VERSION } from "./lib/format.mjs";
import { McpSseClient } from "./lib/mcp-client.mjs";

const CWD = process.cwd();
const OUT = path.join(CWD, "scan-out");
const LOG = path.join(CWD, "apply-log.jsonl");

/** 永远不动的系统目录（根目录与百度应用数据根目录本身） */
const SKIP = new Set(["/", "/apps", "/apps/bdpan"]);

function log(...a) {
  process.stderr.write(`[apply] ${a.join(" ")}\n`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function createDir(tok, dir) {
  const u = `https://pan.baidu.com/rest/2.0/xpan/file?method=create&access_token=${encodeURIComponent(tok)}`;
  // rtype=0：重名直接返回冲突，**不**自动生成「名字_时间戳」空壳副本（2026-09-25 踩过这个坑）
  const body = new URLSearchParams({ path: dir, isdir: "1", rtype: "0" });
  const r = await fetch(u, { method: "POST", headers: { "User-Agent": "pan.baidu.com" }, body });
  const j = await r.json().catch(() => ({}));
  return j;
}

/**
 * 批量移动文件/目录：直调开放平台 xpan/file?method=filemanager&opera=move
 * （官方 MCP 新版工具集已移除 file_move，改由开放平台 REST 接口直接执行）
 */
async function moveFiles(tok, filelist, { sync = true } = {}) {
  const u = `https://pan.baidu.com/rest/2.0/xpan/file?method=filemanager&access_token=${encodeURIComponent(tok)}&opera=move`;
  const body = new URLSearchParams({
    async: sync ? "0" : "1",
    filelist: JSON.stringify(filelist),
    ondup: "fail",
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

function loadPlan(extraKeep) {
  const plan = JSON.parse(fs.readFileSync(path.join(OUT, "迁移清单.json"), "utf8"));
  const keep = new Set([...(plan.keep || []), ...(extraKeep || [])]);
  const moves = [];
  let kept = 0;
  // 统一只消费 plan.moves：避免重复搬运 defaultTo 项，且不擅自移动配置中标 ? 的未决项
  for (const m of plan.moves || []) {
    const top = "/" + String(m.from).split("/").filter(Boolean)[0];
    if (keep.has(top)) {
      kept++;
      continue; // 配置 keep 的目录及其子项：不动
    }
    if (SKIP.has(m.from)) continue;
    if (!m.to || String(m.to).trim() === "" || String(m.to).trim() === "?") continue;
    moves.push({ from: m.from, to: m.to, bytes: m.bytes, files: m.files, note: m.note || "" });
  }
  const unresolvedTodo = (plan.todo || []).filter((t) => !t.inMoves).length;
  return { moves, kept, unresolvedTodo };
}

function readDone() {
  const done = new Set();
  if (!fs.existsSync(LOG)) return done;
  for (const line of fs.readFileSync(LOG, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r.ok) done.add(r.from);
    } catch {}
  }
  return done;
}

async function main() {
  const argv = process.argv.slice(2);
  const go = argv.includes("--go");
  const verify = argv.includes("--verify");
  const sync = !argv.includes("--async");
  const gapRaw = argv.includes("--gap") ? Number(argv[argv.indexOf("--gap") + 1]) : 1200;
  if (!Number.isFinite(gapRaw) || gapRaw < 0) throw new Error(`--gap 必须是非负数字，收到：${argv[argv.indexOf("--gap") + 1]}`);
  const gapMs = gapRaw;
  const listFile = argv.includes("--list") ? argv[argv.indexOf("--list") + 1] : null;
  const tokenFile = argv.includes("--token-file") ? argv[argv.indexOf("--token-file") + 1] : null;
  const keepList = argv.includes("--keep") ? String(argv[argv.indexOf("--keep") + 1]).split(",").map((s) => s.trim()).filter(Boolean) : [];
  const batchRaw = argv.includes("--batch") ? Number(argv[argv.indexOf("--batch") + 1]) : 10;
  if (!Number.isInteger(batchRaw) || batchRaw < 1) {
    throw new Error(`--batch 必须是正整数（>=1），收到：${argv[argv.indexOf("--batch") + 1]}`);
  }
  const batchSize = batchRaw;
  const tok = await ensureValidToken({ tokenFile });
  let moves;
  let kept = 0;
  let unresolvedTodo = 0;
  if (listFile) {
    moves = JSON.parse(fs.readFileSync(listFile, "utf8"))
      .moves.filter((m) => !SKIP.has(String(m.from || "").replace(/\/+$/, "") || "/"))
      .map((m) => ({ from: m.from, to: m.to, bytes: m.bytes ?? 0, files: m.files ?? 0, note: "补做" }));
  } else {
    const p = loadPlan(keepList);
    moves = p.moves;
    kept = p.kept;
    unresolvedTodo = p.unresolvedTodo;
  }
  const done = readDone();
  const todo = moves.filter((m) => !done.has(m.from));

  log(
    `待做 ${todo.length} 条（已成功记录 ${done.size}）；保留原位 ${kept > 0 ? `${kept} 项` : "无"}${unresolvedTodo > 0 ? `；跳过标 ? 未决项 ${unresolvedTodo} 项` : ""}${listFile ? "；来源：指定清单" : ""}${sync ? "；同步模式" : "；异步模式"}`
  );

  // 目标父目录
  const parents = new Set();
  for (const m of todo) {
    const p = m.to.replace(/\/[^/]+$/, "");
    if (p) parents.add(p);
  }
  const sortedParents = [...parents].sort((a, b) => a.split("/").length - b.split("/").length);

  if (verify) {
    log("核对模式：只列出目标父目录当前内容，不改动");
    const cli = new McpSseClient(tok, { clientName: "baidu-pan-toolkit-apply", clientVersion: VERSION });
    await cli.connect();
    try {
      for (const p of sortedParents) {
        const { parsed: r } = await cli.callTool("file_list", { dir: encodeURIComponent(p), page: 1 });
        const list = r?.data?.list ?? [];
        log(`${p} → ${list.length} 项：${list.slice(0, 8).map((x) => x.filename).join("、")}${list.length > 8 ? " …" : ""}`);
        await sleep(700);
      }
    } finally {
      cli.close();
    }
    return;
  }

  if (!go) {
    log("（干跑）会建这些目录：");
    for (const p of sortedParents) log(`   mkdir ${p}`);
    log(`（干跑）会做这些移动（前 15 条）：`);
    for (const m of todo.slice(0, 15)) log(`   ${m.from}  →  ${m.to}   [${(m.bytes / 1024 ** 3).toFixed(1)} GB]`);
    log(`共 ${todo.length} 条。确认无误后加 --go 真执行。`);
    return;
  }

  // 1) 建目录
  for (const p of sortedParents) {
    const j = await createDir(tok, p);
    const ok = j.errno === 0 || j.errno === -8 || j.errno === 31061; // -8/31061 = 已存在
    log(`mkdir ${p} → errno=${j.errno}${ok ? "" : " " + (j.errmsg || j.show_msg || "")}`);
    await sleep(400);
  }

  // 2) 移动（批量，直调开放平台 xpan filemanager 接口）
  const ws = fs.createWriteStream(LOG, { flags: "a", encoding: "utf8" });
  let okCount = 0;
  let failCount = 0;
  let unverifiedCount = 0;

  for (let i = 0; i < todo.length; i += batchSize) {
    const batch = todo.slice(i, i + batchSize);
    const filelist = batch.map((m) => ({
      path: m.from,
      dest: m.to.replace(/\/[^/]+$/, "") || "/",
      newname: m.to.split("/").pop(),
      ondup: "fail",
    }));
    let res;
    try {
      res = await moveFiles(tok, filelist, { sync });
    } catch (err) {
      log(`批次 ${i / batchSize + 1} 调用失败：${err.message}；等 60s 重试一次`);
      await sleep(60_000);
      try {
        res = await moveFiles(tok, filelist, { sync });
      } catch (err2) {
        log(`批次仍失败：${err2.message}；记录后继续下一批`);
        for (const m of batch) ws.write(JSON.stringify({ at: new Date().toISOString(), from: m.from, to: m.to, ok: false, err: err2.message }) + "\n");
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
    let batchUnverified = 0;
    for (let k = 0; k < batch.length; k++) {
      const m = batch[k];
      const info = infoByPath.get(m.from) ?? (infos.length === batch.length ? infos[k] : null);
      if (info) {
        const ok = info.errno === 0;
        ws.write(JSON.stringify({ at: new Date().toISOString(), from: m.from, to: info.to_path ?? m.to, ok, errno: info.errno, bytes: m.bytes }) + "\n");
        if (ok) {
          okCount++;
          batchOk++;
        } else {
          failCount++;
        }
      } else {
        // 缺少逐项 info 回执（如异步模式）绝不记为 ok=true，标记为未核实供 verify.mjs 反查
        const unverified = res?.errno === 0;
        ws.write(
          JSON.stringify({
            at: new Date().toISOString(),
            from: m.from,
            to: m.to,
            ok: false,
            unverified,
            status: unverified ? "submitted_unverified" : "failed",
            errno: res?.errno ?? null,
            taskid: res?.taskid ?? null,
            bytes: m.bytes,
          }) + "\n"
        );
        if (unverified) {
          unverifiedCount++;
          batchUnverified++;
        } else {
          failCount++;
        }
      }
    }
    log(
      `批次 ${Math.floor(i / batchSize) + 1}/${Math.ceil(todo.length / batchSize)} 完成：本批成功 ${batchOk}/${batch.length}${batchUnverified ? `（未核实 ${batchUnverified}）` : ""}（累计 成功 ${okCount} / 未核实 ${unverifiedCount} / 失败 ${failCount}）`
    );
    if (res?.errno === 31034) {
      log("触发限流，等 90s");
      await sleep(90_000);
    } else {
      await sleep(gapMs);
    }
  }

  await new Promise((r) => ws.end(r));
  log(`执行结束：成功 ${okCount}，未核实 ${unverifiedCount}，失败 ${failCount}。日志：${LOG}`);
  if (unverifiedCount) log(`有 ${unverifiedCount} 条缺少逐项回执，请运行 node src/verify.mjs 按 fs_id 核对真实位置。`);
  if (failCount) log(`失败项在日志里，重跑本脚本会自动重试（已成功的会跳过）。`);
}

main().catch((e) => {
  log("失败：", e.stack || e.message);
  process.exit(1);
});
