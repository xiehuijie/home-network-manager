"use client";

import { GlassCard, type GlassCardProps } from "@home-network/liquid-glass";

/**
 * 控制台内容卡片：统一液态玻璃的透亮度。
 *
 * - tint 0.9：玻璃层（WebGL 画成后）与 CSS 回退层（首帧、开发模式 HMR 频繁重挂载时）
 *   共用同一组变量，调高后两种状态都更接近、文字更清晰；
 * - blur 5：回退层的 backdrop-blur 也随之加强，避免「开发版灰白实心、编译版透亮」的落差。
 *
 * 需要更透的装饰性卡片直接传更低的 tint 覆盖即可。
 */
export function ConsoleCard({ tint = 0.9, blur = 5, ...rest }: GlassCardProps) {
  return <GlassCard tint={tint} blur={blur} {...rest} />;
}
