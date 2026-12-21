"use client";

import { useMemo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { cn } from "@/lib/utils";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("css", css);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("python", python);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);

const EXT_LANG: Record<string, string> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  json: "json",
  md: "markdown",
  py: "python",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  css: "css",
  html: "xml",
  svg: "xml",
  xml: "xml",
  yml: "yaml",
  yaml: "yaml",
};

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function CodeBlock({
  code,
  path,
  language,
  className,
}: {
  code: string;
  path?: string;
  /** Explicit language (e.g. a markdown fence's `language-*` class), overrides `path`. */
  language?: string;
  className?: string;
}) {
  const ext = path?.split(".").pop()?.toLowerCase() ?? "";
  const html = useMemo(() => {
    const raw = language?.toLowerCase() || EXT_LANG[ext];
    const lang = raw ? (EXT_LANG[raw] ?? raw) : undefined;
    if (!lang || !hljs.getLanguage(lang)) return escapeHtml(code);
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      return escapeHtml(code);
    }
  }, [code, ext, language]);

  if (ext === "md" || ext === "mdx") {
    return (
      <div
        className={cn(
          "chat-markdown overflow-auto whitespace-normal rounded-lg border border-border bg-muted/30 p-4",
          className,
        )}
      >
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          }}
        >
          {code}
        </Markdown>
      </div>
    );
  }

  return (
    <pre
      className={cn(
        "overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs leading-relaxed",
        className,
      )}
    >
      <code className="hljs bg-transparent p-0" dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  );
}
