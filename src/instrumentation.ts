export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { migrateLegacySshTelemetry } = await import("@/lib/ssh/store");
    try {
      await migrateLegacySshTelemetry();
    } catch (err) {
      console.warn("[instrumentation] SSH 遥测数据迁移失败，跳过：", err);
    }

    const { ensureWildcardProxyServerStarted } =
      await import("@/lib/preview/wildcard-proxy-server");
    ensureWildcardProxyServerStarted();
  }
}
