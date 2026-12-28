"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import { Checkbox } from "@home-network/liquid-glass/controls/Checkbox";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useRef, useState, type DragEvent, type FormEvent } from "react";

import { DraggableGlassDialog } from "@/app/(console)/components/draggable-glass-dialog";
import type { BackupInspectionReport, BackupRestoreResult } from "@/lib/backup/types";
import { applyThemePreference } from "@/lib/theme";

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function formatDateTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts) || ts <= 0) return "未知";
  return new Date(ts).toLocaleString("zh-CN", { hour12: false });
}

export type BackupRestorePanelProps = {
  /** initial-setup 模式用于尚未配置密码的新空实例登录页；overwrite 模式用于设置页覆盖现有系统 */
  mode: "overwrite" | "initial-setup";
  onRestored?: (result: BackupRestoreResult) => void;
};

export function BackupRestorePanel({ mode, onRestored }: BackupRestorePanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [report, setReport] = useState<BackupInspectionReport | null>(null);

  // 二次确认与目标包密码校验弹窗状态
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false);
  const [includeAuxiliary, setIncludeAuxiliary] = useState(true);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [bundlePassword, setBundlePassword] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const isInitialSetup = mode === "initial-setup";

  async function inspectFile(file: File) {
    setSelectedFile(file);
    setInspecting(true);
    setInspectError(null);
    setReport(null);
    setImportError(null);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch("/api/settings/backup/inspect", {
        method: "POST",
        body: formData,
      });

      if (res.status === 413) {
        setInspectError(
          "上传的备份包体积超出反向代理限制（HTTP 413），请调大前置 Nginx 的 client_max_body_size 后重试。",
        );
        return;
      }

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        report?: BackupInspectionReport;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.report) {
        setInspectError(
          data?.error ?? "备份文件预检失败，请确认上传的是本系统导出的 .bin 备份文件。",
        );
        return;
      }

      setReport(data.report);
      setIncludeAuxiliary(data.report.auxiliaryHealthy);
    } catch {
      setInspectError("网络请求失败，无法完成备份包预检。");
    } finally {
      setInspecting(false);
    }
  }

  function handleFileSelected(file: File | undefined | null) {
    if (!file) return;
    void inspectFile(file);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer.files?.[0];
    handleFileSelected(file);
  }

  function openConfirmDialog() {
    setImportError(null);
    setBundlePassword("");
    setConfirmOverwrite(isInitialSetup);
    setConfirmDialogOpen(true);
  }

  function clearSelection() {
    setSelectedFile(null);
    setReport(null);
    setInspectError(null);
    setImportError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  async function handleConfirmImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFile || !report || importing) return;

    if (!confirmOverwrite) {
      setImportError("请先勾选二次确认选项后再继续。");
      return;
    }
    if (!bundlePassword) {
      setImportError("请输入即将导入的数据包的管理员登录密码。");
      return;
    }

    setImporting(true);
    setImportError(null);

    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("password", bundlePassword);
      formData.append("confirmOverwrite", "true");
      formData.append("includeAuxiliary", includeAuxiliary ? "true" : "false");

      const res = await fetch("/api/settings/backup/import", {
        method: "POST",
        body: formData,
      });

      if (res.status === 413) {
        setImportError(
          "上传的备份包体积超出反向代理限制（HTTP 413），请调大前置 Nginx 的 client_max_body_size 后重试。",
        );
        return;
      }

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: BackupRestoreResult;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.result) {
        setImportError(data?.error ?? "导入失败，请核对备份包密码后重试。");
        return;
      }

      if (data.result.theme) {
        applyThemePreference(data.result.theme);
      }

      setConfirmDialogOpen(false);
      if (onRestored) {
        onRestored(data.result);
      } else {
        window.location.assign("/dashboard");
      }
    } catch {
      setImportError("网络异常，导入请求未能完成。");
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {/* 文件拖拽上传区 */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".bin,application/octet-stream"
        className="hidden"
        onChange={(e) => handleFileSelected(e.target.files?.[0])}
      />

      <div
        role="button"
        tabIndex={0}
        onClick={() => fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-4 py-6 text-center transition ${
          dragActive
            ? "border-sky-500 bg-sky-500/12"
            : "border-black/15 bg-black/[0.02] hover:bg-black/[0.04] dark:border-white/15 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]"
        }`}
      >
        <div className="text-xs font-semibold">
          {inspecting
            ? "正在解析并校验备份文件（SHA-256 & 版本兼容性）…"
            : selectedFile
              ? `已选择：${selectedFile.name}（${formatBytes(selectedFile.size)}）`
              : "点击选择或拖拽 .bin 备份文件至此处"}
        </div>
        <div className="text-[11px] opacity-60">
          系统将先进行无副作用预检并展示即将恢复的全部数据清单，不会立即修改当前配置
        </div>
      </div>

      {inspectError ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200"
        >
          {inspectError}
        </div>
      ) : null}

      {/* 预检报告卡片 */}
      {report ? (
        <div className="flex flex-col gap-3.5 rounded-2xl border border-black/8 bg-black/[0.025] p-4 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                SHA-256 校验通过
              </GlassBadge>
              <GlassBadge tint={0.72} className="bg-sky-500 text-white">
                {report.migrated
                  ? `数据版本 v${report.sourceSchemaVersion} → v${report.targetSchemaVersion}（自动迁移）`
                  : `数据版本 v${report.sourceSchemaVersion}`}
              </GlassBadge>
              <span className="font-mono text-[11px] opacity-65">
                压缩 {formatBytes(report.compressedBytes)} / 原始{" "}
                {formatBytes(report.uncompressedBytes)}
              </span>
            </div>

            <span className="font-mono text-[11px] opacity-60">
              导出于 {formatDateTime(report.exportedAt)}
            </span>
          </div>

          {report.migrated && report.migrationNotes.length > 0 ? (
            <div className="rounded-xl border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-900 dark:text-sky-200">
              <div className="font-semibold">导入时将自动执行版本迁移：</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {report.migrationNotes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {!report.auxiliaryHealthy && report.auxiliaryWarnings.length > 0 ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/12 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
              <div className="font-semibold">附属历史数据提示（不影响核心配置恢复）：</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {report.auxiliaryWarnings.map((warn) => (
                  <li key={warn}>{warn}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
            <div className="rounded-xl bg-black/[0.03] px-3 py-2 dark:bg-white/[0.04]">
              <div className="text-[11px] opacity-60">SSH 主机</div>
              <div className="mt-0.5 font-semibold">{report.summary.sshHostCount} 台</div>
              {report.summary.sshHostNames.length > 0 ? (
                <div className="mt-0.5 truncate text-[10px] opacity-60">
                  {report.summary.sshHostNames.join("、")}
                </div>
              ) : null}
            </div>

            <div className="rounded-xl bg-black/[0.03] px-3 py-2 dark:bg-white/[0.04]">
              <div className="text-[11px] opacity-60">SSH 会话历史</div>
              <div className="mt-0.5 font-semibold">{report.summary.sshActivityCount} 条</div>
              <div className="mt-0.5 text-[10px] opacity-60">
                软件快照 {report.summary.softwareStateHostCount} 台
              </div>
            </div>

            <div className="rounded-xl bg-black/[0.03] px-3 py-2 dark:bg-white/[0.04]">
              <div className="text-[11px] opacity-60">WireGuard 组网</div>
              <div className="mt-0.5 font-semibold">{report.summary.meshNodeCount} 节点</div>
              <div className="mt-0.5 text-[10px] opacity-60">
                漫游客户端 {report.summary.meshClientCount} 个
              </div>
            </div>

            <div className="rounded-xl bg-black/[0.03] px-3 py-2 dark:bg-white/[0.04]">
              <div className="text-[11px] opacity-60">Mihomo 透明代理</div>
              <div className="mt-0.5 font-semibold">
                {report.summary.proxySubscriptionCount} 订阅
              </div>
              <div className="mt-0.5 text-[10px] opacity-60">
                目标节点 {report.summary.proxyTargetHostCount} 台
              </div>
            </div>

            <div className="rounded-xl bg-black/[0.03] px-3 py-2 dark:bg-white/[0.04]">
              <div className="text-[11px] opacity-60">服务网关 & SSL 证书</div>
              <div className="mt-0.5 font-semibold">
                {report.summary.serviceProxyCount} 反代 / {report.summary.serviceStreamCount} 转发
              </div>
              <div className="mt-0.5 text-[10px] opacity-60">
                证书 {report.summary.serviceCertCount} 张（含 {report.summary.serviceCertFileCount}{" "}
                份私钥）
              </div>
            </div>

            <div className="rounded-xl bg-black/[0.03] px-3 py-2 dark:bg-white/[0.04]">
              <div className="text-[11px] opacity-60">流量日志 & 系统设置</div>
              <div className="mt-0.5 font-semibold">
                {report.summary.trafficHttpLogCount + report.summary.trafficStreamLogCount} 条流量
              </div>
              <div className="mt-0.5 text-[10px] opacity-60">
                AI {report.summary.aiProfileCount} 个 · GitHub{" "}
                {report.summary.githubMode === "mirror" ? "镜像" : "直连"}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="font-mono text-[10px] opacity-55">
              SHA-256: {report.sha256Hex.slice(0, 16)}…
            </span>
            <div className="flex items-center gap-2">
              <GlassButton type="button" size="sm" onClick={clearSelection}>
                重新选择
              </GlassButton>
              <GlassButton
                type="button"
                size="sm"
                material="tinted"
                className={isInitialSetup ? "bg-sky-600 text-white" : "bg-rose-600 text-white"}
                onClick={openConfirmDialog}
              >
                {isInitialSetup ? "验证密码并初始化恢复…" : "下一步：二次确认并覆盖导入…"}
              </GlassButton>
            </div>
          </div>
        </div>
      ) : null}

      {/* 二次确认 + 目标备份包密码验证弹窗 */}
      <DraggableGlassDialog
        open={confirmDialogOpen}
        onOpenChange={setConfirmDialogOpen}
        title={isInitialSetup ? "验证备份包密码并完成初始化" : "危险操作确认：全量覆盖恢复配置"}
        subtitle={
          isInitialSetup
            ? "输入该备份包导出时使用的管理员密码，验证通过后将恢复全部数据并自动登录。"
            : "此操作将永久清空当前实例现有的所有配置、证书与历史日志，并完全替换为备份包中的数据。"
        }
        widthClassName="max-w-lg"
      >
        <form onSubmit={(e) => void handleConfirmImport(e)} className="flex flex-col gap-4">
          {!isInitialSetup ? (
            <div className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2.5 text-xs leading-relaxed text-rose-700 dark:text-rose-200">
              <div className="font-semibold">即将清空并替换当前全部数据：</div>
              <p className="mt-1 opacity-90">
                包括现有 SSH 主机与私钥、SSH 会话历史、WireGuard 组网、透明代理、Nginx 服务与 SSL
                证书私钥、流量统计日志、AI 助手密钥、GitHub 设置以及当前管理员登录密码。
              </p>
              <p className="mt-1 opacity-80">
                提示：恢复仅作用于本控制台数据，不会自动向远端主机静默下发配置；恢复后可按需在各模块使用「差分比对」确认再下发。
              </p>
            </div>
          ) : null}

          <Checkbox
            checked={includeAuxiliary}
            onChange={(checked) => setIncludeAuxiliary(checked === true)}
            label="同时恢复历史记录与缓存（SSH 会话历史、网关流量日志与软件探测快照）"
          />

          {!isInitialSetup ? (
            <Checkbox
              checked={confirmOverwrite}
              onChange={(checked) => {
                setConfirmOverwrite(checked === true);
                setImportError(null);
              }}
              label="我已确认清空当前实例所有既有配置与历史数据，且了解此操作不可撤销"
            />
          ) : null}

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium opacity-80">即将导入的数据包的管理员密码 *</span>
            <GlassInput
              type="password"
              autoComplete="off"
              className="w-full! min-w-0"
              placeholder="输入该备份包导出时的管理员登录密码…"
              value={bundlePassword}
              onValueChange={(val) => {
                setBundlePassword(val);
                setImportError(null);
              }}
              clearable={false}
              required
            />
            <span className="text-[11px] opacity-60">
              为防止导入后因忘记该数据包密码而无法登录，必须验证通过后才会执行恢复。
            </span>
          </label>

          {importError ? (
            <div
              role="alert"
              className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
            >
              {importError}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            <GlassButton
              type="button"
              onClick={() => setConfirmDialogOpen(false)}
              disabled={importing}
            >
              取消
            </GlassButton>
            <GlassButton
              type="submit"
              material="tinted"
              className={isInitialSetup ? "bg-sky-600 text-white" : "bg-rose-600 text-white"}
              disabled={importing || (!isInitialSetup && !confirmOverwrite) || !bundlePassword}
            >
              {importing
                ? "正在验证并恢复…"
                : isInitialSetup
                  ? "验证密码并恢复登录"
                  : "验证密码并全量覆盖"}
            </GlassButton>
          </div>
        </form>
      </DraggableGlassDialog>
    </div>
  );
}

export function BackupRestoreDialog({
  open,
  onOpenChange,
  mode = "initial-setup",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "overwrite" | "initial-setup";
}) {
  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title="从备份文件（*.bin）恢复初始化"
      subtitle="上传此前导出的全量二进制备份包，校验密码后即可还原全部主机与业务配置并自动登录。"
      widthClassName="max-w-xl"
    >
      <BackupRestorePanel mode={mode} />
    </DraggableGlassDialog>
  );
}
