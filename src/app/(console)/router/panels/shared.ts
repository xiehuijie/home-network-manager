/**
 * 路由管理面板共用的小工具函数（无副作用、不依赖组件库）。
 */

/** iKuai 的 enabled 字段可能是 "yes"/"true"/"1" 或布尔值；缺省时视为启用 */
export function isRowEnabled(value: string | boolean | undefined): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    return v === "yes" || v === "true" || v === "1";
  }
  return true;
}

/** 字节速率（B/s）格式化为中文可读文本 */
export function formatBps(bps: number | undefined): string {
  if (bps === undefined || !Number.isFinite(bps) || bps <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = bps;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}/s`;
}

/** 秒数格式化为中文 天/小时/分钟 */
export function formatUptimeCn(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}天 ${hours}小时`;
  if (hours > 0) return `${hours}小时 ${mins}分`;
  return `${Math.max(1, mins)}分钟`;
}

/** ISO 时间格式化为本地可读时间 */
export function formatDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString("zh-CN", { hour12: false });
}
