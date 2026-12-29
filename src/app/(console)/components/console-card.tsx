"use client";

import { GlassCard, type GlassCardProps } from "@home-network/liquid-glass";

/**
 * 控制台内容卡片：使用 GlassCard 默认的 frosted 液态玻璃表面。
 *
 * 不要再传旧版的 `tint` / `blur`：新版 GlassCard 中它们只作用于 liquid 表面，
 * 传入后会把卡片切成接近纯白的液体玻璃，导致仪表盘与主机卡片失去磨砂质感。
 * 需要更通透时直接传 `tintAmount="clear"`。
 */
export function ConsoleCard(props: GlassCardProps) {
  return <GlassCard surface="frosted" {...props} />;
}
