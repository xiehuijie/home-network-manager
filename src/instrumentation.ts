export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ensureWildcardProxyServerStarted } =
      await import("@/lib/preview/wildcard-proxy-server");
    ensureWildcardProxyServerStarted();
  }
}
