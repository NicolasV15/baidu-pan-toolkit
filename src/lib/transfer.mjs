/**
 * 全盘原生上传 / 下载 / 纯文本直读 / 分享转存直下引擎（零依赖，Node >= 18）
 *
 * 参考百度网盘官方开放平台协议与 baidu-drive-sdk-js：
 * - 上传：
 *   - <= 4MB：单步直传 d.pcs.baidu.com/rest/2.0/pcs/file?method=upload
 *   - >  4MB：4MB 低内存切片 MD5 → precreate（命中 return_type=2 直接秒传）→ superfile2 上传缺失片 → create
 *   - 支持单文件与递归目录，支持全盘任意路径，默认 ondup=fail 防静默覆盖
 * - 下载：
 *   - filemetas&dlink=1 取直链 → 携 access_token + User-Agent: pan.baidu.com 流式落盘
 *   - 先写 <local>.part 临时文件（支持 Range 断点续传），完整后再原子 rename 落盘
 *   - 支持单文件与递归目录，默认不覆盖已存在本地文件
 * - 纯文本直读：
 *   - 流式直读 .txt/.md/.json/.csv/.log/代码等文本文件，补齐官方 file_content_create 不支持纯文本的空白
 * - 分享链接直下：
 *   - 自动串联 verify → transfer → taskquery 轮询 → 原生流式下载到本地，支持全盘任意转存目录
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { makeReturnLinks } from "./auth-store.mjs";
import {
  PAN_API_BASE,
  PCS_DATA_BASE,
  PanApiError,
  joinRemotePath,
  listDir,
  mkdirp,
  normalizeRemotePath,
  panFetchJson,
  resolveTargetMeta,
} from "./openapi.mjs";
import { assertMcpToolOk, withMcpClient } from "./mcp-client.mjs";

export const SLICE_SIZE = 4 * 1024 * 1024; // 4 MiB（百度开放平台固定分片大小）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ondupToRtype(ondup) {
  if (ondup === "overwrite") return 3;
  if (ondup === "newcopy") return 1;
  return 0; // fail（部分接口 rtype=0 冲突报错）
}

async function computeFileHashes(localPath, fileSize) {
  const blockList = [];
  const fullHash = crypto.createHash("md5");
  let sliceMd5 = "";
  const fh = await fsp.open(localPath, "r");
  try {
    const buf = Buffer.allocUnsafe(Math.min(SLICE_SIZE, Math.max(fileSize, 1)));
    let offset = 0;
    let partIndex = 0;
    while (offset < fileSize) {
      const toRead = Math.min(SLICE_SIZE, fileSize - offset);
      const { bytesRead } = await fh.read(buf, 0, toRead, offset);
      if (bytesRead <= 0) break;
      const chunk = buf.subarray(0, bytesRead);
      fullHash.update(chunk);
      const partMd5 = crypto.createHash("md5").update(chunk).digest("hex");
      blockList.push(partMd5);
      if (partIndex === 0) {
        const first256k = chunk.subarray(0, Math.min(256 * 1024, bytesRead));
        sliceMd5 = crypto.createHash("md5").update(first256k).digest("hex");
      }
      offset += bytesRead;
      partIndex++;
    }
    if (fileSize === 0) {
      const emptyMd5 = crypto.createHash("md5").update(Buffer.alloc(0)).digest("hex");
      blockList.push(emptyMd5);
      sliceMd5 = emptyMd5;
    }
  } finally {
    await fh.close();
  }
  return { blockList, contentMd5: fullHash.digest("hex"), sliceMd5 };
}

async function readChunk(localPath, partseq, fileSize) {
  const offset = partseq * SLICE_SIZE;
  const toRead = Math.min(SLICE_SIZE, fileSize - offset);
  const fh = await fsp.open(localPath, "r");
  try {
    const buf = Buffer.allocUnsafe(toRead);
    const { bytesRead } = await fh.read(buf, 0, toRead, offset);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/**
 * 上传单个本地文件到全盘任意路径
 */
