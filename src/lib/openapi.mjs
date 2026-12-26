/**
 * 百度网盘开放平台 REST 接口统一封装（零依赖，Node >= 18）
 *
 * 覆盖：uinfo / quota / list / search / meta / filemetas / create(mkdirp) / filemanager(move|copy|rename|delete)
 * 安全约束：
 *   - 统一 User-Agent: pan.baidu.com
 *   - 认证失败（-6/110/111/2003）立即抛出明确错误，绝不静默重试
 *   - 路径保护：硬拦截对 "/" 与 "/apps" 本身的移动/重命名/删除
 */

import path from "node:path";

import { AUTH_ERRNOS, makeReturnLinks } from "./auth-store.mjs";

export const PAN_API_BASE = "https://pan.baidu.com";
export const PCS_DATA_BASE = "https://d.pcs.baidu.com";

export const PROTECTED_ROOTS = new Set(["/", "/apps"]);

export class PanApiError extends Error {
  constructor(message, { errno = null, status = null, isAuth = false, raw = null } = {}) {
    super(message);
    this.name = "PanApiError";
    this.errno = errno;
    this.status = status;
    this.isAuth = isAuth;
    this.raw = raw;
  }
}

export function normalizeRemotePath(p) {
  let s = String(p || "").trim();
  if (!s) throw new Error("网盘路径不能为空");
  if (!s.startsWith("/")) s = "/" + s;
  s = s.replace(/\/{2,}/g, "/");
  if (s.length > 1) s = s.replace(/\/+$/, "");
  if (/(^|\/)\.\.(\/|$)/.test(s)) {
    throw new Error(`非法网盘路径（禁止包含 ..）：${p}`);
  }
  return s;
}

export function assertNotProtected(remotePath, { blockAppsSubtree = false } = {}) {
  const norm = normalizeRemotePath(remotePath);
  if (PROTECTED_ROOTS.has(norm)) {
    throw new Error(`受保护路径，禁止操作：${norm}`);
  }
  if (blockAppsSubtree && norm.startsWith("/apps/")) {
    throw new Error(`受保护系统目录，禁止移入回收站：${norm}`);
  }
  return norm;
}

export function joinRemotePath(dir, name) {
  const d = normalizeRemotePath(dir);
  const cleanName = String(name || "").replace(/^\/+|\/+$/g, "");
  if (!cleanName) return d;
  return d === "/" ? `/${cleanName}` : `${d}/${cleanName}`;
}

export async function panFetchJson(url, { method = "GET", body = null, headers = {}, timeoutMs = 60_000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      "User-Agent": "pan.baidu.com",
      Accept: "application/json",
      ...headers,
    },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new PanApiError(`HTTP ${res.status} 非 JSON 返回：${text.slice(0, 200)}`, {
      status: res.status,
      isAuth: res.status === 401 || res.status === 403,
      raw: text.slice(0, 400),
    });
  }
  const errno = json.errno ?? json.error_code ?? 0;
  if (AUTH_ERRNOS.has(errno) || res.status === 401 || res.status === 403) {
    throw new PanApiError(
      `认证失败（errno=${errno} ${json.errmsg || json.error_msg || json.show_msg || ""}）。请运行 node src/pan.mjs auth login 重新授权`,
      { errno, status: res.status, isAuth: true, raw: json }
    );
  }
  return { status: res.status, data: json };
}

export async function getUserInfo(tok, { apiBase = PAN_API_BASE } = {}) {
  const u = new URL(`${apiBase}/rest/2.0/xpan/nas`);
  u.searchParams.set("method", "uinfo");
  u.searchParams.set("access_token", tok);
  const { data } = await panFetchJson(u.toString(), { timeoutMs: 20_000 });
  if (data.errno !== 0 && data.errno !== undefined) {
    throw new PanApiError(`uinfo 失败 errno=${data.errno} ${data.errmsg || ""}`, { errno: data.errno, raw: data });
  }
  return data;
}

