/**
 * 共享常量、格式化与布尔参数解析模块（零依赖，Node >= 18）
 */

export const VERSION = "3.0.1";

export const VIP_LABELS = {
  0: "普通用户",
  1: "普通会员 (VIP)",
  2: "超级会员 (SVIP)",
};

export function formatVipLabel(vipType) {
  return VIP_LABELS[vipType] || `VIP(${vipType})`;
}

export function humanBytes(n) {
  n = Number(n) || 0;
  if (n >= 1024 ** 4) return (n / 1024 ** 4).toFixed(2) + " TB";
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + " GB";
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + " MB";
  if (n >= 1024) return (n / 1024).toFixed(0) + " KB";
  return `${n} B`;
}

export function fmtTime(sec) {
  if (!sec) return "-";
  return new Date(Number(sec) * 1000).toISOString().replace("T", " ").slice(0, 16);
}

/** 严格解析 CLI 布尔值（避免 --go=false / --overwrite=false 被当成非空字符串真值） */
export function parseBoolFlag(raw, flagName = "flag") {
  if (typeof raw === "boolean") return raw;
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
  if (s === "false" || s === "0" || s === "no" || s === "off") return false;
  throw new Error(`参数 --${flagName} 需要布尔值（true/false），收到：${raw}`);
}