export async function uploadFile(
  tok,
  localPath,
  remotePath,
  {
    ondup = "fail",
    forceSlice = false,
    onProgress = null,
    apiBase = PAN_API_BASE,
    dataBase = PCS_DATA_BASE,
  } = {}
) {
  const absLocal = path.resolve(localPath);
  const st = await fsp.stat(absLocal);
  if (!st.isFile()) throw new Error(`待上传路径不是普通文件：${absLocal}`);
  const normRemote = normalizeRemotePath(remotePath);
  const fileSize = st.size;

  // 1) <= 4MB 单步上传（非强制分片时）
  if (!forceSlice && fileSize <= SLICE_SIZE) {
    const u = new URL(`${dataBase}/rest/2.0/pcs/file`);
    u.searchParams.set("method", "upload");
    u.searchParams.set("access_token", tok);
    u.searchParams.set("path", normRemote);
    u.searchParams.set("ondup", ondup === "overwrite" ? "overwrite" : ondup === "newcopy" ? "newcopy" : "fail");

    const fileBuf = await fsp.readFile(absLocal);
    const form = new FormData();
    form.append("file", new Blob([fileBuf]), path.basename(normRemote));

    const { data } = await panFetchJson(u.toString(), {
      method: "POST",
      body: form,
      timeoutMs: 120_000,
    });
    if (data.errno !== undefined && data.errno !== 0) {
      throw new PanApiError(`单步上传失败（${normRemote}）errno=${data.errno} ${data.error_msg || data.errmsg || ""}`, {
        errno: data.errno,
        raw: data,
      });
    }
    if (data.error_code && data.error_code !== 0) {
      throw new PanApiError(`单步上传失败（${normRemote}）error_code=${data.error_code} ${data.error_msg || ""}`, {
        errno: data.error_code,
        raw: data,
      });
    }
    if (onProgress) onProgress({ loaded: fileSize, total: fileSize, ratio: 1, stage: "single" });
    const savedPath = data.path || normRemote;
    return {
      via: "single",
      fs_id: data.fs_id ?? null,
      path: savedPath,
      saved_path: savedPath,
      size: data.size ?? fileSize,
      ...makeReturnLinks(savedPath, { isdir: false }),
    };
  }

  // 2) > 4MB 三步分片上传（含秒传）
  const { blockList, contentMd5, sliceMd5 } = await computeFileHashes(absLocal, fileSize);
  const rtype = ondupToRtype(ondup);

  const preUrl = `${apiBase}/rest/2.0/xpan/file?method=precreate&access_token=${encodeURIComponent(tok)}`;
  const preBody = new URLSearchParams({
    path: normRemote,
    size: String(fileSize),
    isdir: "0",
    autoinit: "1",
    rtype: String(rtype),
    block_list: JSON.stringify(blockList),
    "content-md5": contentMd5,
    "slice-md5": sliceMd5,
  });
  const { data: pre } = await panFetchJson(preUrl, { method: "POST", body: preBody, timeoutMs: 60_000 });
  if (pre.errno !== 0) {
    throw new PanApiError(`预上传 precreate 失败（${normRemote}）errno=${pre.errno} ${pre.errmsg || ""}`, {
      errno: pre.errno,
      raw: pre,
    });
  }

  // 秒传命中
  if (pre.return_type === 2) {
    if (onProgress) onProgress({ loaded: fileSize, total: fileSize, ratio: 1, stage: "rapid" });
    const savedPath = pre.info?.path || normRemote;
    return {
      via: "rapid",
      fs_id: pre.info?.fs_id ?? null,
      path: savedPath,
      saved_path: savedPath,
      size: fileSize,
      ...makeReturnLinks(savedPath, { isdir: false }),
    };
  }

  const uploadid = pre.uploadid;
  if (!uploadid) throw new Error(`precreate 未返回 uploadid：${JSON.stringify(pre)}`);

  const needed = Array.isArray(pre.block_list) ? pre.block_list : blockList.map((_, i) => i);
  const cloudMd5s = [...blockList];
  let uploadedBytes = (blockList.length - needed.length) * SLICE_SIZE;

  for (const partseq of needed) {
    const chunk = await readChunk(absLocal, partseq, fileSize);
    const upUrl = new URL(`${dataBase}/rest/2.0/pcs/superfile2`);
    upUrl.searchParams.set("method", "upload");
    upUrl.searchParams.set("access_token", tok);
    upUrl.searchParams.set("type", "tmpfile");
    upUrl.searchParams.set("path", normRemote);
    upUrl.searchParams.set("uploadid", uploadid);
    upUrl.searchParams.set("partseq", String(partseq));

    const form = new FormData();
    form.append("file", new Blob([chunk]), `part-${partseq}`);

    const { data: partRes } = await panFetchJson(upUrl.toString(), {
      method: "POST",
      body: form,
      timeoutMs: 180_000,
    });
    if (!partRes.md5) {
      throw new PanApiError(
        `分片 ${partseq} 上传失败 errno=${partRes.error_code ?? partRes.errno} ${partRes.error_msg || partRes.errmsg || ""}`,
        { errno: partRes.error_code ?? partRes.errno, raw: partRes }
      );
    }
    cloudMd5s[partseq] = partRes.md5;
    uploadedBytes = Math.min(fileSize, uploadedBytes + chunk.length);
    if (onProgress) {
      onProgress({ loaded: uploadedBytes, total: fileSize, ratio: fileSize ? uploadedBytes / fileSize : 1, stage: "slice" });
    }
  }

  const createUrl = `${apiBase}/rest/2.0/xpan/file?method=create&access_token=${encodeURIComponent(tok)}`;
  const createBody = new URLSearchParams({
    path: normRemote,
    size: String(fileSize),
    isdir: "0",
    uploadid,
    rtype: String(rtype),
    block_list: JSON.stringify(cloudMd5s),
  });
  const { data: created } = await panFetchJson(createUrl, { method: "POST", body: createBody, timeoutMs: 60_000 });
  if (created.errno !== 0) {
    throw new PanApiError(`创建合并文件失败（${normRemote}）errno=${created.errno} ${created.errmsg || ""}`, {
      errno: created.errno,
      raw: created,
    });
  }
  const savedPath = created.path || normRemote;
  return {
    via: "slice",
    fs_id: created.fs_id ?? null,
    path: savedPath,
    saved_path: savedPath,
    size: created.size ?? fileSize,
    ...makeReturnLinks(savedPath, { isdir: false }),
  };
}

