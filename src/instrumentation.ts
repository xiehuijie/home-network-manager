export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ensureWildcardProxyServerStarted } =
      await import("@/lib/preview/wildcard-proxy-server");
    ensureWildcardProxyServerStarted();

    const { ensureCertAutoRenewSchedulerStarted } = await import("@/lib/services/ssl-issuer");
    ensureCertAutoRenewSchedulerStarted();

    const { routerMonitor } = await import("@/lib/router/monitor");
    routerMonitor.ensureStarted();
  }
}
