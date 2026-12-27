#!/usr/bin/env node
/**
 * 百度网盘大一统全盘 CLI（零依赖，Node >= 18）
 *
 * 100% 覆盖并超越官方 bdpan CLI，突破 /apps/bdpan/ 沙箱限制，全盘 / 原生支持 Windows / macOS / Linux：
 *   auth / whoami / quota / vip / ls / meta / search / search-content /
 *   get-content / get-content-result / read-text / upload / download /
 *   share / share-ls / transfer / mkdir / mv / cp / rename / trash / memory / version
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { runAuthCommand } from "./auth.mjs";
import { ensureValidToken, makeReturnLinks } from "./lib/auth-store.mjs";
import { VERSION, fmtTime, formatVipLabel, humanBytes, parseBoolFlag } from "./lib/format.mjs";
import { assertMcpToolOk, withMcpClient } from "./lib/mcp-client.mjs";
import { backupMemory, listMemoryBackups, restoreMemory } from "./lib/memory.mjs";
import {
  getFileMetasByIds,
  getQuota,
  getUserInfo,
  listDir,
  mkdirp,
  moveOrCopyPath,
  normalizeRemotePath,
  renamePath,
  resolveTargetMeta,
  searchFiles,
} from "./lib/openapi.mjs";
import {
  downloadPath,
  parseShareUrl,
  readTextFile,
  sharelinkDownload,
  uploadPath,
} from "./lib/transfer.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PURE_TEXT_EXTS = new Set([
  ".txt", ".md", ".markdown", ".json", ".csv", ".tsv", ".log", ".ini", ".cfg", ".conf",
  ".yml", ".yaml", ".toml", ".xml", ".html", ".htm", ".css", ".js", ".mjs", ".cjs", ".ts",
  ".tsx", ".jsx", ".py", ".go", ".rs", ".java", ".c", ".h", ".cpp", ".sh", ".zsh", ".sql",
]);
const ASYNC_DOC_EXTS = new Set([".doc", ".docx", ".pdf", ".ppt", ".pptx", ".xls", ".xlsx"]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BOOL_FLAGS = new Set([
  "go", "overwrite", "newcopy", "force-slice", "no-resume", "desc", "folder",
  "semantic", "ocr", "card", "video", "audio", "wait", "fetch-bos", "json",
  "show-fsid", "help",
]);

function parseCli(argv) {
  const cmd = argv[0];
  const rest = argv.slice(1);
  const flags = {};
  const pos = [];
  const VALUE_FLAGS = new Set([
    "token", "token-file", "order", "dir", "category", "ext", "num", "file-types",
    "page", "page-size", "page-start", "page-end", "poll-ms", "max-wait-ms",
    "max-bytes", "pwd", "p", "transfer-dir", "t", "period", "remark", "fsids",
    "newname", "ondup", "check-file", "agent", "remote", "device",
  ]);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        const k = a.slice(2, eq);
        const v = a.slice(eq + 1);
        flags[k] = BOOL_FLAGS.has(k) ? parseBoolFlag(v, k) : v;
      } else {
        const k = a.slice(2);
        if (VALUE_FLAGS.has(k) && i + 1 < rest.length) flags[k] = rest[++i];
        else flags[k] = true;
      }
    } else if (a === "-p" || a === "-t") {
      flags[a.slice(1)] = rest[++i];
    } else if (a === "-h") {
      flags.help = true;
    } else {
      pos.push(a);
    }
  }
  return { cmd, rest, flags, pos };
}

function outJson(data, code = 0) {
  process.stdout.write(JSON.stringify({ code, data }, null, 2) + "\n");
}

function printHelp() {
  console.log(
    [
      `baidu-pan-toolkit v${VERSION} — 大一统全盘 CLI（零依赖，突破 /apps/bdpan/ 限制）`,
      "",
      "用法：node src/pan.mjs <命令> [参数] [选项]",
      "",
      "认证与账户：",
      "  auth <login|set-token|status|refresh|logout>  4模式合一 OAuth 授权与体检",
      "  whoami                                        查看当前已登录百度账号",
      "  quota [--check-file <本地文件>]               查询总容量/已用/剩余/使用率",
      "  vip                                           获取官方移动端与电脑端会员收银台链接",
      "",
      "浏览与检索（全盘 /）：",
      "  ls [dir] [--order name|time|size] [--desc] [--folder]",
      "  meta <网盘路径或fs_id>",
      "  search <query> [--dir /] [--semantic] [--ocr] [--card] [--video] [--audio] [--ext .pdf,.docx]",
      "  search-content <query> [--dir /] [--file-types pdf,docx,txt,md,pptx,xlsx] [--num 20]",
      "",
      "文档正文读取（全盘 /）：",
      "  get-content <路径或fs_id...> [--page-start N] [--page-end M] [--wait] [--fetch-bos]",
      "  get-content-result <taskid> [--fetch-bos]",
      "  read-text <路径或fs_id> [--max-bytes 2097152]",
      "",
      "传输（全盘 /，支持目录与断点续传）：",
      "  upload <本地文件或目录> <网盘路径> [--overwrite|--newcopy]",
      "  download <网盘路径或分享链接> <本地路径> [-p 提取码] [-t 转存目录] [--overwrite]",
      "",
      "分享与转存（全盘 /）：",
      "  share <路径或fs_id...> [--period 7] [--pwd 1234]",
      "  share-ls <分享链接> [-p 提取码] [--dir ''] [--page 1] [--page-size 50]",
      "  transfer <分享链接> <目标网盘目录> [-p 提取码] [--fsids id1,id2] [--wait]",
      "",
      "文件管理（全盘 /，同步执行 + ondup=fail）：",
      "  mkdir <网盘目录>                              多级递归幂等建目录",
      "  mv <源路径> <目标目录> [--newname <名>]       同步移动",
      "  cp <源路径> <目标目录> [--newname <名>]       同步复制",
      "  rename <源路径> <新名称>                      同步重命名",
      "  trash ...                                     移入可恢复回收站（默认干跑，需 --go）",
      "",
      "Agent 记忆/工作区备份：",
      "  memory backup [--dir <目录>] [--agent <名>] [--remote /AI-Agent-Memory]",
      "  memory list   [--dir <目录>] [--agent <名>] [--remote /AI-Agent-Memory]",
      "  memory restore <日期或ID> [--dir <目录>] [--go]",
      "",
      "大盘治理流水线 & 多客户端装配（任意目录均可执行）：",
      "  setup [--go] [--target codex,claude-code,cursor,gemini-cli,skills,bin]  跨客户端一键装配",
      "  scan | dedup | check-fsid | structure | analyze | plan | apply | verify  五步大盘整理流水线",
      "  bridge [--selftest] [--passthrough]                                     启动/自检 MCP 网关",
      "",
      "全局选项：--json（机器可读输出）  --token-file <路径>  --show-fsid（表格显示 fs_id）",
    ].join("\n")
  );
}

async function fetchBosContentIfRequested(files, fetchBos) {
  if (!fetchBos || !Array.isArray(files)) return files;
  for (const f of files) {
    if (!f.content && f.url) {
      try {
        const r = await fetch(f.url, { signal: AbortSignal.timeout(60_000) });
        if (r.ok) {
          f.content = await r.text();
          f.fetched_from_bos = true;
        }
      } catch (err) {
        f.bos_fetch_error = err.message;
      }
    }
  }
  return files;
}

async function main() {
  const { cmd, rest, flags, pos } = parseCli(process.argv.slice(2));
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    printHelp();
    return;
  }
  if (cmd === "version" || cmd === "--version" || cmd === "-v") {
    if (flags.json) outJson({ version: VERSION, name: "baidu-pan-toolkit" });
    else console.log(`baidu-pan-toolkit v${VERSION}`);
    return;
  }

  // auth 子命令直接转发
  if (cmd === "auth") {
    await runAuthCommand(rest);
    return;
  }

  // 独立脚本直通转发（保持独立隔离、默认干跑，同时支持任意工作目录下通过全局 baidu-pan 调用）
  const PASSTHROUGH_SCRIPTS = {
    setup: "setup.mjs",
    bridge: "bridge.mjs",
    trash: "trash.mjs",
    scan: "scan.mjs",
    dedup: "dedup.mjs",
    "check-fsid": "check-fsid.mjs",
    structure: "structure.mjs",
    analyze: "analyze.mjs",
    plan: "plan.mjs",
    apply: "apply.mjs",
    verify: "verify.mjs",
  };
  if (Object.hasOwn(PASSTHROUGH_SCRIPTS, cmd)) {
    const r = spawnSync(process.execPath, [path.join(HERE, PASSTHROUGH_SCRIPTS[cmd]), ...rest], { stdio: "inherit" });
    process.exit(r.status ?? 1);
  }

  // vip 无需 token 即可返回官方双端主收银台
  if (cmd === "vip") {
    const mobileUrl = "https://pan.baidu.com/wap/vip/user?from=bdpan";
    const desktopUrl = "https://pan.baidu.com/buy/checkoutcounter?from=bdpan";
    const reply = `请根据您的设备选择百度网盘官方会员收银台（价格与权益以页面为准）：\n- 移动端：[打开移动端会员收银台](${mobileUrl})\n- 电脑端：[打开电脑端会员收银台](${desktopUrl})`;
    if (flags.json) {
      outJson({ mobile_url: mobileUrl, desktop_url: desktopUrl, agent_reply: reply });
    } else {
      console.log(reply);
    }
    return;
  }

  const tok = await ensureValidToken({ token: flags.token, tokenFile: flags["token-file"] });

  // ── whoami ──────────────────────────────────────────────────────────────
  if (cmd === "whoami") {
    const u = await getUserInfo(tok);
    const data = {
      authenticated: true,
      baidu_name: u.baidu_name || u.netdisk_name || "(已登录)",
      vip_type: u.vip_type ?? 0,
      vip_label: formatVipLabel(u.vip_type),
    };
    if (flags.json) outJson(data);
    else console.log(`${data.baidu_name}（${data.vip_label}）`);
    return;
  }

  // ── quota ───────────────────────────────────────────────────────────────
  if (cmd === "quota") {
    const q = await getQuota(tok);
    const data = {
      total_bytes: q.total,
      used_bytes: q.used,
      free_bytes: q.remaining,
      total_display: humanBytes(q.total),
      used_display: humanBytes(q.used),
      free_display: humanBytes(q.remaining),
      usage_percent: q.usage_percent,
      expire: q.expire,
    };
    if (flags["check-file"]) {
      const st = fs.statSync(path.resolve(flags["check-file"]));
      data.check_file = {
        path: path.resolve(flags["check-file"]),
        size_bytes: st.size,
        size_display: humanBytes(st.size),
        enough_space: st.size <= q.remaining,
      };
    }
    if (flags.json) {
      outJson(data);
    } else {
      console.log(
        `总容量：${data.total_display}｜已用：${data.used_display}（${data.usage_percent}%）｜剩余：${data.free_display}${data.expire ? "｜⚠️ 7 天内有容量到期" : ""}`
      );
      if (data.check_file) {
        console.log(
          `待传文件 ${data.check_file.size_display}：${data.check_file.enough_space ? "✅ 空间充足" : "❌ 剩余空间不足"}`
        );
      }
    }
    return;
  }

  // ── ls ──────────────────────────────────────────────────────────────────
  if (cmd === "ls") {
    const dir = pos[0] || "/";
    const items = await listDir(tok, dir, {
      order: flags.order || "name",
      desc: Boolean(flags.desc),
      folderOnly: Boolean(flags.folder),
      limit: Number(flags.num) || 1000,
    });
    if (flags.json) {
      outJson({ dir: normalizeRemotePath(dir), count: items.length, items });
    } else {
      console.log(`目录：${normalizeRemotePath(dir)}（共 ${items.length} 项）`);
      for (const it of items) {
        const tag = it.isdir ? "[目录]" : humanBytes(it.size).padStart(9);
        const fsidPart = flags["show-fsid"] ? `  [fs_id=${it.fs_id}]` : "";
        console.log(`  ${tag}  ${fmtTime(it.mtime)}  ${it.name}${fsidPart}  ${it.return_markdown}`);
      }
    }
    return;
  }

  // ── meta ────────────────────────────────────────────────────────────────
  if (cmd === "meta") {
    if (!pos[0]) throw new Error("用法：node src/pan.mjs meta <网盘路径或fs_id>");
    const m = await resolveTargetMeta(tok, pos[0], { dlink: false });
    if (flags.json) outJson(m);
    else {
      console.log(`路径：${m.path}`);
      console.log(`类型：${m.isdir ? "目录" : "文件"}｜大小：${humanBytes(m.size)}｜修改时间：${fmtTime(m.mtime)}`);
      console.log(`查看：${m.return_markdown}`);
    }
    return;
  }

  // ── search & search-content ─────────────────────────────────────────────
  if (cmd === "search" || cmd === "search-content") {
    const query = pos[0];
    if (!query) throw new Error(`用法：node src/pan.mjs ${cmd} <搜索词>`);

    const isContentSearch = cmd === "search-content";
    const useSemantics =
      isContentSearch ||
      Boolean(flags.semantic || flags.ocr || flags.card || flags.video || flags.audio || flags.ext || flags["file-types"]);

    if (!useSemantics) {
      const res = await searchFiles(tok, query, {
        dir: flags.dir || "/",
        recursion: true,
        category: flags.category ? Number(flags.category) : null,
        num: Number(flags.num) || 50,
      });
      if (flags.json) outJson(res);
      else {
        console.log(`搜索 "${query}" 命中 ${res.items.length} 条：`);
        for (const it of res.items.slice(0, 50)) {
          console.log(`  ${it.isdir ? "[目录]" : humanBytes(it.size).padStart(9)}  ${it.path}  ${it.return_markdown}`);
        }
      }
      return;
    }

    // 走官方 MCP file_semantics_search（全盘支持正文关键词[11]、文档向量[7]、OCR[5]、卡证[13]、视频[8]、音频[9]）
    const sources = [];
    if (isContentSearch) sources.push(11, 7);
    if (flags.ocr) sources.push(5);
    if (flags.card) sources.push(13);
    if (flags.video) sources.push(8);
    if (flags.audio) sources.push(9);
    if (flags.semantic && sources.length === 0) sources.push(7, 4, 14);

    const extRaw = flags["file-types"] || flags.ext;
    const fileExt = extRaw
      ? String(extRaw)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => (s.startsWith(".") ? s : `.${s}`))
      : undefined;

    const mcpArgs = {
      query,
      dir: normalizeRemotePath(flags.dir || "/"),
      num: Number(flags.num) || 20,
      search_type: isContentSearch ? 2 : flags.semantic ? 1 : 2,
    };
    if (sources.length > 0) mcpArgs.sources = sources;
    if (fileExt) mcpArgs.file_ext = fileExt;
    if (flags.category) mcpArgs.category = String(flags.category).split(",").map(Number);

    const res = await withMcpClient(tok, async (cli) => {
      const callRes = await cli.callTool("file_semantics_search", mcpArgs);
      return assertMcpToolOk(callRes, "file_semantics_search");
    });

    const rawList = Array.isArray(res?.data)
      ? res.data.flatMap((g) => (Array.isArray(g?.list) ? g.list : []))
      : res?.data?.list || res?.list || [];
    const items = rawList.map((it) => {
      const p = it.path || "/";
      return {
        fs_id: it.fsid ?? it.fs_id ?? null,
        path: p,
        name: it.filename || it.server_filename || path.basename(p),
        size: Number(it.size) || 0,
        category: it.category ?? null,
        hit_terms: it.hit_terms || [],
        abstract: it.abstract || "",
        content: it.content || "",
        ...makeReturnLinks(p, { isdir: it.isdir === 1 }),
      };
    });

    if (flags.json) {
      outJson({ query, mode: isContentSearch ? "search-content" : "semantics", count: items.length, items });
    } else {
      console.log(`${isContentSearch ? "正文" : "语义"}搜索 "${query}" 命中 ${items.length} 条：`);
      for (const it of items) {
        console.log(`  ${humanBytes(it.size).padStart(9)}  ${it.path}  ${it.return_markdown}`);
        const snippet = String(it.content || it.abstract || "").replace(/\s+/g, " ").trim();
        if (snippet) console.log(`             片段：${snippet.slice(0, 140)}${snippet.length > 140 ? "…" : ""}`);
      }
    }
    return;
  }

  // ── read-text ───────────────────────────────────────────────────────────
  if (cmd === "read-text") {
    if (!pos[0]) throw new Error("用法：node src/pan.mjs read-text <网盘路径或fs_id>");
    const res = await readTextFile(tok, pos[0], {
      maxBytes: Number(flags["max-bytes"]) || 2 * 1024 * 1024,
    });
    if (flags.json) outJson(res);
    else {
      console.log(`# ${res.path}（${res.char_count} 字${res.truncated ? "，已截断" : ""}） ${res.return_markdown}\n`);
      console.log(res.content);
    }
    return;
  }

  // ── get-content & get-content-result ────────────────────────────────────
  if (cmd === "get-content") {
    if (pos.length === 0) throw new Error("用法：node src/pan.mjs get-content <路径或fs_id...> [--page-start N --page-end M] [--wait]");
    if (pos.length > 5) throw new Error("单次最多读取 5 个文件");
    const pageStart = flags["page-start"] ? Number(flags["page-start"]) : null;
    const pageEnd = flags["page-end"] ? Number(flags["page-end"]) : null;
    if ((pageStart || pageEnd) && pos.length > 1) {
      throw new Error("--page-start / --page-end 仅支持单个 Word/PDF/PPT 文件");
    }
    if (pageStart && pageEnd && pageStart > pageEnd) {
      throw new Error("--page-start 不得大于 --page-end");
    }

    const metas = [];
    for (const target of pos) {
      metas.push(await resolveTargetMeta(tok, target, { dlink: false }));
    }

    const results = new Array(metas.length);
    const asyncItems = [];
    for (let i = 0; i < metas.length; i++) {
      const m = metas[i];
      if (m.isdir) {
        results[i] = { path: m.path, error: "目标是目录，无法读取正文" };
        continue;
      }
      const ext = path.extname(m.name || m.path).toLowerCase();
      if (PURE_TEXT_EXTS.has(ext)) {
        if (pageStart || pageEnd) {
          results[i] = { path: m.path, error: "纯文本文件不支持 --page-start / --page-end 分页参数" };
        } else {
          const textRes = await readTextFile(tok, m.fs_id);
          results[i] = { mode: "sync-text", ...textRes };
        }
      } else if (ASYNC_DOC_EXTS.has(ext)) {
        if ((pageStart || pageEnd) && (ext === ".xls" || ext === ".xlsx")) {
          results[i] = { path: m.path, error: "Excel 文件不支持分页读取参数" };
        } else {
          asyncItems.push({ index: i, meta: m });
        }
      } else {
        results[i] = { path: m.path, error: `不支持读取正文的文件类型：${ext || "(无扩展名)"}` };
      }
    }

    if (asyncItems.length > 0) {
      const createArgs = { fsids: asyncItems.map((x) => Number(x.meta.fs_id)) };
      if (pageStart) createArgs.page_start = pageStart;
      if (pageEnd) createArgs.page_end = pageEnd;

      const asyncRes = await withMcpClient(tok, async (cli) => {
        const cr = await cli.callTool("file_content_create", createArgs);
        assertMcpToolOk(cr, "file_content_create");
        const taskid = String(cr.parsed?.data?.task_id ?? cr.parsed?.data?.taskid ?? cr.parsed?.task_id ?? cr.parsed?.taskid ?? "");
        if (!taskid) {
          throw new Error(`创建文档正文解析任务失败：${JSON.stringify(cr.parsed)}`);
        }
        if (!flags.wait) {
          return { status: "running", taskid, files: null };
        }
        const pollMs = Math.max(1500, Number(flags["poll-ms"]) || 3000);
        const maxWaitMs = Number(flags["max-wait-ms"]) || 180_000;
        const deadline = Date.now() + maxWaitMs;
        while (Date.now() < deadline) {
          await sleep(pollMs);
          const gr = await cli.callTool("file_content_get", { taskid });
          assertMcpToolOk(gr, "file_content_get");
          const gd = gr.parsed?.data || gr.parsed || {};
          if (gd.status && gd.status !== "running") {
            return { status: gd.status, taskid, files: gd.files || [] };
          }
        }
        return { status: "running", taskid, files: null };
      });

      if (asyncRes.files) {
        await fetchBosContentIfRequested(asyncRes.files, Boolean(flags["fetch-bos"] || flags.wait));
        for (let k = 0; k < asyncItems.length; k++) {
          const { index, meta } = asyncItems[k];
          const f = asyncRes.files.find((x) => String(x.fsid) === String(meta.fs_id)) || asyncRes.files[k] || {};
          results[index] = {
            mode: "async-doc",
            status: asyncRes.status,
            task_id: asyncRes.taskid,
            path: meta.path,
            name: meta.name,
            ...f,
            ...makeReturnLinks(meta.path, { isdir: false }),
          };
        }
      } else {
        for (const { index, meta } of asyncItems) {
          results[index] = {
            mode: "async-doc",
            status: asyncRes.status,
            task_id: asyncRes.taskid,
            path: meta.path,
            name: meta.name,
            next_step: `node src/pan.mjs get-content-result ${asyncRes.taskid}`,
            ...makeReturnLinks(meta.path, { isdir: false }),
          };
        }
      }
    }

    const hasError = results.some((r) => r && (r.error || (r.err_code && r.err_code !== 0)));
    if (flags.json) {
      outJson(results, hasError ? 1 : 0);
    } else {
      for (const r of results) {
        if (r.error) {
          console.log(`❌ ${r.path}：${r.error}`);
        } else if (r.content !== undefined && r.content !== "") {
          console.log(`✅ ${r.path} ${r.return_markdown || ""}\n${r.content}\n`);
        } else if (r.task_id) {
          console.log(`⏳ ${r.path} 解析任务已提交（task_id=${r.task_id}），查询结果：node src/pan.mjs get-content-result ${r.task_id}`);
        } else {
          console.log(JSON.stringify(r, null, 2));
        }
      }
    }
    if (hasError) process.exitCode = 1;
    return;
  }

  if (cmd === "get-content-result") {
    const taskid = pos[0];
    if (!taskid) throw new Error("用法：node src/pan.mjs get-content-result <taskid> [--fetch-bos]");
    const gd = await withMcpClient(tok, async (cli) => {
      const gr = await cli.callTool("file_content_get", { taskid: String(taskid) });
      const parsed = assertMcpToolOk(gr, "file_content_get");
      return parsed?.data || parsed || {};
    });
    const files = Array.isArray(gd.files) ? gd.files : [];
    // 补齐路径与回端查看链接
    const fsids = files.map((f) => Number(f.fsid)).filter((n) => Number.isFinite(n));
    if (fsids.length > 0) {
      try {
        const metas = await getFileMetasByIds(tok, fsids);
        const byId = new Map(metas.map((m) => [String(m.fs_id), m]));
        for (const f of files) {
          const m = byId.get(String(f.fsid));
          if (m) {
            f.path = m.path;
            Object.assign(f, makeReturnLinks(m.path, { isdir: false }));
          }
        }
      } catch {}
    }
    await fetchBosContentIfRequested(files, Boolean(flags["fetch-bos"]));
    const out = { task_id: String(taskid), status: gd.status || "unknown", files };
    if (flags.json) outJson(out);
    else {
      console.log(`任务 ${taskid} 状态：${out.status}`);
      for (const f of files) {
        console.log(`\n--- ${f.path || f.name || f.fsid} ${f.return_markdown || ""} ---`);
        if (f.err_code) console.log(`错误 ${f.err_code}：${f.err_msg}`);
        else if (f.content) console.log(f.content);
        else if (f.url) console.log(`正文超 2 万字，临时下载链接（2小时有效）：${f.url}`);
      }
    }
    return;
  }

  // ── upload ──────────────────────────────────────────────────────────────
  if (cmd === "upload") {
    const [localSrc, remoteDst] = pos;
    if (!localSrc || !remoteDst) throw new Error("用法：node src/pan.mjs upload <本地路径> <网盘路径> [--overwrite]");
    const ondup = flags.overwrite ? "overwrite" : flags.newcopy ? "newcopy" : "fail";
    const res = await uploadPath(tok, localSrc, remoteDst, {
      ondup,
      forceSlice: Boolean(flags["force-slice"]),
      onProgress: flags.json
        ? null
        : ({ loaded, total, stage }) => {
            const pct = total ? ((loaded / total) * 100).toFixed(1) : "100.0";
            process.stderr.write(`\r[upload:${stage}] ${humanBytes(loaded)} / ${humanBytes(total)} (${pct}%)   `);
          },
    });
    if (!flags.json) process.stderr.write("\n");
    if (flags.json) outJson(res);
    else {
      if (res.isdir) {
        console.log(`✅ 目录上传完成：${res.saved_path}（${res.file_count} 个文件，${humanBytes(res.total_bytes)}） ${res.return_markdown}`);
      } else {
        console.log(`✅ 上传成功（${res.via}）：${res.saved_path}（${humanBytes(res.size)}） ${res.return_markdown}`);
      }
    }
    return;
  }

  // ── download（支持网盘路径、fs_id 或分享链接）──────────────────────────────
  if (cmd === "download") {
    const [src, localDst] = pos;
    if (!src || !localDst) throw new Error("用法：node src/pan.mjs download <网盘路径/fs_id/分享链接> <本地路径> [-p 提取码] [-t 转存目录]");
    const isShare = /pan\.baidu\.com\/s\//i.test(src);
    if (isShare) {
      const res = await sharelinkDownload(tok, src, localDst, {
        pwd: flags.pwd || flags.p || null,
        transferDir: flags["transfer-dir"] || flags.t || null,
        overwrite: Boolean(flags.overwrite),
      });
      if (flags.json) outJson(res);
      else if (res.status === "submitted") {
        console.log(`⏳ ${res.message} ${res.return_markdown}`);
      } else {
        console.log(`✅ 分享已转存至 ${res.saved_path} 并下载到本地 ${res.local}（共 ${res.downloaded_count} 项） ${res.return_markdown}`);
      }
      return;
    }

    const res = await downloadPath(tok, src, localDst, {
      overwrite: Boolean(flags.overwrite),
      resume: !flags["no-resume"],
      onProgress: flags.json
        ? null
        : ({ loaded, total }) => {
            const pct = total ? ((loaded / total) * 100).toFixed(1) : "?";
            process.stderr.write(`\r[download] ${humanBytes(loaded)} / ${humanBytes(total)} (${pct}%)   `);
          },
    });
    if (!flags.json) process.stderr.write("\n");
    if (flags.json) outJson(res);
    else if (res.isdir) {
      console.log(`✅ 目录下载完成：${res.local}（${res.file_count} 个文件，${humanBytes(res.total_bytes)}） ${res.return_markdown}`);
    } else {
      console.log(`✅ 下载完成：${res.local}（${humanBytes(res.size)}${res.resumed ? "，断点续传" : ""}） ${res.return_markdown}`);
    }
    return;
  }

  // ── share / share-ls / transfer ─────────────────────────────────────────
  if (cmd === "share") {
    if (pos.length === 0) throw new Error("用法：node src/pan.mjs share <网盘路径或fs_id...> [--period 7] [--pwd 1234]");
    const metas = [];
    for (const t of pos) metas.push(await resolveTargetMeta(tok, t));
    const fsidList = JSON.stringify(metas.map((m) => String(m.fs_id)));
    const period = flags.period !== undefined ? Number(flags.period) : 7;
    const pwd = String(flags.pwd || flags.p || Math.random().toString(36).slice(2, 6)).toLowerCase();
    const res = await withMcpClient(tok, async (cli) => {
      const args = { fsid_list: fsidList, period, pwd };
      if (flags.remark) args.remark = String(flags.remark);
      const callRes = await cli.callTool("file_sharelink_set", args);
      return assertMcpToolOk(callRes, "file_sharelink_set");
    });
    const link = res?.data?.link || res?.link || res?.data?.short_url;
    if (!link) throw new Error(`分享链接生成失败，未返回链接：${JSON.stringify(res)}`);
    if (flags.json) outJson({ paths: metas.map((m) => m.path), period, pwd, link, result: res });
    else {
      console.log(`✅ 分享链接已生成：${link}  提取码：${pwd}  有效期：${period === 0 ? "永久" : `${period} 天`}`);
    }
    return;
  }

  if (cmd === "share-ls") {
    const shareUrl = pos[0];
    if (!shareUrl) throw new Error("用法：node src/pan.mjs share-ls <分享链接> [-p 提取码] [--dir '']");
    const { shortUrl, pwd } = parseShareUrl(shareUrl, flags.pwd || flags.p);
    const res = await withMcpClient(tok, async (cli) => {
      let spwd = null;
      if (pwd) {
        const vr = await cli.callTool("file_sharelink_verify", { short_url: shortUrl, pwd });
        assertMcpToolOk(vr, "file_sharelink_verify");
        spwd = vr.parsed?.data?.spwd || vr.parsed?.spwd;
        if (!spwd) throw new Error(`提取码校验失败，未返回 spwd：${JSON.stringify(vr.parsed)}`);
      }
      const args = { short_url: shortUrl, dir: flags.dir || "" };
      if (spwd) args.spwd = spwd;
      if (args.dir) {
        args.page = Number(flags.page) || 1;
        args.page_size = Number(flags["page-size"]) || 50;
      }
      const lr = await cli.callTool("file_sharelink_list", args);
      return assertMcpToolOk(lr, "file_sharelink_list");
    });
    const list = res?.data?.list || res?.list || [];
    if (flags.json) outJson({ count: list.length, list });
    else {
      console.log(`分享目录共 ${list.length} 项：`);
      list.forEach((it, idx) => {
        console.log(`  ${idx + 1}. ${it.isdir ? "[目录]" : humanBytes(it.size).padStart(9)}  ${it.server_filename}  (${it.path})`);
      });
    }
    return;
  }

  if (cmd === "transfer") {
    const [shareUrl, toDir] = pos;
    if (!shareUrl || !toDir) throw new Error("用法：node src/pan.mjs transfer <分享链接> <目标网盘目录> [-p 提取码] [--fsids id1,id2] [--wait]");
    const { shortUrl, pwd } = parseShareUrl(shareUrl, flags.pwd || flags.p);
    const normTo = normalizeRemotePath(toDir);
    await mkdirp(tok, normTo);
    const out = await withMcpClient(tok, async (cli) => {
      let spwd = null;
      if (pwd) {
        const vr = await cli.callTool("file_sharelink_verify", { short_url: shortUrl, pwd });
        assertMcpToolOk(vr, "file_sharelink_verify");
        spwd = vr.parsed?.data?.spwd || vr.parsed?.spwd;
        if (!spwd) throw new Error(`提取码校验失败，未返回 spwd：${JSON.stringify(vr.parsed)}`);
      }
      let fsids;
      if (flags.fsids) {
        fsids = String(flags.fsids).split(",").map((s) => s.trim()).filter(Boolean);
      } else {
        const listArgs = { short_url: shortUrl, dir: "" };
        if (spwd) listArgs.spwd = spwd;
        const lr = await cli.callTool("file_sharelink_list", listArgs);
        assertMcpToolOk(lr, "file_sharelink_list");
        const list = lr.parsed?.data?.list || lr.parsed?.list || [];
        fsids = list.map((x) => String(x.fsid ?? x.fs_id));
      }
      if (fsids.length === 0) throw new Error("分享链接中未找到可转存的 fs_id");
      const tArgs = { short_url: shortUrl, fsid_list: JSON.stringify(fsids), to_path: normTo };
      if (spwd) tArgs.spwd = spwd;
      const tr = await cli.callTool("file_sharelink_transfer", tArgs);
      assertMcpToolOk(tr, "file_sharelink_transfer");
      const taskId = tr.parsed?.data?.task_id ?? tr.parsed?.task_id;
      if (flags.wait && taskId) {
        const deadline = Date.now() + 120_000;
        while (Date.now() < deadline) {
          await sleep(2000);
          const qr = await cli.callTool("file_sharelink_taskquery", { task_id: Number(taskId) });
          assertMcpToolOk(qr, "file_sharelink_taskquery");
          const qd = qr.parsed?.data || qr.parsed || {};
          if (qd.status === "success") {
            return { status: "success", task_id: taskId, to_path: normTo, desc: qd.desc, ...makeReturnLinks(normTo, { isdir: true }) };
          }
          if (qd.status === "fail") {
            throw new Error(`转存任务失败（task_id=${taskId}）：${JSON.stringify(qd)}`);
          }
        }
      }
      if (taskId) {
        return { status: "submitted", task_id: taskId, to_path: normTo, raw: tr.parsed, ...makeReturnLinks(normTo, { isdir: true }) };
      }
      const directList = tr.parsed?.data?.list || tr.parsed?.list;
      if (Array.isArray(directList) && directList.length > 0) {
        return { status: "success", task_id: null, to_path: normTo, list: directList, ...makeReturnLinks(normTo, { isdir: true }) };
      }
      throw new Error(`转存未返回 task_id 或成功清单：${JSON.stringify(tr.parsed)}`);
    });
    if (flags.json) outJson(out);
    else console.log(`转存状态：${out.status}（目标：${out.to_path}${out.task_id ? `，task_id=${out.task_id}` : ""}） ${out.return_markdown}`);
    return;
  }

  // ── mkdir / mv / cp / rename ────────────────────────────────────────────
  if (cmd === "mkdir") {
    if (!pos[0]) throw new Error("用法：node src/pan.mjs mkdir <网盘目录>");
    const res = await mkdirp(tok, pos[0]);
    if (flags.json) outJson(res);
    else console.log(`✅ 目录已就绪：${res.path}${res.existed ? "（已存在）" : ""} ${res.return_markdown}`);
    return;
  }

  if (cmd === "mv" || cmd === "cp") {
    const [from, destDir] = pos;
    if (!from || !destDir) throw new Error(`用法：node src/pan.mjs ${cmd} <源路径> <目标目录> [--newname <名>]`);
    const opera = cmd === "mv" ? "move" : "copy";
    const out = await moveOrCopyPath(tok, opera, {
      from,
      dest: destDir,
      newname: flags.newname || null,
      ondup: flags.ondup || "fail",
    });
    if (flags.json) outJson(out);
    else console.log(`✅ ${opera === "move" ? "移动" : "复制"}完成：${out.from} → ${out.to} ${out.return_markdown}`);
    return;
  }

  if (cmd === "rename") {
    const [target, newname] = pos;
    if (!target || !newname) throw new Error("用法：node src/pan.mjs rename <源路径> <新名称>");
    const out = await renamePath(tok, {
      path: target,
      newname,
      ondup: flags.ondup || "fail",
    });
    if (flags.json) outJson(out);
    else console.log(`✅ 重命名完成：${out.from} → ${out.to} ${out.return_markdown}`);
    return;
  }

  // ── memory backup / list / restore ──────────────────────────────────────
  if (cmd === "memory") {
    const sub = pos[0];
    const common = {
      dir: flags.dir || null,
      agent: flags.agent || null,
      remoteBase: flags.remote || "/AI-Agent-Memory",
      device: flags.device || null,
    };
    if (sub === "backup") {
      const res = await backupMemory(tok, common);
      if (flags.json) outJson(res);
      else console.log(`✅ 记忆备份完成（${res.file_count} 个文件）：${res.remote_dir} ${res.return_markdown}`);
      return;
    }
    if (sub === "list") {
      const res = await listMemoryBackups(tok, common);
      if (flags.json) outJson(res);
      else {
        console.log(`备份目录 ${res.remote_root}（共 ${res.backups.length} 份）：`);
        for (const b of res.backups) console.log(`  - ${b.backup_id}  ${fmtTime(b.mtime)}  ${b.return_markdown}`);
      }
      return;
    }
    if (sub === "restore") {
      const query = pos[1];
      if (!query) throw new Error("用法：node src/pan.mjs memory restore <日期或备份ID> [--dir <目录>] [--go]");
      const res = await restoreMemory(tok, query, { ...common, go: Boolean(flags.go) });
      if (flags.json) outJson(res);
      else if (res.dry_run) {
        console.log(`（干跑）将从 ${res.remote_dir} 恢复 ${res.file_count} 个文件到 ${res.target_workspace}；确认请加 --go`);
      } else {
        console.log(`✅ 已恢复 ${res.restored_count} 个文件到 ${res.target_workspace}（恢复前快照已存：${res.local_snapshot}）`);
      }
      return;
    }
    throw new Error("用法：node src/pan.mjs memory <backup|list|restore> [选项]");
  }

  throw new Error(`未知命令：${cmd}（运行 node src/pan.mjs --help 查看全部命令）`);
}

main().catch((err) => {
  if (process.argv.includes("--json")) {
    process.stdout.write(JSON.stringify({ code: 1, error: err.message, errno: err.errno ?? null }, null, 2) + "\n");
  } else {
    process.stderr.write(`[pan] 错误：${err.message}\n`);
  }
  process.exit(1);
});