/**
 * 上传本地文件或整个目录（自动判断）
 */
export async function uploadPath(tok, localPath, remoteTarget, opts = {}) {
  const absLocal = path.resolve(localPath);
  const st = await fsp.stat(absLocal);
  const normTarget = normalizeRemotePath(remoteTarget);

  if (st.isFile()) {
    const finalRemote = String(remoteTarget).endsWith("/")
      ? joinRemotePath(normTarget, path.basename(absLocal))
      : normTarget;
    return uploadFile(tok, absLocal, finalRemote, opts);
  }

  if (!st.isDirectory()) {
    throw new Error(`不支持上传该类型路径：${absLocal}`);
  }

  await mkdirp(tok, normTarget, { apiBase: opts.apiBase || PAN_API_BASE });
  const results = [];
  const walk = async (curLocal, curRemote) => {
    const entries = await fsp.readdir(curLocal, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name === ".DS_Store") continue;
      const childLocal = path.join(curLocal, ent.name);
      const childRemote = joinRemotePath(curRemote, ent.name);
      if (ent.isDirectory()) {
        await mkdirp(tok, childRemote, { apiBase: opts.apiBase || PAN_API_BASE });
        await walk(childLocal, childRemote);
      } else if (ent.isFile()) {
        const res = await uploadFile(tok, childLocal, childRemote, opts);
        results.push(res);
      }
    }
  };
  await walk(absLocal, normTarget);
  return {
    isdir: true,
    saved_path: normTarget,
    file_count: results.length,
    total_bytes: results.reduce((s, x) => s + (x.size || 0), 0),
    files: results,
    ...makeReturnLinks(normTarget, { isdir: true }),
  };
}

/**
 * 下载单个云端文件到本地（.part 临时文件原子替换 + Range 断点续传）
 */