export async function getQuota(tok, { apiBase = PAN_API_BASE } = {}) {
  const u = new URL(`${apiBase}/api/quota`);
  u.searchParams.set("checkfree", "1");
  u.searchParams.set("checkexpire", "1");
  u.searchParams.set("access_token", tok);
  const { data } = await panFetchJson(u.toString(), { timeoutMs: 20_000 });
  if (data.errno !== 0 && data.errno !== undefined) {
    throw new PanApiError(`quota 失败 errno=${data.errno} ${data.errmsg || ""}`, { errno: data.errno, raw: data });
  }
  const total = Number(data.total) || 0;
  const used = Number(data.used) || 0;
  const remaining = Math.max(0, total - used);
  const usagePercent = total > 0 ? Number(((used / total) * 100).toFixed(2)) : 0;
  return {
    errno: 0,
    total,
    used,
    remaining,
    free: data.free ?? remaining,
    expire: Boolean(data.expire),
    usage_percent: usagePercent,
  };
}

export async function listDir(
  tok,
  dir = "/",
  { order = "name", desc = false, start = 0, limit = 1000, folderOnly = false, apiBase = PAN_API_BASE } = {}
) {
  const normDir = normalizeRemotePath(dir);
  const u = new URL(`${apiBase}/rest/2.0/xpan/file`);
  u.searchParams.set("method", "list");
  u.searchParams.set("access_token", tok);
  u.searchParams.set("dir", normDir);
  u.searchParams.set("order", order);
  u.searchParams.set("desc", desc ? "1" : "0");
  u.searchParams.set("start", String(start));
  u.searchParams.set("limit", String(limit));
  u.searchParams.set("web", "1");
  if (folderOnly) u.searchParams.set("folder", "1");

  const { data } = await panFetchJson(u.toString());
  if (data.errno !== 0 && data.errno !== undefined) {
    throw new PanApiError(`列目录失败（${normDir}）errno=${data.errno} ${data.errmsg || ""}`, {
      errno: data.errno,
      raw: data,
    });
  }
  return (data.list || []).map((item) => ({
    fs_id: item.fs_id,
    path: item.path,
    name: item.server_filename,
    isdir: item.isdir === 1,
    size: Number(item.size) || 0,
    category: item.category ?? null,
    mtime: item.server_mtime ?? null,
    md5: item.md5 || "",
    ...makeReturnLinks(item.path, { isdir: item.isdir === 1 }),
  }));
}

export async function listDirAll(
  tok,
  dir = "/",
  { order = "name", desc = false, folderOnly = false, pageSize = 1000, apiBase = PAN_API_BASE } = {}
) {
  const all = [];
  let start = 0;
  while (true) {
    const items = await listDir(tok, dir, { order, desc, start, limit: pageSize, folderOnly, apiBase });
    all.push(...items);
    if (items.length < pageSize) break;
    start += items.length;
  }
  return all;
}

export async function searchFiles(
  tok,
  key,
  { dir = "/", recursion = true, category = null, page = 1, num = 500, apiBase = PAN_API_BASE } = {}
) {
  const normDir = normalizeRemotePath(dir);
  const u = new URL(`${apiBase}/rest/2.0/xpan/file`);
  u.searchParams.set("method", "search");
  u.searchParams.set("access_token", tok);
  u.searchParams.set("key", String(key));
  u.searchParams.set("dir", normDir);
  if (recursion) u.searchParams.set("recursion", "1");
  if (category) u.searchParams.set("category", String(category));
  u.searchParams.set("page", String(page));
  u.searchParams.set("num", String(num));
  u.searchParams.set("web", "1");

  const { data } = await panFetchJson(u.toString());
  if (data.errno !== 0 && data.errno !== undefined) {
    throw new PanApiError(`搜索失败 errno=${data.errno} ${data.errmsg || ""}`, { errno: data.errno, raw: data });
  }
  return {
    has_more: Boolean(data.has_more),
    items: (data.list || []).map((item) => ({
      fs_id: item.fs_id,
      path: item.path,
      name: item.server_filename,
      isdir: item.isdir === 1,
      size: Number(item.size) || 0,
      category: item.category ?? null,
      mtime: item.server_mtime ?? null,
      ...makeReturnLinks(item.path, { isdir: item.isdir === 1 }),
    })),
  };
}

