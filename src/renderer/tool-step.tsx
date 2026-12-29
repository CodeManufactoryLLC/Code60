import { Link } from "@carbon/react";
import { createContext, lazy, Suspense, useContext, useId, useState } from "react";
import type { FileTabAction } from "./file-tabs.js";
import { Icon } from "./icons.js";
import { McpBadge } from "./mcp-badge.js";
import type { Block } from "./transcript.js";

const MonacoDiff = lazy(() => import("./monaco-diff.js"));

type Roots = { project: string; worktree?: string };
type Target = { root?: string; path: string };
type FileScope = (Roots & { open(action: FileTabAction): void }) | null;
export const ToolFiles = createContext<FileScope>(null);

/** Never resolve a provider path as a URL. The backend checks the selected root
 * and rejects symlinks again when it reads the file. */
export function toolFile(path: string, { project, worktree }: Roots): Target | null {
  const normal = (s: string) => s.replaceAll("\\", "/");
  const name = normal(path);
  const worker = worktree && worktree !== project ? worktree : undefined;
  let root = worker;
  let relative = name;
  if (/^(?:\/|[A-Za-z]:)/.test(name)) {
    const candidates = [worker, project]
      .filter((r): r is string => !!r)
      .sort((a, b) => b.length - a.length);
    const base = candidates.find((r) => name.startsWith(normal(r).replace(/\/$/, "") + "/"));
    if (!base) return null;
    root = base === project ? undefined : base;
    relative = name.slice(normal(base).replace(/\/$/, "").length + 1);
  }
  if (
    relative.includes(":") ||
    Array.from(relative).some((c) => c.charCodeAt(0) < 32) ||
    relative
      .split("/")
      .some((segment) => !segment || segment === ".." || segment === "." || /[. ]$/.test(segment))
  )
    return null;
  return { path: relative, ...(root ? { root } : {}) };
}

function Location({ path, line }: { path: string; line?: number | undefined }) {
  const files = useContext(ToolFiles);
  const target = files && toolFile(path, files);
  const label = line ? path + ":" + line : path;
  if (!files || !target) return <span>{label}</span>;
  return (
    <Link
      href="#chat-sidecar"
      onClick={(event) => {
        event.preventDefault();
        files.open({ type: "file", ...target, ...(line ? { line } : {}) });
      }}
    >
      {label}
    </Link>
  );
}

export function ToolStep({
  block,
  tool,
  address,
}: {
  block: Block;
  tool: NonNullable<Block["tool"]>;
  address: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const title = (
    <>
      <span className="chat-step-title">{block.step?.title}</span>
      {block.step?.meta && <span className="chat-step-meta">{block.step.meta}</span>}
      <McpBadge mcp={block.mcp} />
    </>
  );
  // Show the first location for a diff as its heading, leaving any other lines available.
  const headings = new Set(
    tool.diffs?.map((diff) => tool.locations?.find((location) => location.path === diff.path)),
  );
  const locations = tool.locations
    ?.filter((location) => !headings.has(location))
    .map(({ path, line }, index) => (
      <div key={JSON.stringify([path, line, index])}>
        <Location path={path} line={line} />
      </div>
    ));
  if (!tool.diffs?.length && !tool.output)
    return (
      <div className="chat-step-text">
        {title}
        {locations}
      </div>
    );
  return (
    <div className="chat-step-text tool-step">
      <button
        type="button"
        className="chat-steps-toggle"
        aria-controls={id}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name={open ? "chevron--down" : "chevron--right"} aria-hidden="true" />
        {title}
      </button>
      {open && (
        <div id={id}>
          {locations}
          {tool.diffs?.map((diff, i) => (
            <div key={JSON.stringify([diff.path, i])}>
              <Location
                path={diff.path}
                line={tool.locations?.find((l) => l.path === diff.path)?.line}
              />
              {diff.truncated && <span> (clipped)</span>}
              <Suspense fallback={<p role="status">Loading diff…</p>}>
                <MonacoDiff
                  address={JSON.stringify([address, diff.path, i])}
                  original={diff.oldText ?? ""}
                  modified={diff.newText}
                  path={diff.path}
                  originalLabel="Before tool edit"
                  modifiedLabel="After tool edit"
                />
              </Suspense>
            </div>
          ))}
          {tool.output && (
            <>
              <p>{tool.output.truncated ? "Output (clipped)" : "Output"}</p>
              <pre>{tool.output.text}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}