export async function downloadFile(
  tok,
  remotePathOrFsid,
  localDest,
  { overwrite = false, resume = true, onProgress = null, apiBase = PAN_API_BASE } = {}
) {
  const meta = await resolveTargetMeta(tok, remotePathOrFsid, { dlink: true, apiBase });
  if (meta.isdir) {
    throw new Error(`远端路径是目录，请使用 downloadPath：${meta.path}`);
  }
  if (!meta.dlink) {
    throw new Error(`未获取到下载直链 dlink（可能无权限或路径无效）：${meta.path}`);
  }

  let absLocal = path.resolve(localDest);
  if (fs.existsSync(absLocal) && fs.statSync(absLocal).isDirectory()) {
    absLocal = path.join(absLocal, meta.name || path.basename(meta.path));
  }
  if (fs.existsSync(absLocal) && !overwrite) {
    throw new Error(`本地已存在同名文件（为防覆盖已阻止，确认覆盖请加 --overwrite）：${absLocal}`);
  }
  await fsp.mkdir(path.dirname(absLocal), { recursive: true });

  const partTag = meta.fs_id ? `.${meta.fs_id}.part` : ".part";
  const partPath = `${absLocal}${partTag}`;
  const partMetaPath = `${partPath}.meta.json`;
  const expectedSource = {
    fs_id: meta.fs_id ?? null,
    path: meta.path,
    size: meta.size || 0,
    md5: meta.md5 || "",
  };

  let existingSize = 0;
  let partMatchesSource = false;
  if (fs.existsSync(partMetaPath)) {
    try {
      const savedMeta = JSON.parse(await fsp.readFile(partMetaPath, "utf8"));
      partMatchesSource =
        savedMeta &&
        savedMeta.fs_id === expectedSource.fs_id &&
        savedMeta.path === expectedSource.path &&
        savedMeta.size === expectedSource.size &&
        (!expectedSource.md5 || savedMeta.md5 === expectedSource.md5);
    } catch {
      partMatchesSource = false;
    }
  }

  if (resume && fs.existsSync(partPath) && partMatchesSource) {
    const pst = await fsp.stat(partPath);
    if (pst.isFile() && pst.size > 0 && (!meta.size || pst.size < meta.size)) {
      existingSize = pst.size;
    } else if (meta.size && pst.size === meta.size) {
      let md5Ok = true;
      if (/^[0-9a-f]{32}$/i.test(meta.md5 || "")) {
        const { contentMd5 } = await computeFileHashes(partPath, pst.size);
        md5Ok = contentMd5.toLowerCase() === meta.md5.toLowerCase();
      }
      if (md5Ok) {
        await fsp.rename(partPath, absLocal);
        await fsp.rm(partMetaPath, { force: true });
        return {
          local: absLocal,
          remote: meta.path,
          fs_id: meta.fs_id,
          size: meta.size,
          resumed: true,
          ...makeReturnLinks(meta.path, { isdir: false }),
        };
      }
      await fsp.rm(partPath, { force: true });
      await fsp.rm(partMetaPath, { force: true });
    } else {
      await fsp.rm(partPath, { force: true });
      await fsp.rm(partMetaPath, { force: true });
    }
  } else if (fs.existsSync(partPath)) {
    if (partMatchesSource || !resume) {
      await fsp.rm(partPath, { force: true });
      await fsp.rm(partMetaPath, { force: true });
    } else if (fs.existsSync(partMetaPath)) {
      // 由本工具生成的旧来源临时文件，安全重建
      await fsp.rm(partPath, { force: true });
      await fsp.rm(partMetaPath, { force: true });
    } else {
      throw new Error(`发现未绑定来源的既有临时文件，为防误删已阻止覆盖：${partPath}`);
    }
  }
  await fsp.writeFile(partMetaPath, JSON.stringify(expectedSource), "utf8");

  const downloadUrl =
    meta.dlink + (meta.dlink.includes("?") ? "&" : "?") + `access_token=${encodeURIComponent(tok)}`;
  const headers = { "User-Agent": "pan.baidu.com" };
  if (existingSize > 0) headers.Range = `bytes=${existingSize}-`;

  const res = await fetch(downloadUrl, { headers, redirect: "follow" });
  if (res.status === 416) {
    await fsp.rm(partPath, { force: true });
    await fsp.rm(partMetaPath, { force: true });
    throw new Error(`断点续传范围失效（HTTP 416），已清理临时文件，请重试：${meta.path}`);
  }
  if (!res.ok && res.status !== 206) {
    const errText = await res.text().catch(() => "");
    throw new PanApiError(`下载失败 HTTP ${res.status} ${errText.slice(0, 200)}`, {
      status: res.status,
      isAuth: res.status === 401 || res.status === 403,
    });
  }
  if (!res.body) throw new Error("下载响应没有可读流");

  const appendMode = res.status === 206 && existingSize > 0;
  let loaded = appendMode ? existingSize : 0;
  const total = meta.size || Number(res.headers.get("content-length")) + loaded || 0;

  const ws = fs.createWriteStream(partPath, { flags: appendMode ? "a" : "w" });
  const nodeReadable = Readable.fromWeb(res.body);
  if (onProgress) {
    nodeReadable.on("data", (chunk) => {
      loaded += chunk.length;
      onProgress({ loaded, total, ratio: total ? Math.min(1, loaded / total) : 0 });
    });
  }
  await pipeline(nodeReadable, ws);
  await fsp.rename(partPath, absLocal);
  await fsp.rm(partMetaPath, { force: true });

  const finalStat = await fsp.stat(absLocal);
  return {
    local: absLocal,
    remote: meta.path,
    fs_id: meta.fs_id,
    size: finalStat.size,
    resumed: appendMode,
    ...makeReturnLinks(meta.path, { isdir: false }),
  };
}

