"use client";

import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
} from "react";

import type {
  RemoteDirectoryListing,
  RemoteFileEntry,
  RemoteFileReadResult,
} from "@/lib/ssh/file-types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../components/console-feedback";
import {
  FloatingWindowFrame,
  type FloatingWindowRect,
  type FloatingWindowStatus,
} from "../components/floating-window-frame";

const MonacoCodeEditor = dynamic(
  () => import("./monaco-code-editor").then((mod) => mod.MonacoCodeEditor),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center text-xs text-slate-400">
        正在加载 Monaco 编辑器…
      </div>
    ),
  },
);

export type FileManagerWindowState = FloatingWindowRect & {
  id: string;
  host: SshHostPublic;
  initialPath?: string;
};

type FileManagerWindowProps = {
  win: FileManagerWindowState;
  isFocused: boolean;
  onFocus: (id: string) => void;
  onUpdateRect: (
    id: string,
    patch: Partial<Pick<FloatingWindowRect, "x" | "y" | "width" | "height">>,
  ) => void;
  onToggleMinimize: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  onClose: (id: string) => void;
};

type UploadTask = {
  id: string;
  name: string;
  loaded: number;
  total: number;
  status: "hashing" | "uploading" | "done" | "error";
  verified?: boolean;
  error?: string;
};

type InlinePrompt =
  | { kind: "mkdir"; value: string }
  | { kind: "createFile"; value: string }
  | { kind: "rename"; entry: RemoteFileEntry; value: string }
  | { kind: "chmod"; entry: RemoteFileEntry; value: string };

const MAX_CLIENT_HASH_BYTES = 32 * 1024 * 1024;
const BOOKMARKS = [
  { label: "~", path: "~" },
  { label: "/", path: "/" },
  { label: "/etc", path: "/etc" },
  { label: "/var/log", path: "/var/log" },
  { label: "/opt", path: "/opt" },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatMtime(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", {
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

async function computeFileSha256Hex(file: File): Promise<string | undefined> {
  if (file.size > MAX_CLIENT_HASH_BYTES || typeof crypto === "undefined" || !crypto.subtle) {
    return undefined;
  }
  try {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return undefined;
  }
}

function EntryIcon({ entry }: { entry: RemoteFileEntry }) {
  const isDir = entry.type === "directory" || Boolean(entry.isSymlinkToDir);
  if (isDir) {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="currentColor"
        className="size-4 shrink-0 text-amber-400"
      >
        <path d="M2.5 5.25A1.75 1.75 0 0 1 4.25 3.5h3.12c.46 0 .91.18 1.24.51l.88.88c.19.19.44.3.71.3h5.55a1.75 1.75 0 0 1 1.75 1.75v7.81a1.75 1.75 0 0 1-1.75 1.75H4.25a1.75 1.75 0 0 1-1.75-1.75V5.25Z" />
      </svg>
    );
  }
  if (entry.type === "symlink") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        className="size-4 shrink-0 text-cyan-400"
      >
        <path d="M8.5 11.5 14 6m0 0H9.5M14 6v4.5" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="3" y="4" width="14" height="12" rx="2.5" />
      </svg>
    );
  }
  const lower = entry.name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|bmp|ico|avif)$/.test(lower)) {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        className="size-4 shrink-0 text-emerald-400"
      >
        <rect x="3" y="4" width="14" height="12" rx="2" />
        <circle cx="7.5" cy="8" r="1.2" fill="currentColor" stroke="none" />
        <path d="m4.5 14 3.5-3.5 2.5 2.5 2-2 3 3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (/\.(yaml|yml|json|conf|ini|toml|sh|ts|tsx|js|py|service|env|md|xml|html|css)$/.test(lower)) {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        className="size-4 shrink-0 text-sky-400"
      >
        <path d="M5 3.5h6.5L15 7v9.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1Z" />
        <path
          d="m7.5 11-1.5 1.5L7.5 14M11.5 11l1.5 1.5-1.5 1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      className="size-4 shrink-0 text-slate-400"
    >
      <path d="M5 3.5h6.5L15 7v9.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1Z" />
      <path d="M11 3.5V7h3.5" />
    </svg>
  );
}

