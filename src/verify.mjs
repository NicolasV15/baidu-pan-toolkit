#!/usr/bin/env node
/**
 * 迁移核对器（权威版）—— 不看日志、不看目录列表（有缓存），用「文件ID → 当前路径」逐条判定。
 *
 * 判定：当前路径 == 计划目标 → 到位；== 原路径 → 还没动；其他 → 落在别处（列出）
 *
 * 用法：
 *   node src/verify.mjs                                   # 读 scan-out/迁移清单.json
 *   node src/verify.mjs --in scan-out --list path/to/moves.json
 * 依赖：scan-out/文件清单.去重.jsonl（提供 路径→文件ID 映射）
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import process from "node:process";
import { ensureValidToken } from "./lib/auth-store.mjs";
import { getFileMetasByIds } from "./lib/openapi.mjs";

function log(...a) {
  process.stderr.write(`[verify] ${a.join(" ")}\n`);
}

function parseArgs(argv) {
  const o = { inDir: path.join(process.cwd(), "scan-out"), tokenFile: null, movesFile: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--in") o.inDir = argv[++i];
    else if (argv[i] === "--moves" || argv[i] === "--list") o.movesFile = argv[++i];
    else if (argv[i] === "--token-file") o.tokenFile = argv[++i];
  }
  return o;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tok = await ensureValidToken({ tokenFile: opts.tokenFile });
  const movesFile = opts.movesFile || path.join(opts.inDir, "迁移清单.json");
  const plan = JSON.parse(fs.readFileSync(movesFile, "utf8"));
  const keep = new Set(plan.keep || []);
  const moves = [];
  // 统一只消费 plan.moves（与 apply.mjs 保持严格一致）
  for (const m of plan.moves || []) {
    const top = "/" + String(m.from).split("/").filter(Boolean)[0];
    if (keep.has(top)) continue;
    if (!m.to || String(m.to).trim() === "" || String(m.to).trim() === "?") continue;
    moves.push({ from: m.from, to: m.to });
  }

  // 路径 → 文件ID
  const want = new Map();
  for (const m of moves) want.set(m.from, null);
  const jsonl = path.join(opts.inDir, "文件清单.去重.jsonl");
  if (fs.existsSync(jsonl)) {
    const rl = readline.createInterface({ input: fs.createReadStream(jsonl, "utf8"), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      const o = JSON.parse(line);
      if (want.has(o.path) && want.get(o.path) === null) want.set(o.path, o.fsid);
    }
  }

  const fsidToMove = new Map();
  const noFsid = [];
  for (const m of moves) {
    const f = want.get(m.from);
    if (f) fsidToMove.set(f, m);
    else noFsid.push(m);
  }

  const current = new Map();
  const queryErrors = new Map();
  const ids = [...fsidToMove.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    try {
      const metas = await getFileMetasByIds(tok, chunk, { dlink: false });
      for (const it of metas) {
        if (it.errno && it.errno !== 0) queryErrors.set(it.fs_id, `errno=${it.errno}`);
        else if (it.path) current.set(it.fs_id, it.path);
      }
    } catch (err) {
      log(`filemetas 批次查询失败（${chunk.length} 条）：${err.message}`);
      for (const id of chunk) queryErrors.set(id, err.message);
    }
    await sleep(700);
  }

  const report = { at: new Date().toISOString(), moved: [], notMoved: [], elsewhere: [], unknown: [], noFsid };
  for (const [fsid, m] of fsidToMove) {
    if (queryErrors.has(fsid)) {
      report.unknown.push({ ...m, fsid, error: queryErrors.get(fsid) });
      continue;
    }
    const cur = current.get(fsid);
    if (!cur) report.unknown.push({ ...m, fsid, error: "filemetas 未返回该 fs_id（可能已删除或查询缺失）" });
    else if (cur === m.to) report.moved.push({ ...m, now: cur });
    else if (cur === m.from) report.notMoved.push({ ...m, now: cur });
    else report.elsewhere.push({ ...m, now: cur });
  }

  fs.mkdirSync(opts.inDir, { recursive: true });
  fs.writeFileSync(path.join(opts.inDir, "核对报告.json"), JSON.stringify(report, null, 1), "utf8");
  log(
    `共 ${moves.length} 条：到位 ${report.moved.length}｜还没动 ${report.notMoved.length}｜落在别处 ${report.elsewhere.length}｜未知/查询失败 ${report.unknown.length}｜无ID ${noFsid.length}`
  );
  for (const x of report.notMoved) log(`  未动：${x.from} → 计划 ${x.to}`);
  for (const x of report.elsewhere.slice(0, 30)) log(`  别处：${x.from} → 现在 ${x.now}（计划 ${x.to}）`);
  for (const x of report.unknown.slice(0, 30)) log(`  未知：${x.from}（fs_id=${x.fsid}，${x.error}）`);
  log(`报告：${path.join(opts.inDir, "核对报告.json")}`);
  if (report.unknown.length > 0) process.exitCode = 1;
}

main().catch((e) => {
  log(`失败：${e.stack || e.message}`);
  process.exit(1);
});