/**
 * 下载云端文件或整个目录到本地
 */
export async function downloadPath(tok, remotePathOrFsid, localDest, opts = {}) {
  const apiBase = opts.apiBase || PAN_API_BASE;
  const meta = await resolveTargetMeta(tok, remotePathOrFsid, { dlink: false, apiBase });
  if (!meta.isdir) {
    return downloadFile(tok, meta.fs_id || meta.path, localDest, opts);
  }

  const rootLocal = path.resolve(localDest);
  await fsp.mkdir(rootLocal, { recursive: true });
  const downloaded = [];

  const walk = async (curRemote, curLocal) => {
    let start = 0;
    while (true) {
      const items = await listDir(tok, curRemote, { start, limit: 1000, apiBase });
      for (const it of items) {
        const dest = path.join(curLocal, it.name);
        if (it.isdir) {
          await fsp.mkdir(dest, { recursive: true });
          await walk(it.path, dest);
        } else {
          const r = await downloadFile(tok, it.fs_id, dest, opts);
          downloaded.push(r);
        }
      }
      if (items.length < 1000) break;
      start += items.length;
    }
  };
  await walk(meta.path, rootLocal);

  return {
    isdir: true,
    local: rootLocal,
    remote: meta.path,
    file_count: downloaded.length,
    total_bytes: downloaded.reduce((s, x) => s + (x.size || 0), 0),
    files: downloaded,
    ...makeReturnLinks(meta.path, { isdir: true }),
  };
}

/**
 * 流式直读网盘纯文本文件内容（.txt / .md / .json / .csv / .log / 代码等），
 * 补齐官方 file_content_create 不支持纯文本的空白。
 */
export async function readTextFile(
  tok,
  remotePathOrFsid,
  { maxBytes = 2 * 1024 * 1024, apiBase = PAN_API_BASE } = {}
) {
  const meta = await resolveTargetMeta(tok, remotePathOrFsid, { dlink: true, apiBase });
  if (meta.isdir) throw new Error(`目标是目录，无法读取文本正文：${meta.path}`);
  if (!meta.dlink) throw new Error(`未获取到直链 dlink：${meta.path}`);

  const url = meta.dlink + (meta.dlink.includes("?") ? "&" : "?") + `access_token=${encodeURIComponent(tok)}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "pan.baidu.com",
      Range: `bytes=0-${maxBytes - 1}`,
    },
    redirect: "follow",
  });
  if (!res.ok && res.status !== 206) {
    throw new PanApiError(`读取纯文本失败 HTTP ${res.status}`, { status: res.status });
  }
  const chunks = [];
  let totalRead = 0;
  let truncated = false;
  if (res.body) {
    for await (const chunk of res.body) {
      const buf = Buffer.from(chunk);
      if (totalRead + buf.length > maxBytes) {
        chunks.push(buf.subarray(0, maxBytes - totalRead));
        totalRead = maxBytes;
        truncated = true;
        break;
      }
      chunks.push(buf);
      totalRead += buf.length;
    }
  }
  if (meta.size > maxBytes) truncated = true;
  const content = Buffer.concat(chunks).toString("utf8");
  return {
    path: meta.path,
    name: meta.name,
    size: meta.size,
    char_count: content.length,
    truncated,
    content,
    ...makeReturnLinks(meta.path, { isdir: false }),
  };
}

/** 解析百度网盘分享链接，提取 22 位 short_url（去掉首位 1）与内置 ?pwd= */
export function parseShareUrl(shareUrl, explicitPwd = null) {
  const raw = String(shareUrl || "").trim();
  const m = /pan\.baidu\.com\/s\/1([A-Za-z0-9_-]{6,})/i.exec(raw);
  if (!m) {
    throw new Error(`无法解析百度网盘分享链接（应形如 https://pan.baidu.com/s/1xxxx）：${shareUrl}`);
  }
  let pwd = explicitPwd ? String(explicitPwd).trim() : null;
  if (!pwd) {
    try {
      const u = new URL(raw);
      const qpwd = u.searchParams.get("pwd");
      if (qpwd) pwd = qpwd.trim();
    } catch {}
  }
  return { shortUrl: m[1], pwd };
}