export function FileManagerWindow({
  win,
  isFocused,
  onFocus,
  onUpdateRect,
  onToggleMinimize,
  onToggleMaximize,
  onClose,
}: FileManagerWindowProps) {
  const hostId = win.host.id;

  const [listing, setListing] = useState<RemoteDirectoryListing | null>(null);
  const [loadingDir, setLoadingDir] = useState(true);
  const [dirError, setDirError] = useState<string | null>(null);
  const [historyStack, setHistoryStack] = useState<string[]>([]);
  const [editingPath, setEditingPath] = useState(false);
  const [pathInput, setPathInput] = useState(win.initialPath ?? "~");
  const [filterText, setFilterText] = useState("");
  const [showHidden, setShowHidden] = useState(false);

  // 选中与预览/编辑器状态
  const [selectedFile, setSelectedFile] = useState<RemoteFileReadResult | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<{
    message: string;
    code?: string;
    path: string;
  } | null>(null);
  const [editorContent, setEditorContent] = useState("");
  const [wordWrap, setWordWrap] = useState(false);
  const [useSudoSave, setUseSudoSave] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [cursorPos, setCursorPos] = useState<{ line: number; column: number }>({
    line: 1,
    column: 1,
  });
  const [imageZoom, setImageZoom] = useState<number>(1);

  // 上传与内联表单状态
  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [inlinePrompt, setInlinePrompt] = useState<InlinePrompt | null>(null);
  const [mutating, setMutating] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const currentPathRef = useRef<string>(win.initialPath ?? "~");
  currentPathRef.current = listing?.path ?? win.initialPath ?? "~";

  const isDirty = Boolean(
    selectedFile &&
    selectedFile.previewKind === "text" &&
    !selectedFile.truncated &&
    editorContent !== selectedFile.content,
  );

  const loadDirectory = useCallback(
    async (targetPath: string, pushHistory = true) => {
      setLoadingDir(true);
      setDirError(null);
      try {
        const prevPath = listing?.path;
        const qs = new URLSearchParams({ path: targetPath });
        const res = await fetch(`/api/ssh/hosts/${hostId}/files?${qs.toString()}`);
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          listing?: RemoteDirectoryListing;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok || !data.listing) {
          setDirError(data?.error ?? "读取远端目录失败。");
          return;
        }
        if (pushHistory && prevPath && prevPath !== data.listing.path) {
          setHistoryStack((prev) => [...prev.slice(-30), prevPath]);
        }
        setListing(data.listing);
        setPathInput(data.listing.path);
      } catch {
        setDirError("网络请求失败，无法连接到主机。");
      } finally {
        setLoadingDir(false);
      }
    },
    [hostId, listing?.path],
  );

  useEffect(() => {
    void loadDirectory(win.initialPath ?? "~", false);
    // 仅在窗口首次挂载或 hostId 变更时初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId]);

  const openFile = useCallback(
    async (targetPath: string, opts?: { allowTruncated?: boolean; asRoot?: boolean }) => {
      if (isDirty && selectedFile && selectedFile.path !== targetPath) {
        if (
          !(await confirmAction(`当前文件「${selectedFile.name}」有未保存的更改，确定切换吗？`, {
            title: "放弃未保存更改",
            confirmLabel: "放弃并切换",
          }))
        ) {
          return;
        }
      }
      setLoadingFile(true);
      setFileError(null);
      setSaveFeedback(null);
      setImageZoom(1);
      try {
        const qs = new URLSearchParams({ path: targetPath });
        if (opts?.allowTruncated) qs.set("allowTruncated", "1");
        if (opts?.asRoot) qs.set("asRoot", "1");
        const res = await fetch(`/api/ssh/hosts/${hostId}/files/content?${qs.toString()}`);
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          file?: RemoteFileReadResult;
          code?: string;
          error?: string;
        } | null;

        if (!res.ok || !data?.ok || !data.file) {
          setSelectedFile(null);
          setFileError({
            message: data?.error ?? "读取文件失败。",
            code: data?.code,
            path: targetPath,
          });
          return;
        }
        setSelectedFile(data.file);
        setEditorContent(data.file.content);
        if (opts?.asRoot) {
          setUseSudoSave(true);
        }
      } catch {
        setFileError({ message: "读取文件请求失败，请检查网络。", path: targetPath });
      } finally {
        setLoadingFile(false);
      }
    },
    [hostId, isDirty, selectedFile],
  );

  const handleSaveFile = useCallback(
    async (force = false) => {
      if (
        !selectedFile ||
        selectedFile.previewKind !== "text" ||
        selectedFile.truncated ||
        saving
      ) {
        return;
      }
      setSaving(true);
      setSaveFeedback(null);
      try {
        const res = await fetch(`/api/ssh/hosts/${hostId}/files/content`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            path: selectedFile.path,
            content: editorContent,
            asRoot: useSudoSave,
            expectedMtime: selectedFile.mtime || undefined,
            force,
          }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          code?: string;
          error?: string;
          file?: { size: number; mtime: number; sha256: string; usedSudo: boolean };
        } | null;

        if (!res.ok || !data?.ok || !data.file) {
          if (data?.code === "EACCES" && !useSudoSave) {
            setUseSudoSave(true);
          }
          setSaveFeedback({
            ok: false,
            text: data?.error ?? "保存文件失败。",
          });
          return;
        }

        setSelectedFile((prev) =>
          prev
            ? {
                ...prev,
                content: editorContent,
                size: data.file!.size,
                mtime: data.file!.mtime,
                sha256: data.file!.sha256,
              }
            : prev,
        );
        setSaveFeedback({
          ok: true,
          text: `已保存 (${formatBytes(data.file.size)}${data.file.usedSudo ? " · sudo" : ""} · SHA256 ${data.file.sha256.slice(0, 8)})`,
        });
        // 同步刷新当前目录的大小/时间
        void loadDirectory(currentPathRef.current, false);
      } catch {
        setSaveFeedback({ ok: false, text: "保存请求失败，请检查网络连接。" });
      } finally {
        setSaving(false);
      }
    },
    [editorContent, hostId, loadDirectory, saving, selectedFile, useSudoSave],
  );

  const uploadFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      const targetDir = currentPathRef.current;

      for (const file of list) {
        const taskId = `up-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setUploads((prev) => [
          {
            id: taskId,
            name: file.name,
            loaded: 0,
            total: file.size,
            status: "hashing",
          },
          ...prev.slice(0, 5),
        ]);

        const sha256 = await computeFileSha256Hex(file);
        setUploads((prev) =>
          prev.map((u) => (u.id === taskId ? { ...u, status: "uploading" } : u)),
        );

        await new Promise<void>((resolve) => {
          const xhr = new XMLHttpRequest();
          const qs = new URLSearchParams({ dir: targetDir, name: file.name });
          xhr.open("POST", `/api/ssh/hosts/${hostId}/files/upload?${qs.toString()}`);
          xhr.setRequestHeader("Content-Type", "application/octet-stream");
          if (sha256) {
            xhr.setRequestHeader("X-Content-SHA256", sha256);
          }

          xhr.upload.onprogress = (ev) => {
            if (ev.lengthComputable) {
              setUploads((prev) =>
                prev.map((u) =>
                  u.id === taskId ? { ...u, loaded: ev.loaded, total: ev.total } : u,
                ),
              );
            }
          };

          xhr.onload = () => {
            type UploadApiResponse = {
              ok?: boolean;
              error?: string;
              file?: { verified?: boolean };
            };
            let parsed: UploadApiResponse | null = null;
            try {
              parsed = JSON.parse(xhr.responseText) as UploadApiResponse;
            } catch {
              parsed = null;
            }
            if (xhr.status >= 200 && xhr.status < 300 && parsed?.ok) {
              setUploads((prev) =>
                prev.map((u) =>
                  u.id === taskId
                    ? {
                        ...u,
                        loaded: file.size,
                        status: "done",
                        verified: Boolean(parsed?.file?.verified),
                      }
                    : u,
                ),
              );
            } else {
              setUploads((prev) =>
                prev.map((u) =>
                  u.id === taskId
                    ? { ...u, status: "error", error: parsed?.error ?? `上传失败 (${xhr.status})` }
                    : u,
                ),
              );
            }
            resolve();
          };

          xhr.onerror = () => {
            setUploads((prev) =>
              prev.map((u) =>
                u.id === taskId ? { ...u, status: "error", error: "网络中断，上传失败" } : u,
              ),
            );
            resolve();
          };

          xhr.send(file);
        });
      }

      void loadDirectory(targetDir, false);
    },
    [hostId, loadDirectory],
  );

  async function handleInlinePromptSubmit(e: FormEvent) {
    e.preventDefault();
    if (!inlinePrompt || mutating) return;
    const val = inlinePrompt.value.trim();
    if (!val) return;

    setMutating(true);
    setDirError(null);
    try {
      let body: Record<string, unknown>;
      if (inlinePrompt.kind === "mkdir") {
        body = { action: "mkdir", dir: currentPathRef.current, name: val };
      } else if (inlinePrompt.kind === "createFile") {
        body = { action: "createFile", dir: currentPathRef.current, name: val, content: "" };
      } else if (inlinePrompt.kind === "rename") {
        const parent = inlinePrompt.entry.path.slice(
          0,
          inlinePrompt.entry.path.lastIndexOf("/") + 1,
        );
        body = {
          action: "rename",
          oldPath: inlinePrompt.entry.path,
          newPath: val.startsWith("/") ? val : `${parent}${val}`,
        };
      } else {
        body = { action: "chmod", path: inlinePrompt.entry.path, mode: val };
      }

      const res = await fetch(`/api/ssh/hosts/${hostId}/files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        file?: { path: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setDirError(data?.error ?? "操作失败。");
        return;
      }

      const createdPath = inlinePrompt.kind === "createFile" ? data.file?.path : undefined;
      setInlinePrompt(null);
      await loadDirectory(currentPathRef.current, false);
      if (createdPath) {
        void openFile(createdPath);
      }
    } finally {
      setMutating(false);
    }
  }

  async function handleDeleteEntry(entry: RemoteFileEntry) {
    const isDir = entry.type === "directory";
    const confirmed = await confirmAction(
      isDir
        ? `确定要删除目录「${entry.name}」及其内部所有内容吗？此操作不可恢复。`
        : `确定要删除文件「${entry.name}」吗？此操作不可恢复。`,
      { title: isDir ? "删除目录" : "删除文件", confirmLabel: "确认删除" },
    );
    if (!confirmed) return;

    setDirError(null);
    const res = await fetch(`/api/ssh/hosts/${hostId}/files`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete", path: entry.path, recursive: isDir }),
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (!res.ok || !data?.ok) {
      setDirError(data?.error ?? "删除失败。");
      return;
    }
    if (selectedFile?.path === entry.path) {
      setSelectedFile(null);
    }
    void loadDirectory(currentPathRef.current, false);
  }

  function handleDownload(remotePath: string) {
    const qs = new URLSearchParams({ path: remotePath });
    const url = `/api/ssh/hosts/${hostId}/files/download?${qs.toString()}`;
    const a = document.createElement("a");
    a.href = url;
    a.download = "";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function handleDragOver(e: ReactDragEvent) {
    e.preventDefault();
    if (!dragOver) setDragOver(true);
  }

  function handleDrop(e: ReactDragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void uploadFiles(e.dataTransfer.files);
    }
  }

  const visibleEntries = useMemo(() => {
    const items = listing?.entries ?? [];
    const q = filterText.trim().toLowerCase();
    return items.filter((item) => {
      if (!showHidden && item.name.startsWith(".")) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [filterText, listing?.entries, showHidden]);

  const breadcrumbs = useMemo(() => {
    const p = listing?.path ?? "/";
    if (p === "/") return [{ label: "/", path: "/" }];
    const parts = p.split("/").filter(Boolean);
    const list: Array<{ label: string; path: string }> = [{ label: "/", path: "/" }];
    let acc = "";
    for (const part of parts) {
      acc += `/${part}`;
      list.push({ label: part, path: acc });
    }
    return list;
  }, [listing?.path]);

  const windowStatus: FloatingWindowStatus = loadingDir ? "running" : dirError ? "error" : "ready";

  const hasPreviewPane = Boolean(selectedFile || loadingFile || fileError);
  const inlinePreviewUrl = selectedFile
    ? `/api/ssh/hosts/${hostId}/files/download?${new URLSearchParams({ path: selectedFile.path, inline: "1" }).toString()}`
    : "";

  return (
    <FloatingWindowFrame
      id={win.id}
      title={`文件管理 · ${win.host.name}`}
      subtitle={`${win.host.username}@${win.host.host}:${win.host.port}${listing ? ` · ${listing.transport.toUpperCase()}` : ""}`}
      status={windowStatus}
      rect={win}
      isFocused={isFocused}
      onFocus={onFocus}
      onUpdateRect={onUpdateRect}
      onToggleMinimize={onToggleMinimize}
      onToggleMaximize={onToggleMaximize}
      onClose={(id) => {
        if (isDirty) {
          void confirmAction("当前有未保存的文件修改，确定关闭文件管理窗口吗？", {
            title: "放弃未保存更改",
            confirmLabel: "确认关闭",
          }).then((ok) => {
            if (ok) onClose(id);
          });
          return;
        }
        onClose(id);
      }}
    >
      <div
        className="relative flex h-full w-full min-h-0 flex-col bg-slate-950/95 text-slate-100 select-none"
        onDragOver={handleDragOver}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        {/* 拖拽上传蒙层 */}
        {dragOver ? (
          <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-sky-400 bg-sky-950/75 backdrop-blur-xs">
            <span className="text-sm font-medium text-sky-200">
              松开鼠标上传文件至 {listing?.path ?? "~"}
            </span>
            <span className="text-xs text-sky-300/80">
              支持流式传输、原子落盘与 SHA-256 完整性校验
            </span>
          </div>
        ) : null}

        {/* 顶部路径与快捷书签栏 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-slate-900/90 px-3 py-2 text-xs">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={historyStack.length === 0 || loadingDir}
              title="后退"
              onClick={() => {
                const prev = historyStack[historyStack.length - 1];
                if (!prev) return;
                setHistoryStack((s) => s.slice(0, -1));
                void loadDirectory(prev, false);
              }}
              className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-slate-300 transition hover:bg-white/10 disabled:opacity-35"
            >
              ←
            </button>
            <button
              type="button"
              disabled={!listing?.parentPath || loadingDir}
              title="上级目录"
              onClick={() => listing?.parentPath && void loadDirectory(listing.parentPath)}
              className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-slate-300 transition hover:bg-white/10 disabled:opacity-35"
            >
              ↑
            </button>
            <button
              type="button"
              disabled={loadingDir}
              title="刷新目录"
              onClick={() => void loadDirectory(currentPathRef.current, false)}
              className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-slate-300 transition hover:bg-white/10 disabled:opacity-35"
            >
              ↻
            </button>
          </div>

          {/* 路径面包屑 / 可编辑路径栏 */}
          <div className="min-w-[200px] flex-1">
            {editingPath ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setEditingPath(false);
                  void loadDirectory(pathInput.trim() || "/");
                }}
              >
                <input
                  type="text"
                  autoFocus
                  value={pathInput}
                  onChange={(e) => setPathInput(e.target.value)}
                  onBlur={() => setEditingPath(false)}
                  className="w-full rounded-lg border border-sky-400/60 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 outline-none"
                />
              </form>
            ) : (
              <div
                onClick={() => {
                  setPathInput(listing?.path ?? "~");
                  setEditingPath(true);
                }}
                title="点击直接输入路径"
                className="flex cursor-text items-center gap-0.5 overflow-x-auto rounded-lg border border-white/10 bg-slate-950/70 px-2 py-1 font-mono text-xs"
              >
                {breadcrumbs.map((crumb, idx) => (
                  <span key={crumb.path} className="flex shrink-0 items-center gap-0.5">
                    {idx > 1 ? <span className="text-slate-600">/</span> : null}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void loadDirectory(crumb.path);
                      }}
                      className="rounded px-1 text-slate-200 transition hover:bg-white/10 hover:text-sky-300"
                    >
                      {crumb.label}
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 快捷书签 */}
          <div className="hidden items-center gap-1 xl:flex">
            {BOOKMARKS.map((bm) => (
              <button
                key={bm.path}
                type="button"
                onClick={() => void loadDirectory(bm.path)}
                className="rounded-md border border-white/8 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[11px] text-slate-400 transition hover:bg-white/10 hover:text-slate-100"
              >
                {bm.label}
              </button>
            ))}
          </div>
        </div>

        {/* 操作工具栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-slate-900/60 px-3 py-1.5 text-xs">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="筛选当前目录…"
              className="w-44 rounded-lg border border-white/10 bg-slate-950/80 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-400/60"
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400 hover:text-slate-200">
              <input
                type="checkbox"
                checked={showHidden}
                onChange={(e) => setShowHidden(e.target.checked)}
                className="accent-sky-500"
              />
              显示隐藏文件
            </label>
          </div>

          <div className="flex items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) {
                  void uploadFiles(e.target.files);
                  e.target.value = "";
                }
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-lg bg-sky-600/90 px-2.5 py-1 font-medium text-white transition hover:bg-sky-500"
            >
              ↑ 上传文件
            </button>
            <button
              type="button"
              onClick={() => setInlinePrompt({ kind: "createFile", value: "" })}
              className="rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1 text-slate-200 transition hover:bg-white/10"
            >
              + 新建文件
            </button>
            <button
              type="button"
              onClick={() => setInlinePrompt({ kind: "mkdir", value: "" })}
              className="rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1 text-slate-200 transition hover:bg-white/10"
            >
              + 新建目录
            </button>
          </div>
        </div>

        {/* 内联新建/重命名/改权限输入条 */}
        {inlinePrompt ? (
          <form
            onSubmit={(e) => void handleInlinePromptSubmit(e)}
            className="flex items-center gap-2 border-b border-sky-500/30 bg-sky-950/40 px-3 py-2 text-xs"
          >
            <span className="shrink-0 font-medium text-sky-300">
              {inlinePrompt.kind === "mkdir"
                ? "新建目录名："
                : inlinePrompt.kind === "createFile"
                  ? "新建文件名："
                  : inlinePrompt.kind === "rename"
                    ? `重命名「${inlinePrompt.entry.name}」为：`
                    : `修改「${inlinePrompt.entry.name}」权限 (八进制)：`}
            </span>
            <input
              type="text"
              autoFocus
              value={inlinePrompt.value}
              onChange={(e) => setInlinePrompt({ ...inlinePrompt, value: e.target.value })}
              placeholder={inlinePrompt.kind === "chmod" ? "例如 644 或 755" : "输入名称…"}
              className="min-w-0 flex-1 rounded-md border border-sky-400/50 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 outline-none"
            />
            <button
              type="submit"
              disabled={mutating || !inlinePrompt.value.trim()}
              className="rounded-md bg-sky-600 px-3 py-1 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
            >
              {mutating ? "执行中…" : "确认"}
            </button>
            <button
              type="button"
              onClick={() => setInlinePrompt(null)}
              className="rounded-md border border-white/12 px-2.5 py-1 text-slate-300 hover:bg-white/10"
            >
              取消
            </button>
          </form>
        ) : null}

        {/* 错误提示条 */}
        {dirError ? (
          <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-950/60 px-3 py-1.5 text-xs text-rose-200">
            <span>{dirError}</span>
            <button
              type="button"
              onClick={() => setDirError(null)}
              className="text-rose-300 hover:text-white"
            >
              关闭
            </button>
          </div>
        ) : null}

        {/* 上传进度条队列 */}
        {uploads.length > 0 ? (
          <div className="flex flex-col gap-1 border-b border-white/10 bg-slate-900/90 px-3 py-1.5 text-[11px]">
            <div className="flex items-center justify-between text-slate-400">
              <span>传输队列 ({uploads.length})</span>
              <button
                type="button"
                onClick={() =>
                  setUploads((prev) =>
                    prev.filter((u) => u.status === "uploading" || u.status === "hashing"),
                  )
                }
                className="text-slate-400 hover:text-slate-200"
              >
                清除已完成
              </button>
            </div>
            {uploads.map((u) => {
              const pct = u.total > 0 ? Math.min(100, Math.round((u.loaded / u.total) * 100)) : 100;
              return (
                <div key={u.id} className="flex items-center gap-2">
                  <span className="w-40 truncate font-mono text-slate-200">{u.name}</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                    <div
                      className={`h-full transition-all ${
                        u.status === "error"
                          ? "bg-rose-500"
                          : u.status === "done"
                            ? "bg-emerald-400"
                            : "bg-sky-400"
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="w-36 shrink-0 text-right font-mono text-[10px]">
                    {u.status === "hashing" ? (
                      <span className="text-sky-300">计算 SHA256…</span>
                    ) : u.status === "uploading" ? (
                      <span className="text-sky-300">{pct}%</span>
                    ) : u.status === "done" ? (
                      <span className="text-emerald-400">
                        完成{u.verified ? " · SHA256 ✓" : ""}
                      </span>
                    ) : (
                      <span className="text-rose-400" title={u.error}>
                        {u.error ?? "失败"}
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* 主体左右分栏：左侧目录列表 + 右侧预览/Monaco 编辑器 */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* 左侧文件列表 */}
          <div
            className={`flex min-h-0 flex-col overflow-hidden ${
              hasPreviewPane ? "w-[40%] min-w-[280px] border-r border-white/10" : "w-full"
            }`}
          >
            <div className="grid grid-cols-[minmax(0,1fr)_76px_84px_118px_84px] items-center gap-2 border-b border-white/8 bg-slate-900/50 px-3 py-1.5 text-[11px] font-medium text-slate-400">
              <span>名称</span>
              <span className="text-right">大小</span>
              <span>权限</span>
              <span className={hasPreviewPane ? "hidden xl:block" : ""}>修改时间</span>
              <span className="text-right">操作</span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {loadingDir && !listing ? (
                <div className="flex h-36 items-center justify-center text-xs text-slate-400">
                  正在通过 SSH 加载目录…
                </div>
              ) : visibleEntries.length === 0 ? (
                <div className="flex h-36 flex-col items-center justify-center gap-1 text-xs text-slate-500">
                  <span>{filterText ? "没有匹配当前筛选条件的条目" : "目录为空"}</span>
                  <span className="text-[11px]">可将本地文件拖拽至此窗口直接上传</span>
                </div>
              ) : (
                visibleEntries.map((entry) => {
                  const isDir = entry.type === "directory" || Boolean(entry.isSymlinkToDir);
                  const isSelected = selectedFile?.path === entry.path;
                  return (
                    <div
                      key={entry.path}
                      onClick={() => {
                        if (!isDir) {
                          void openFile(entry.path);
                        }
                      }}
                      onDoubleClick={() => {
                        if (isDir) {
                          void loadDirectory(entry.path);
                        } else {
                          void openFile(entry.path);
                        }
                      }}
                      className={`group grid cursor-pointer grid-cols-[minmax(0,1fr)_76px_84px_118px_84px] items-center gap-2 border-b border-white/[0.04] px-3 py-1.5 text-xs transition ${
                        isSelected
                          ? "bg-sky-500/20 text-sky-100"
                          : "hover:bg-white/[0.05] text-slate-200"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <EntryIcon entry={entry} />
                        <span className="truncate font-mono text-[12px]" title={entry.name}>
                          {entry.name}
                        </span>
                        {entry.linkTarget ? (
                          <span
                            className="hidden truncate font-mono text-[10px] text-cyan-400/75 sm:inline"
                            title={`-> ${entry.linkTarget}`}
                          >
                            → {entry.linkTarget}
                          </span>
                        ) : null}
                      </div>

                      <span className="text-right font-mono text-[11px] text-slate-400">
                        {isDir ? "—" : formatBytes(entry.size)}
                      </span>

                      <button
                        type="button"
                        title="点击修改权限 (chmod)"
                        onClick={(e) => {
                          e.stopPropagation();
                          setInlinePrompt({
                            kind: "chmod",
                            entry,
                            value: (entry.mode & 0o777).toString(8).padStart(3, "0"),
                          });
                        }}
                        className="truncate text-left font-mono text-[11px] text-slate-400 hover:text-sky-300"
                      >
                        {entry.permissions}
                      </button>

                      <span
                        className={`truncate font-mono text-[11px] text-slate-500 ${
                          hasPreviewPane ? "hidden xl:block" : ""
                        }`}
                      >
                        {formatMtime(entry.mtime)}
                      </span>

                      <div
                        className="flex items-center justify-end gap-1 opacity-75 group-hover:opacity-100"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {!isDir ? (
                          <button
                            type="button"
                            title="下载"
                            onClick={() => handleDownload(entry.path)}
                            className="rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-white/10 hover:text-sky-300"
                          >
                            ↓
                          </button>
                        ) : (
                          <button
                            type="button"
                            title="进入目录"
                            onClick={() => void loadDirectory(entry.path)}
                            className="rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-white/10 hover:text-amber-300"
                          >
                            →
                          </button>
                        )}
                        <button
                          type="button"
                          title="重命名"
                          onClick={() =>
                            setInlinePrompt({ kind: "rename", entry, value: entry.name })
                          }
                          className="rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-white/10 hover:text-slate-100"
                        >
                          ✎
                        </button>
                        <button
                          type="button"
                          title="删除"
                          onClick={() => void handleDeleteEntry(entry)}
                          className="rounded px-1.5 py-0.5 text-[11px] text-rose-400 hover:bg-rose-500/20 hover:text-rose-200"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between border-t border-white/10 bg-slate-900/70 px-3 py-1 text-[11px] text-slate-400">
              <span>
                共 {visibleEntries.length} 项
                {listing && visibleEntries.length !== listing.entries.length
                  ? `（总计 ${listing.entries.length}）`
                  : ""}
              </span>
              <span className="font-mono text-[10px] text-slate-500">
                {listing?.transport === "sftp" ? "SFTP 加密通道" : "SSH Exec 兼容通道"}
              </span>
            </div>
          </div>

          {/* 右侧预览 / Monaco 编辑器面板 */}
          {hasPreviewPane ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-slate-950">
              {loadingFile ? (
                <div className="flex flex-1 items-center justify-center text-xs text-slate-400">
                  正在读取远端文件…
                </div>
              ) : fileError ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                  <div className="text-sm font-medium text-rose-300">无法打开文件</div>
                  <div className="max-w-md text-xs text-slate-400">{fileError.message}</div>
                  <div className="flex items-center gap-2">
                    {fileError.code === "EACCES" ? (
                      <button
                        type="button"
                        onClick={() => void openFile(fileError.path, { asRoot: true })}
                        className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-500"
                      >
                        使用 sudo 提权读取
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setFileError(null)}
                      className="rounded-lg border border-white/12 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/10"
                    >
                      关闭
                    </button>
                  </div>
                </div>
              ) : selectedFile ? (
                <>
                  {/* 预览/编辑器头部工具栏 */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-slate-900/80 px-3 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="truncate font-mono font-medium text-slate-100"
                        title={selectedFile.path}
                      >
                        {selectedFile.name}
                      </span>
                      {isDirty ? (
                        <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                          未保存
                        </span>
                      ) : null}
                      <span className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                        {selectedFile.previewKind === "text"
                          ? selectedFile.language
                          : selectedFile.previewKind.toUpperCase()}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {formatBytes(selectedFile.size)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {selectedFile.previewKind === "text" && !selectedFile.truncated ? (
                        <>
                          <label
                            title="写入系统受保护文件（如 /etc/...）时可启用 sudo -n 提权"
                            className="flex cursor-pointer items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-300 hover:bg-white/5"
                          >
                            <input
                              type="checkbox"
                              checked={useSudoSave}
                              onChange={(e) => setUseSudoSave(e.target.checked)}
                              className="accent-amber-500"
                            />
                            sudo
                          </label>
                          <button
                            type="button"
                            onClick={() => setWordWrap((w) => !w)}
                            className={`rounded-md border px-2 py-1 text-[11px] transition ${
                              wordWrap
                                ? "border-sky-400/50 bg-sky-500/20 text-sky-200"
                                : "border-white/10 text-slate-400 hover:bg-white/10"
                            }`}
                          >
                            自动换行
                          </button>
                          <button
                            type="button"
                            disabled={saving || !isDirty}
                            onClick={() => void handleSaveFile(false)}
                            className="rounded-md bg-emerald-600 px-3 py-1 font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
                          >
                            {saving ? "保存中…" : "保存 (Ctrl+S)"}
                          </button>
                        </>
                      ) : null}

                      <button
                        type="button"
                        onClick={() => handleDownload(selectedFile.path)}
                        className="rounded-md border border-white/12 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-white/10"
                      >
                        下载
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (
                            isDirty &&
                            !(await confirmAction("当前文件尚未保存，确定关闭预览面板吗？", {
                              title: "放弃未保存更改",
                              confirmLabel: "关闭预览",
                            }))
                          ) {
                            return;
                          }
                          setSelectedFile(null);
                          setSaveFeedback(null);
                        }}
                        className="rounded-md border border-white/12 px-2 py-1 text-[11px] text-slate-400 hover:bg-white/10 hover:text-white"
                      >
                        ✕
                      </button>
                    </div>
                  </div>

                  {/* 保存反馈栏 */}
                  {saveFeedback ? (
                    <div
                      className={`flex items-center justify-between border-b px-3 py-1.5 text-[11px] ${
                        saveFeedback.ok
                          ? "border-emerald-500/30 bg-emerald-950/50 text-emerald-300"
                          : "border-rose-500/30 bg-rose-950/60 text-rose-200"
                      }`}
                    >
                      <span>{saveFeedback.text}</span>
                      {!saveFeedback.ok && saveFeedback.text.includes("已被其他进程修改") ? (
                        <button
                          type="button"
                          onClick={() => void handleSaveFile(true)}
                          className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-rose-500"
                        >
                          强制覆盖
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {/* 预览主体内容 */}
                  <div className="min-h-0 flex-1 overflow-hidden">
                    {selectedFile.previewKind === "text" ? (
                      <MonacoCodeEditor
                        value={editorContent}
                        language={selectedFile.language}
                        readOnly={selectedFile.truncated}
                        wordWrap={wordWrap}
                        onChange={setEditorContent}
                        onSave={() => void handleSaveFile(false)}
                        onCursorChange={setCursorPos}
                      />
                    ) : selectedFile.previewKind === "image" ? (
                      <div className="flex h-full flex-col">
                        <div className="flex items-center justify-center gap-2 border-b border-white/8 bg-slate-900/50 py-1.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setImageZoom((z) => Math.max(0.25, z - 0.25))}
                            className="rounded border border-white/12 px-2 py-0.5 hover:bg-white/10"
                          >
                            −
                          </button>
                          <span className="font-mono text-slate-300">
                            {Math.round(imageZoom * 100)}%
                          </span>
                          <button
                            type="button"
                            onClick={() => setImageZoom((z) => Math.min(4, z + 0.25))}
                            className="rounded border border-white/12 px-2 py-0.5 hover:bg-white/10"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => setImageZoom(1)}
                            className="rounded border border-white/12 px-2 py-0.5 hover:bg-white/10"
                          >
                            重置
                          </button>
                        </div>
                        <div className="flex flex-1 items-center justify-center overflow-auto bg-[radial-gradient(#334155_1px,transparent_1px)] [background-size:16px_16px] p-4">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={inlinePreviewUrl}
                            alt={selectedFile.name}
                            style={{ transform: `scale(${imageZoom})` }}
                            className="max-h-full max-w-full rounded shadow-lg transition-transform"
                          />
                        </div>
                      </div>
                    ) : selectedFile.previewKind === "pdf" ? (
                      <iframe
                        src={inlinePreviewUrl}
                        title={selectedFile.name}
                        className="h-full w-full border-0 bg-white"
                      />
                    ) : selectedFile.previewKind === "audio" ? (
                      <div className="flex h-full flex-col items-center justify-center gap-4 p-6">
                        <div className="font-mono text-sm text-slate-200">{selectedFile.name}</div>
                        <audio controls src={inlinePreviewUrl} className="w-full max-w-md" />
                      </div>
                    ) : selectedFile.previewKind === "video" ? (
                      <div className="flex h-full items-center justify-center bg-black p-4">
                        <video
                          controls
                          src={inlinePreviewUrl}
                          className="max-h-full max-w-full rounded"
                        />
                      </div>
                    ) : (
                      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                        <div className="font-mono text-sm font-medium text-slate-100">
                          {selectedFile.name}
                        </div>
                        <div className="text-xs text-slate-400">
                          {selectedFile.truncated
                            ? `文件体积较大（${formatBytes(selectedFile.size)}），超过在线编辑上限 2 MB。`
                            : `二进制文件（${formatBytes(selectedFile.size)} · ${selectedFile.mimeType}），暂不支持直接编辑。`}
                        </div>
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleDownload(selectedFile.path)}
                            className="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                          >
                            下载到本地
                          </button>
                          {selectedFile.truncated ? (
                            <button
                              type="button"
                              onClick={() =>
                                void openFile(selectedFile.path, { allowTruncated: true })
                              }
                              className="rounded-lg border border-white/12 px-3 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                            >
                              只读预览前 512 KB
                            </button>
                          ) : null}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* 底部状态栏 */}
                  <div className="flex items-center justify-between border-t border-white/10 bg-slate-900/70 px-3 py-1 font-mono text-[10px] text-slate-400">
                    <span className="truncate">{selectedFile.path}</span>
                    <div className="flex shrink-0 items-center gap-3">
                      {selectedFile.previewKind === "text" ? (
                        <span>
                          Ln {cursorPos.line}, Col {cursorPos.column}
                        </span>
                      ) : null}
                      <span>{selectedFile.permissions}</span>
                      {selectedFile.sha256 ? (
                        <span title={`SHA-256: ${selectedFile.sha256}`}>
                          SHA256: {selectedFile.sha256.slice(0, 10)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </FloatingWindowFrame>
  );
}