export async function getFileMetasByIds(
  tok,
  fsids,
  { dlink = false, thumb = false, extra = false, apiBase = PAN_API_BASE } = {}
) {
  const nums = fsids.map((id) => Number(id)).filter((n) => Number.isFinite(n));
  if (nums.length === 0) return [];
  const u = new URL(`${apiBase}/rest/2.0/xpan/multimedia`);
  u.searchParams.set("method", "filemetas");
  u.searchParams.set("access_token", tok);
  u.searchParams.set("fsids", JSON.stringify(nums));
  u.searchParams.set("dlink", dlink ? "1" : "0");
  if (thumb) u.searchParams.set("thumb", "1");
  if (extra) u.searchParams.set("extra", "1");

  const { data } = await panFetchJson(u.toString());
  if (data.errno !== 0 && data.errno !== undefined) {
    throw new PanApiError(`filemetas 失败 errno=${data.errno} ${data.errmsg || ""}`, { errno: data.errno, raw: data });
  }
  return (data.list || []).map((it) => {
    let decodedPath = it.path || "";
    try {
      decodedPath = decodeURIComponent(decodedPath);
    } catch {}
    let decodedName = it.filename || "";
    try {
      decodedName = decodeURIComponent(decodedName);
    } catch {}
    return {
      errno: it.errno ?? 0,
      fs_id: it.fs_id,
      path: decodedPath,
      name: decodedName,
      isdir: it.isdir === 1,
      size: Number(it.size) || 0,
      category: it.category ?? null,
      md5: it.md5 || "",
      dlink: it.dlink || null,
      mtime: it.server_mtime ?? null,
      ...makeReturnLinks(decodedPath, { isdir: it.isdir === 1 }),
    };
  });
}

/**
 * 通过网盘路径或纯数字 fs_id 解析出文件/目录元信息（含可选 dlink）。
 * 注意：method=meta 仅对文件有效（查目录会返 400/31301），所以目录通过列父目录精确定位。
 */
export async function resolveTargetMeta(tok, pathOrFsid, { dlink = false, apiBase = PAN_API_BASE } = {}) {
  const raw = String(pathOrFsid || "").trim();
  if (!raw) throw new Error("必须提供网盘路径或 fs_id");

  if (/^\d{5,}$/.test(raw)) {
    const metas = await getFileMetasByIds(tok, [Number(raw)], { dlink, apiBase });
    const item = metas[0];
    if (!item || (item.errno && item.errno !== 0)) {
      throw new PanApiError(`未找到 fs_id=${raw} 对应的网盘文件`, { errno: item?.errno ?? -9 });
    }
    return item;
  }

  const norm = normalizeRemotePath(raw);
  if (norm === "/") {
    return {
      fs_id: 0,
      path: "/",
      name: "/",
      isdir: true,
      size: 0,
      dlink: null,
      ...makeReturnLinks("/", { isdir: true }),
    };
  }

  // 先列父目录找精确项（同时支持文件和目录，还能直接拿到 fs_id）
  const parent = norm.replace(/\/[^/]+$/, "") || "/";
  const base = norm.split("/").pop();
  let start = 0;
  let found = null;
  while (true) {
    const items = await listDir(tok, parent, { start, limit: 1000, apiBase });
    found = items.find((x) => x.path === norm || x.name === base);
    if (found || items.length < 1000) break;
    start += items.length;
  }

  if (!found) {
    throw new PanApiError(`网盘路径不存在：${norm}`, { errno: -9 });
  }
  if (dlink && !found.isdir) {
    const metas = await getFileMetasByIds(tok, [found.fs_id], { dlink: true, apiBase });
    if (metas[0]) return metas[0];
  }
  return found;
}

/** 创建单级目录（rtype=0 绝不生成 名字_时间戳 空壳，-8/31061 视为已存在成功） */
export async function createDir(tok, dir, { apiBase = PAN_API_BASE } = {}) {
  const norm = normalizeRemotePath(dir);
  if (norm === "/") return { errno: 0, path: "/", existed: true, ...makeReturnLinks("/", { isdir: true }) };
  const u = `${apiBase}/rest/2.0/xpan/file?method=create&access_token=${encodeURIComponent(tok)}`;
  const body = new URLSearchParams({ path: norm, isdir: "1", rtype: "0" });
  const { data } = await panFetchJson(u, { method: "POST", body });
  const existed = data.errno === -8 || data.errno === 31061;
  if (data.errno !== 0 && !existed) {
    throw new PanApiError(`创建目录失败（${norm}）errno=${data.errno} ${data.errmsg || data.show_msg || ""}`, {
      errno: data.errno,
      raw: data,
    });
  }
  return {
    errno: 0,
    path: data.path || norm,
    fs_id: data.fs_id ?? null,
    existed,
    ...makeReturnLinks(data.path || norm, { isdir: true }),
  };
}