/**
 * 分享链接转存并下载到本地（突破 /apps/bdpan/ 限制，可转存到全盘任意目录）
 */
export async function sharelinkDownload(
  tok,
  shareUrl,
  localDir,
  {
    pwd = null,
    transferDir = null,
    overwrite = false,
    pollIntervalMs = 2000,
    maxWaitMs = 120_000,
    sseUrl,
    apiBase = PAN_API_BASE,
  } = {}
) {
  const { shortUrl, pwd: resolvedPwd } = parseShareUrl(shareUrl, pwd);
  const today = new Date().toISOString().slice(0, 10);
  const targetRemoteDir = normalizeRemotePath(transferDir || `/分享转存/${today}`);
  await mkdirp(tok, targetRemoteDir, { apiBase });

  const transferred = await withMcpClient(
    tok,
    async (cli) => {
      let spwd = null;
      if (resolvedPwd) {
        const vr = await cli.callTool("file_sharelink_verify", { short_url: shortUrl, pwd: resolvedPwd });
        assertMcpToolOk(vr, "file_sharelink_verify");
        spwd = vr.parsed?.data?.spwd || vr.parsed?.spwd;
        if (!spwd) {
          throw new Error(`分享提取码校验失败：${JSON.stringify(vr.parsed)}`);
        }
      }
      const listArgs = { short_url: shortUrl, dir: "" };
      if (spwd) listArgs.spwd = spwd;
      const lr = await cli.callTool("file_sharelink_list", listArgs);
      assertMcpToolOk(lr, "file_sharelink_list");
      const items = lr.parsed?.data?.list || lr.parsed?.list || [];
      if (items.length === 0) {
        throw new Error(`分享链接内未找到可转存文件：${JSON.stringify(lr.parsed)}`);
      }
      const fsidList = JSON.stringify(items.map((x) => String(x.fsid ?? x.fs_id)));
      const transferArgs = {
        short_url: shortUrl,
        fsid_list: fsidList,
        to_path: targetRemoteDir,
      };
      if (spwd) transferArgs.spwd = spwd;

      const tr = await cli.callTool("file_sharelink_transfer", transferArgs);
      assertMcpToolOk(tr, "file_sharelink_transfer");
      const taskId = tr.parsed?.data?.task_id ?? tr.parsed?.task_id;
      if (!taskId) {
        // 部分场景直接同步返回列表
        const directList = tr.parsed?.data?.list || tr.parsed?.list;
        if (Array.isArray(directList) && directList.length > 0) {
          return { status: "success", list: directList, taskId: null };
        }
        throw new Error(`转存提交失败：${JSON.stringify(tr.parsed)}`);
      }

      const deadline = Date.now() + maxWaitMs;
      while (Date.now() < deadline) {
        const qr = await cli.callTool("file_sharelink_taskquery", { task_id: Number(taskId) });
        assertMcpToolOk(qr, "file_sharelink_taskquery");
        const qdata = qr.parsed?.data || qr.parsed || {};
        if (qdata.status === "success") {
          return { status: "success", list: qdata.desc?.list || [], taskId };
        }
        if (qdata.status === "fail") {
          throw new Error(`转存任务失败（task_id=${taskId}）：${JSON.stringify(qdata)}`);
        }
        await sleep(pollIntervalMs);
      }
      return { status: "submitted", list: [], taskId };
    },
    sseUrl ? { sseUrl } : {}
  );

  if (transferred.status !== "success") {
    return {
      status: "submitted",
      task_id: transferred.taskId,
      saved_path: targetRemoteDir,
      local: path.resolve(localDir),
      message: `转存任务仍在云端执行（task_id=${transferred.taskId}），尚未开始本地下载，请稍后查询任务状态`,
      ...makeReturnLinks(targetRemoteDir, { isdir: true }),
    };
  }

  const downloaded = [];
  const absLocalDir = path.resolve(localDir);
  await fsp.mkdir(absLocalDir, { recursive: true });
  for (const item of transferred.list) {
    const savedRemote = item.to || item.path;
    if (!savedRemote) continue;
    const dest = path.join(absLocalDir, path.basename(savedRemote));
    const r = await downloadPath(tok, savedRemote, dest, { overwrite, apiBase });
    downloaded.push(r);
  }

  return {
    status: "success",
    task_id: transferred.taskId,
    saved_path: targetRemoteDir,
    local: absLocalDir,
    downloaded_count: downloaded.length,
    downloaded,
    ...makeReturnLinks(targetRemoteDir, { isdir: true }),
  };
}
