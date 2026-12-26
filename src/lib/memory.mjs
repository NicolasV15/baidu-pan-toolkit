/**
 * 通用 Agent 记忆 / 工作区云端备份与防丢恢复引擎（零依赖，Node >= 18）
 *
 * 超越官方 bdpan memory-backup.sh：
 * - 自动兼容 OpenClaw / KimiClaw / MaxClaw / QClaw 标准记忆目录
 * - 同时支持通过 --dir 备份任意自定义工作区 / Antigravity 规则目录
 * - 云端路径支持全盘任意目录（默认 /AI-Agent-Memory/<agent>/<host>/<timestamp>/）
 * - 恢复前自动在本地创建 .backup-before-restore/<timestamp>/ 快照防丢
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { makeReturnLinks } from "./auth-store.mjs";
import { PAN_API_BASE, joinRemotePath, listDirAll, mkdirp, normalizeRemotePath } from "./openapi.mjs";
import { downloadFile, readTextFile, uploadFile } from "./transfer.mjs";

const MANIFEST_FILENAME = ".baidu-pan-manifest.json";

const CLAW_CORE_FILES = [
  "AGENTS.md",
  "SOUL.md",
  "USER.md",
  "IDENTITY.md",
  "TOOLS.md",
  "MEMORY.md",
  "HEARTBEAT.md",
];

const CLAW_CANDIDATES = [
  { agent: "openclaw", dirs: [path.join(os.homedir(), ".openclaw", "workspace")] },
  { agent: "kimiclaw", dirs: [path.join(os.homedir(), ".kimiclaw", "workspace")] },
  { agent: "maxclaw", dirs: [path.join(os.homedir(), ".maxclaw", "workspace")] },
  { agent: "qclaw", dirs: [path.join(os.homedir(), ".qclaw", "workspace")] },
];

export function detectMemoryWorkspace(explicitDir = null, explicitAgent = null) {
  if (explicitDir) {
    const abs = path.resolve(explicitDir);
    if (!fs.existsSync(abs)) throw new Error(`指定备份目录不存在：${abs}`);
    return {
      agent: explicitAgent || "custom",
      workspaceDir: abs,
      mode: "custom",
    };
  }
  for (const c of CLAW_CANDIDATES) {
    for (const d of c.dirs) {
      if (fs.existsSync(d)) {
        return { agent: explicitAgent || c.agent, workspaceDir: d, mode: "claw" };
      }
    }
  }
  return null;
}

async function collectFiles(workspaceDir, mode) {
  const out = [];
  if (mode === "claw") {
    for (const f of CLAW_CORE_FILES) {
      const full = path.join(workspaceDir, f);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        out.push({ rel: f, full });
      }
    }
    const memDir = path.join(workspaceDir, "memory");
    if (fs.existsSync(memDir) && fs.statSync(memDir).isDirectory()) {
      const entries = await fsp.readdir(memDir, { withFileTypes: true });
      for (const e of entries) {
        if (e.isFile() && e.name.endsWith(".md")) {
          out.push({ rel: `memory/${e.name}`, full: path.join(memDir, e.name) });
        }
      }
    }
    return out;
  }

  // custom 模式：递归收集普通文件（跳过 .git / node_modules / .backup-before-restore / .DS_Store 与本工具隔离元数据）
  const IGNORE = new Set([".git", "node_modules", ".backup-before-restore", ".DS_Store", MANIFEST_FILENAME]);
  const walk = async (cur, prefix) => {
    const entries = await fsp.readdir(cur, { withFileTypes: true });
    for (const e of entries) {
      if (IGNORE.has(e.name)) continue;
      const full = path.join(cur, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(full, rel);
      else if (e.isFile()) out.push({ rel, full });
    }
  };
  await walk(workspaceDir, "");
  return out;
}

function makeTimestampId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function resolveRemoteMemoryRoot({ remoteBase = "/AI-Agent-Memory", agent = "custom", device = null } = {}) {
  const host = (device || os.hostname() || "host").replace(/[^A-Za-z0-9._-]/g, "_");
  return normalizeRemotePath(`${remoteBase}/${agent}/${host}`);
}

export async function backupMemory(
  tok,
  { dir = null, agent = null, remoteBase = "/AI-Agent-Memory", device = null, apiBase = PAN_API_BASE, dataBase } = {}
) {
  const detected = detectMemoryWorkspace(dir, agent);
  if (!detected) {
    throw new Error(
      "未自动检测到 OpenClaw/KimiClaw/MaxClaw/QClaw 记忆目录。请通过 --dir <本地目录> 指定要备份的工作区目录。"
    );
  }
  const files = await collectFiles(detected.workspaceDir, detected.mode);
  if (files.length === 0) {
    throw new Error(`目录中未找到可备份的文件：${detected.workspaceDir}`);
  }

  const ts = makeTimestampId();
  const rootRemote = resolveRemoteMemoryRoot({ remoteBase, agent: detected.agent, device });
  const backupRemote = joinRemotePath(rootRemote, ts);
  await mkdirp(tok, backupRemote, { apiBase });

  const uploaded = [];
  for (const f of files) {
    const remoteFile = joinRemotePath(backupRemote, f.rel);
    const parentRemote = remoteFile.replace(/\/[^/]+$/, "");
    if (parentRemote !== backupRemote) await mkdirp(tok, parentRemote, { apiBase });
    const res = await uploadFile(tok, f.full, remoteFile, { ondup: "overwrite", apiBase, dataBase });
    uploaded.push({ rel: f.rel, size: res.size, remote: res.saved_path });
  }

  const manifest = {
    version: "1.1",
    created_at: new Date().toISOString(),
    backup_id: ts,
    agent: detected.agent,
    mode: detected.mode,
    host: device || os.hostname(),
    file_count: uploaded.length,
    files: uploaded.map((x) => ({ path: x.rel, size: x.size })),
  };
  const tmpManifest = path.join(os.tmpdir(), `baidu-pan-manifest-${process.pid}-${Date.now()}.json`);
  try {
    await fsp.writeFile(tmpManifest, JSON.stringify(manifest, null, 2), "utf8");
    await uploadFile(tok, tmpManifest, joinRemotePath(backupRemote, MANIFEST_FILENAME), {
      ondup: "overwrite",
      apiBase,
      dataBase,
    });
  } finally {
    await fsp.rm(tmpManifest, { force: true });
  }

  return {
    backup_id: ts,
    agent: detected.agent,
    workspace: detected.workspaceDir,
    remote_dir: backupRemote,
    file_count: uploaded.length,
    ...makeReturnLinks(backupRemote, { isdir: true }),
  };
}

export async function listMemoryBackups(
  tok,
  { dir = null, agent = null, remoteBase = "/AI-Agent-Memory", device = null, apiBase = PAN_API_BASE } = {}
) {
  const detected = detectMemoryWorkspace(dir, agent);
  const resolvedAgent = agent || detected?.agent || "custom";
  const rootRemote = resolveRemoteMemoryRoot({ remoteBase, agent: resolvedAgent, device });
  let items;
  try {
    items = await listDirAll(tok, rootRemote, { order: "time", desc: true, folderOnly: true, apiBase });
  } catch (err) {
    if (err.errno === -9) return { remote_root: rootRemote, backups: [] };
    throw err;
  }
  return {
    remote_root: rootRemote,
    backups: items.map((x) => ({
      backup_id: x.name,
      path: x.path,
      mtime: x.mtime,
      ...makeReturnLinks(x.path, { isdir: true }),
    })),
  };
}

export async function restoreMemory(
  tok,
  backupQuery,
  { dir = null, agent = null, remoteBase = "/AI-Agent-Memory", device = null, go = false, apiBase = PAN_API_BASE } = {}
) {
  const detected = detectMemoryWorkspace(dir, agent);
  if (!detected) {
    throw new Error("未检测到目标工作区，请通过 --dir <本地恢复目录> 指定恢复位置。");
  }
  const { backups, remote_root } = await listMemoryBackups(tok, {
    dir: detected.workspaceDir,
    agent: detected.agent,
    remoteBase,
    device,
    apiBase,
  });
  const matched = backups.find((b) => b.backup_id === backupQuery || b.backup_id.includes(backupQuery));
  if (!matched) {
    throw new Error(`在 ${remote_root} 中未找到匹配 "${backupQuery}" 的备份（共 ${backups.length} 条）`);
  }

  const remoteFiles = [];
  let manifestItem = null;
  let legacyManifestItem = null;
  const walkRemote = async (cur, prefix) => {
    const items = await listDirAll(tok, cur, { apiBase });
    for (const it of items) {
      if (!prefix && it.name === MANIFEST_FILENAME) {
        manifestItem = it;
        continue;
      }
      if (!prefix && it.name === "manifest.json") {
        legacyManifestItem = it;
      }
      const rel = prefix ? `${prefix}/${it.name}` : it.name;
      if (it.isdir) await walkRemote(it.path, rel);
      else remoteFiles.push({ rel, path: it.path, fs_id: it.fs_id, size: it.size });
    }
  };
  await walkRemote(matched.path, "");

  // 读取隔离清单（兼容旧版未隔离 manifest.json：仅当无新清单且内容匹配 backup_id 时才视为工具元数据）
  let manifestData = null;
  if (manifestItem) {
    try {
      const mRes = await readTextFile(tok, manifestItem.fs_id, { apiBase });
      manifestData = JSON.parse(mRes.content);
    } catch {}
  } else if (legacyManifestItem) {
    try {
      const mRes = await readTextFile(tok, legacyManifestItem.fs_id, { apiBase });
      const parsed = JSON.parse(mRes.content);
      if (parsed && parsed.backup_id === matched.backup_id && Array.isArray(parsed.files)) {
        manifestData = parsed;
        const idx = remoteFiles.findIndex((f) => f.rel === "manifest.json");
        if (idx >= 0) remoteFiles.splice(idx, 1);
      }
    } catch {}
  }

  let manifestMissing = [];
  if (manifestData && Array.isArray(manifestData.files)) {
    const foundSet = new Set(remoteFiles.map((f) => f.rel));
    manifestMissing = manifestData.files.map((x) => x.path).filter((p) => !foundSet.has(p));
    if (manifestMissing.length > 0 && go) {
      throw new Error(`备份清单校验失败，云端缺失 ${manifestMissing.length} 个文件：${manifestMissing.slice(0, 5).join(", ")}`);
    }
  }

  if (!go) {
    return {
      dry_run: true,
      backup_id: matched.backup_id,
      remote_dir: matched.path,
      target_workspace: detected.workspaceDir,
      file_count: remoteFiles.length,
      manifest_verified: Boolean(manifestData),
      manifest_missing: manifestMissing,
      files: remoteFiles.map((f) => f.rel),
      note: "干跑预览。确认恢复请加 --go（恢复前会自动在本地创建 .backup-before-restore 防丢快照）",
      ...makeReturnLinks(matched.path, { isdir: true }),
    };
  }

  // 恢复前本地防丢快照
  const snapDir = path.join(detected.workspaceDir, ".backup-before-restore", makeTimestampId());
  await fsp.mkdir(snapDir, { recursive: true });
  for (const rf of remoteFiles) {
    const curLocal = path.join(detected.workspaceDir, rf.rel);
    if (fs.existsSync(curLocal) && fs.statSync(curLocal).isFile()) {
      const snapDest = path.join(snapDir, rf.rel);
      await fsp.mkdir(path.dirname(snapDest), { recursive: true });
      await fsp.copyFile(curLocal, snapDest);
    }
  }

  const restored = [];
  for (const rf of remoteFiles) {
    const dest = path.join(detected.workspaceDir, rf.rel);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await downloadFile(tok, rf.fs_id, dest, { overwrite: true, resume: false, apiBase });
    restored.push(rf.rel);
  }

  return {
    dry_run: false,
    backup_id: matched.backup_id,
    remote_dir: matched.path,
    target_workspace: detected.workspaceDir,
    local_snapshot: snapDir,
    restored_count: restored.length,
    files: restored,
    ...makeReturnLinks(matched.path, { isdir: true }),
  };
}
