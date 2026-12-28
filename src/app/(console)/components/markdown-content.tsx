"use client";

import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => <h2 className="pt-1 text-sm font-bold text-white">{children}</h2>,
  h2: ({ children }) => <h3 className="pt-1 text-[13px] font-semibold text-white">{children}</h3>,
  h3: ({ children }) => <h4 className="pt-1 text-xs font-semibold text-sky-300">{children}</h4>,
  h4: ({ children }) => <h5 className="pt-0.5 text-xs font-medium text-sky-200">{children}</h5>,
  p: ({ children }) => <p className="break-words">{children}</p>,
  strong: ({ children }) => <strong className="font-semibold text-white">{children}</strong>,
  em: ({ children }) => <em className="italic text-slate-200">{children}</em>,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-sky-400 underline decoration-sky-400/50 underline-offset-2 hover:text-sky-300"
    >
      {children}
    </a>
  ),
  ul: ({ children }) => (
    <ul className="list-disc space-y-1 pl-4 marker:text-sky-400/80">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal space-y-1 pl-4 marker:font-mono marker:text-[11px] marker:text-sky-400">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="break-words">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-sky-400/50 pl-3 text-slate-300/90 italic">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-white/10" />,
  pre: ({ children }) => (
    <div className="overflow-hidden rounded-xl border border-white/10 bg-slate-950/90">
      <pre className="overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed text-sky-200">
        {children}
      </pre>
    </div>
  ),
  code: ({ className, children, ...props }) => {
    const isBlock = Boolean(className?.includes("language-"));
    if (isBlock) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-sky-300"
        {...props}
      >
        {children}
      </code>
    );
  },
  table: ({ children }) => (
    <div className="overflow-x-auto rounded-xl border border-white/10 bg-slate-950/60">
      <table className="w-full border-collapse text-left text-[11.5px]">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="border-b border-white/10 bg-white/5 text-slate-300">{children}</thead>
  ),
  tbody: ({ children }) => <tbody className="divide-y divide-white/6">{children}</tbody>,
  tr: ({ children }) => <tr className="hover:bg-white/[0.03]">{children}</tr>,
  th: ({ children }) => <th className="px-2.5 py-1.5 font-medium whitespace-nowrap">{children}</th>,
  td: ({ children }) => <td className="px-2.5 py-1.5 align-top text-slate-200">{children}</td>,
};

/**
 * 基于 react-markdown + remark-gfm 的标准 GFM Markdown 渲染组件，
 * 替换 AI 终端中原先手写的 211 行 SimpleMarkdown 解析器。
 */
export function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="space-y-2 text-[12.5px] leading-relaxed text-slate-200">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