/** 多级递归幂等建目录 */
export async function mkdirp(tok, dir, { apiBase = PAN_API_BASE } = {}) {
  const norm = normalizeRemotePath(dir);
  if (norm === "/") return { errno: 0, path: "/", existed: true, ...makeReturnLinks("/", { isdir: true }) };
  const parts = norm.split("/").filter(Boolean);
  let cur = "";
  let last = null;
  for (const part of parts) {
    cur += "/" + part;
    last = await createDir(tok, cur, { apiBase });
  }
  return last;
}

/**
 * 统一文件管理：opera = move | copy | rename | delete
 * 默认 async=0（同步拿到逐项 info[].errno），ondup=fail（不静默改名）
 */
export async function fileManager(
  tok,
  opera,
  filelist,
  { sync = true, ondup = "fail", apiBase = PAN_API_BASE } = {}
) {
  if (!["move", "copy", "rename", "delete"].includes(opera)) {
    throw new Error(`不支持的 filemanager 操作：${opera}`);
  }
  for (const item of filelist) {
    const p = typeof item === "string" ? item : item?.path;
    if (opera === "delete") {
      assertNotProtected(p, { blockAppsSubtree: true });
    } else {
      assertNotProtected(p, { blockAppsSubtree: false });
    }
  }

  const u = `${apiBase}/rest/2.0/xpan/file?method=filemanager&access_token=${encodeURIComponent(tok)}&opera=${encodeURIComponent(opera)}`;
  const params = new URLSearchParams({
    async: sync ? "0" : "1",
    filelist: JSON.stringify(filelist),
  });
  if (opera !== "delete") params.set("ondup", ondup);

  const { data } = await panFetchJson(u, { method: "POST", body: params, timeoutMs: 120_000 });
  const infos = Array.isArray(data.info) ? data.info : [];
  const failed = infos.filter((it) => it && it.errno !== 0);
  if (data.errno !== 0 && failed.length === 0) {
    throw new PanApiError(`filemanager(${opera}) 失败 errno=${data.errno} ${data.errmsg || data.show_msg || ""}`, {
      errno: data.errno,
      raw: data,
    });
  }
  if (failed.length > 0) {
    const summary = failed.map((f) => `${f.path}(errno=${f.errno})`).join(", ");
    throw new PanApiError(`filemanager(${opera}) 部分或全部失败：${summary}`, {
      errno: failed[0].errno,
      raw: data,
    });
  }
  return data;
}

/** 共享同步移动/复制单条路径封装（供 pan.mjs 与 bridge.mjs 共用） */
export async function moveOrCopyPath(
  tok,
  opera,
  { from, dest, newname = null, ondup = "fail", apiBase = PAN_API_BASE } = {}
) {
  if (opera !== "move" && opera !== "copy") {
    throw new Error(`不支持的操作：${opera}`);
  }
  const normFrom = normalizeRemotePath(from);
  const normDest = normalizeRemotePath(dest);
  const finalName = newname || path.posix.basename(normFrom);
  if (String(finalName).includes("/")) {
    throw new Error("newname 不能包含斜杠 /");
  }
  await mkdirp(tok, normDest, { apiBase });
  await fileManager(tok, opera, [{ path: normFrom, dest: normDest, newname: finalName }], {
    sync: true,
    ondup: ondup || "fail",
    apiBase,
  });
  const to = joinRemotePath(normDest, finalName);
  return { ok: true, opera, from: normFrom, to, ...makeReturnLinks(to, { isdir: false }) };
}

/** 共享同步重命名单条路径封装（供 pan.mjs 与 bridge.mjs 共用） */
export async function renamePath(
  tok,
  { path: targetPath, newname, ondup = "fail", apiBase = PAN_API_BASE } = {}
) {
  if (!targetPath || !newname) throw new Error("缺少必填参数 path 和 newname");
  if (String(newname).includes("/")) throw new Error("newname 不能包含斜杠 /（移动请用 move）");
  const norm = normalizeRemotePath(targetPath);
  await fileManager(tok, "rename", [{ path: norm, newname: String(newname) }], {
    sync: true,
    ondup: ondup || "fail",
    apiBase,
  });
  const parent = norm.replace(/\/[^/]+$/, "") || "/";
  const to = joinRemotePath(parent, String(newname));
  return { ok: true, opera: "rename", from: norm, to, ...makeReturnLinks(to, { isdir: false }) };
}
