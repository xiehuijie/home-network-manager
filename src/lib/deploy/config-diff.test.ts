import { describe, expect, it } from "vite-plus/test";

import { buildFileDiff, computeLineDiff, parseBatchRemoteReadOutput } from "./config-diff";

describe("config-diff", () => {
  it("computes added, removed, and context lines accurately", () => {
    const oldText = ["line1", "line2", "line3", "line4"].join("\n");
    const newText = ["line1", "line2-updated", "line3", "line4", "line5"].join("\n");

    const diff = computeLineDiff(oldText, newText);
    expect(diff.addedLines).toBe(2);
    expect(diff.removedLines).toBe(1);
    expect(diff.lines.map((l) => `${l.type}:${l.text}`)).toEqual([
      "context:line1",
      "removed:line2",
      "added:line2-updated",
      "context:line3",
      "context:line4",
      "added:line5",
    ]);
  });

  it("handles onlyIfMissing and appendIfMissing rules", () => {
    const existingService = buildFileDiff(
      {
        path: "/etc/systemd/system/mihomo.service",
        content: "[Unit]\nDescription=New\n",
        onlyIfMissing: true,
      },
      { exists: true, content: "[Unit]\nDescription=Existing\n" },
    );
    expect(existingService.status).toBe("unchanged");

    const missingService = buildFileDiff(
      {
        path: "/etc/systemd/system/mihomo.service",
        content: "[Unit]\nDescription=New\n",
        onlyIfMissing: true,
      },
      { exists: false, content: null },
    );
    expect(missingService.status).toBe("added");

    const nginxNoInclude = buildFileDiff(
      {
        path: "/etc/nginx/nginx.conf",
        content: "include /etc/nginx/hnc-stream.conf;\n",
        appendIfMissing: "include /etc/nginx/hnc-stream.conf;",
      },
      { exists: true, content: "worker_processes auto;\nhttp {}\n" },
    );
    expect(nginxNoInclude.status).toBe("modified");
    expect(nginxNoInclude.newContent).toContain("include /etc/nginx/hnc-stream.conf;");

    const nginxHasInclude = buildFileDiff(
      {
        path: "/etc/nginx/nginx.conf",
        content: "include /etc/nginx/hnc-stream.conf;\n",
        appendIfMissing: "include /etc/nginx/hnc-stream.conf;",
      },
      {
        exists: true,
        content: "worker_processes auto;\ninclude /etc/nginx/hnc-stream.conf;\n",
      },
    );
    expect(nginxHasInclude.status).toBe("unchanged");
  });

  it("masks sensitive files while still detecting changes", () => {
    const key1 = "-----BEGIN PRIVATE KEY-----\nSECRET_AAA\n-----END PRIVATE KEY-----\n";
    const key2 = "-----BEGIN PRIVATE KEY-----\nSECRET_BBB\n-----END PRIVATE KEY-----\n";

    const unchanged = buildFileDiff(
      { path: "/etc/nginx/certs/c1/privkey.pem", content: key1, sensitive: true },
      { exists: true, content: key1 },
    );
    expect(unchanged.status).toBe("unchanged");
    expect(unchanged.newContent).not.toContain("SECRET_AAA");

    const modified = buildFileDiff(
      { path: "/etc/nginx/certs/c1/privkey.pem", content: key2, sensitive: true },
      { exists: true, content: key1 },
    );
    expect(modified.status).toBe("modified");
    expect(modified.newContent).not.toContain("SECRET_BBB");
    expect(modified.oldContent).not.toContain("SECRET_AAA");
  });

  it("parses batch remote base64 file read output", () => {
    const b64 = Buffer.from("hello\nworld\n", "utf8").toString("base64");
    const stdout = [
      "__HNC_FILE_BEGIN_0__:EXISTS",
      b64,
      "__HNC_FILE_END_0__",
      "__HNC_FILE_BEGIN_1__:MISSING",
      "__HNC_FILE_END_1__",
    ].join("\n");

    const parsed = parseBatchRemoteReadOutput(stdout, 2);
    expect(parsed).toEqual([
      { exists: true, content: "hello\nworld\n" },
      { exists: false, content: null },
    ]);
  });
});
