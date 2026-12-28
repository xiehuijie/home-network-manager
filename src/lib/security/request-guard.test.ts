import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  PUBLIC_GUARD_EXEMPT_PATHS,
  STATE_CHANGING_GET_PREFIXES,
  csrfProtectionEnabled,
  evaluateCrossOriginGuard,
  isGuarded,
} from "./request-guard";

describe("request guard (cross-origin / cross-site)", () => {
  const originalCsrf = process.env.CSRF_PROTECTION_ENABLED;
  const originalDataDir = process.env.DATA_DIR;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-request-guard-test-"));
    process.env.DATA_DIR = tempDir;
    delete process.env.CSRF_PROTECTION_ENABLED;
  });

  afterEach(() => {
    if (originalCsrf === undefined) {
      delete process.env.CSRF_PROTECTION_ENABLED;
    } else {
      process.env.CSRF_PROTECTION_ENABLED = originalCsrf;
    }
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("scope", () => {
    it("defaults to enabled and respects the env escape hatch lazily", () => {
      expect(csrfProtectionEnabled()).toBe(true);
      process.env.CSRF_PROTECTION_ENABLED = "false";
      expect(csrfProtectionEnabled()).toBe(false);
    });

    it("guards mutating methods on /api/* plus the side-effecting GET prefixes only", () => {
      expect(isGuarded("/api/settings/security", "POST")).toBe(true);
      expect(isGuarded("/api/settings/security", "PUT")).toBe(true);
      expect(isGuarded("/api/settings/security", "DELETE")).toBe(true);
      expect(isGuarded("/api/dashboard", "GET")).toBe(false);
      expect(isGuarded("/dashboard", "POST")).toBe(false);
      // 带副作用的 GET
      expect(STATE_CHANGING_GET_PREFIXES).toContain("/api/ssh/status");
      expect(isGuarded("/api/ssh/status", "GET")).toBe(true);
      expect(isGuarded("/api/ssh/hosts/h1/logs", "GET")).toBe(true);
      expect(isGuarded("/api/other/thing", "GET")).toBe(false);
    });

    it("exposes login + mfa as ambient-credential-free exemptions", () => {
      expect(PUBLIC_GUARD_EXEMPT_PATHS.has("/api/auth/login")).toBe(true);
      expect(PUBLIC_GUARD_EXEMPT_PATHS.has("/api/auth/mfa")).toBe(true);
    });
  });

  describe("evaluateCrossOriginGuard", () => {
    it("allows same-origin mutations", () => {
      expect(
        evaluateCrossOriginGuard({
          method: "POST",
          pathname: "/api/settings/security",
          host: "192.168.1.10:3000",
          origin: "http://192.168.1.10:3000",
          secFetchSite: "same-origin",
        }),
      ).toEqual({ allowed: true });
    });

    it("allows cross-PORT origins on the same hostname (CDN entry on non-standard port)", () => {
      // Origin 走 CDN 入口的非常规端口，回源 Host 是 x:3000 —— 只比 hostname，不比端口
      expect(
        evaluateCrossOriginGuard({
          method: "POST",
          pathname: "/api/deploy/apply",
          host: "console.example.com:3000",
          origin: "https://console.example.com",
          secFetchSite: null,
        }),
      ).toEqual({ allowed: true });
    });

    it("denies cross-host origins with reason cross-origin", () => {
      const verdict = evaluateCrossOriginGuard({
        method: "POST",
        pathname: "/api/settings/security",
        host: "console.example.com:3000",
        origin: "https://evil.example",
        secFetchSite: null,
      });
      expect(verdict).toEqual({ allowed: false, reason: "cross-origin" });
    });

    it("denies sec-fetch-site cross-site even when Origin looks same-host", () => {
      const verdict = evaluateCrossOriginGuard({
        method: "POST",
        pathname: "/api/settings/security",
        host: "console.example.com",
        origin: "https://console.example.com",
        secFetchSite: "cross-site",
      });
      expect(verdict).toEqual({ allowed: false, reason: "cross-site" });
    });

    it("keeps sec-fetch-site none/unknown on the Origin path", () => {
      expect(
        evaluateCrossOriginGuard({
          method: "POST",
          pathname: "/api/settings/security",
          host: "console.example.com",
          origin: "https://console.example.com:8443",
          secFetchSite: "none",
        }),
      ).toEqual({ allowed: true });

      const unknown = evaluateCrossOriginGuard({
        method: "POST",
        pathname: "/api/settings/security",
        host: "console.example.com",
        origin: "https://evil.example",
        secFetchSite: "weird-value",
      });
      expect(unknown.allowed).toBe(false);
    });

    it("allows header-less non-browser clients (curl)", () => {
      expect(
        evaluateCrossOriginGuard({
          method: "POST",
          pathname: "/api/settings/security",
          host: "console.example.com:3000",
          origin: null,
          secFetchSite: null,
        }),
      ).toEqual({ allowed: true });
    });

    it("guards side-effecting GETs while plain GETs stay free", () => {
      const blocked = evaluateCrossOriginGuard({
        method: "GET",
        pathname: "/api/ssh/status",
        host: "console.example.com",
        origin: "https://evil.example",
        secFetchSite: null,
      });
      expect(blocked.allowed).toBe(false);

      expect(
        evaluateCrossOriginGuard({
          method: "GET",
          pathname: "/api/dashboard",
          host: "console.example.com",
          origin: "https://evil.example",
          secFetchSite: null,
        }),
      ).toEqual({ allowed: true });
    });

    it("denies unparsable Origin on a guarded route", () => {
      expect(
        evaluateCrossOriginGuard({
          method: "POST",
          pathname: "/api/settings/security",
          host: "console.example.com",
          origin: "not a url",
          secFetchSite: null,
        }),
      ).toEqual({ allowed: false, reason: "cross-origin" });
    });

    it("allows everything when CSRF_PROTECTION_ENABLED=false", () => {
      process.env.CSRF_PROTECTION_ENABLED = "false";
      expect(
        evaluateCrossOriginGuard({
          method: "POST",
          pathname: "/api/settings/security",
          host: "console.example.com",
          origin: "https://evil.example",
          secFetchSite: "cross-site",
        }),
      ).toEqual({ allowed: true });
    });
  });
});
