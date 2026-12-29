import { Document, Folder, FolderOpen } from "@carbon/icons-react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type ApplicationClient,
  type FileContext,
  type FileDirectory,
  type FileEntry,
  type FilePreview,
  type FileSnapshot,
  isHtmlPath,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import { CarbonTree, type TreeItem } from "./carbon/tree.js";
import { formatDateTime } from "./date-format.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { FileBrowserState, useKeptPreview } from "./file-browser-state.js";
import { sameFileContext } from "./file-navigation.js";
import { HtmlFile, type HtmlView } from "./html-preview.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";
import type { PreviewViewState } from "./monaco-preview.js";
import { PageTitle } from "./page-title.js";
import { pathLabel } from "./path-label.js";
import { SelectProjectButton } from "./select-project-button.js";
import type { ShownSnapshot } from "./shown-view.js";
import { useTreeOpenMenu } from "./tree-open-menu.js";
import type { TreeOpener } from "./tree-open-model.js";

const MonacoPreview = lazy(() => import("./monaco-preview.js"));
const emptyDirectories: FileDirectory[] = [];
const message = errorMessage;

export function useFiles(
  api: ApplicationClient,
  snapshot: ShownSnapshot | undefined,
  active: boolean,
  preview: string | null,
  ownerState?: FileBrowserState,
  previewRoot?: string,
): FileBrowser {
  const project = snapshot?.directory ?? null;
  const workspace = `${snapshot?.database}:${project}`;
  const owner = useMemo(
    () => ownerState ?? new FileBrowserState(workspace),
    [workspace, ownerState],
  );
  useLayoutEffect(() => {
    owner.activate();
    return ownerState ? undefined : () => owner.dispose();
  }, [owner, ownerState]);
  const {
    selected: selectedFile,
    expanded,
    error,
  } = useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  const { setError, selectFile, setExpanded } = owner;
  const root = previewRoot ?? project;
  const context: FileContext | null =
    project && root
      ? {
          project,
          ...(snapshot?.projectId && snapshot.databaseEpoch !== undefined
            ? { projectId: snapshot.projectId, databaseEpoch: snapshot.databaseEpoch }
            : {}),
          root,
          directories:
            preview !== null
              ? [""]
              : [
                  "",
                  ...expanded.filter((path) => {
                    const parts = path.split("/");
                    return parts
                      .slice(0, -1)
                      .every((_, index) => expanded.includes(parts.slice(0, index + 1).join("/")));
                  }),
                ],
          preview,
        }
      : null;
  const requestJson = JSON.stringify({
    workspace,
    context: context ? (active ? context : { ...context, active: false }) : null,
  });
  const requests = useRef(Promise.resolve());
  useEffect(() => {
    let current = true;
    setError("");
    // Root authorization is asynchronous. Serialize context changes so a slow
    // earlier selection cannot become the backend context after a newer tab.
    requests.current = requests.current.then(async () => {
      if (!current) return;
      try {
        const context = (JSON.parse(requestJson) as { context: FileContext | null }).context;
        // A just-dispatched worker can precede the next project worktree inventory.
        // Refresh the bound project before asking the host to authorize its root.
        if (
          context &&
          context.active !== false &&
          context.root !== context.project &&
          context.projectId &&
          context.databaseEpoch !== undefined
        )
          await api.poll(["worktrees"], {
            projectId: context.projectId,
            databaseEpoch: context.databaseEpoch,
          });
        if (context && current) await api.setFileContext(context);
      } catch (cause) {
        if (current) setError(message(cause));
      }
    });
    return () => {
      current = false;
    };
  }, [api, requestJson, setError]);
  const directorySnapshot =
    snapshot?.files?.context.project === project &&
    snapshot.files.context.root === root &&
    snapshot.files.context.projectId === context?.projectId &&
    snapshot.files.context.databaseEpoch === context?.databaseEpoch
      ? snapshot.files
      : null;
  const files =
    active && directorySnapshot && sameFileContext(directorySnapshot.context, context)
      ? directorySnapshot
      : null;
  const roots = project ? [{ path: project, label: `Project: ${pathLabel(project)}` }] : [];
  // A worker and its project can have different contents at the same relative path.
  const kept = useKeptPreview(
    owner,
    previewRoot ? null : preview,
    previewRoot ? undefined : files?.preview,
  );
  return {
    root,
    preview,
    kept,
    selectedFile,
    expanded,
    setExpanded,
    files,
    directories: directorySnapshot?.directories ?? emptyDirectories,
    roots,
    selectFile,
    error:
      error || snapshot?.polling.sources.find((source) => source.key === "files")?.lastError || "",
    loading:
      snapshot?.polling.sources.find((source) => source.key === "files")?.status === "polling",
    workspace,
  };
}
export interface FileBrowser {
  subscriptionId?: string | undefined;
  root: string | null;
  preview: string | null;
  selectedFile: string | null;
  expanded: string[];
  setExpanded(change: string[] | ((previous: string[]) => string[])): void;
  files: Pick<FileSnapshot, "directories" | "preview"> | null;
  /** The previewed file's last loaded contents, while `files` does not yet hold its current ones. */
  kept?: FilePreview | undefined;
  directories: FileDirectory[];
  roots: { path: string; label: string }[];
  setRoot?: (root: string) => void;
  selectFile(path: string): void;
  error: string;
  loading: boolean;
  workspace: string;
}

export function FilesPage({
  browser,
  onOpenProject,
  active = true,
  hidden,
  onHidden,
  onOpenFile,
  onPreviewFile,
  opener,
  title = "File Explorer",
  treeLabel = "Project files",
}: {
  browser: FileBrowser;
  onOpenProject(): void;
  active?: boolean;
  hidden: boolean;
  onHidden(value: boolean): void;
  onOpenFile(path: string): void;
  /** Opens an HTML file as a page, whichever way its tab was last shown. */
  onPreviewFile?: ((path: string) => void) | undefined;
  /** Open and Open with for the tree's rows; without it the rows have no menu. */
  opener?: TreeOpener | undefined;
  /** The heading, also naming the region and its settings: a campaign's Workspace reuses it. */
  title?: string;
  treeLabel?: string;
}) {
  const [settings, setSettings] = useState(false);
  // A project/page switch must never leave an unrelated modal over the next page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: workspace changes dismiss the modal.
  useEffect(() => setSettings(false), [browser.workspace, active]);
  return (
    <section className="files-page" aria-label={title}>
      <header className="files-header">
        <div className="files-title">
          <PageTitle page="files" as="h2" breadcrumbs={false}>
            {title}
          </PageTitle>
          <AppButton
            type="button"
            className="icon-button"
            aria-label={`${title} settings`}
            data-tooltip="Settings"
            aria-haspopup="dialog"
            onClick={() => setSettings(true)}
          >
            <Icon name="settings" />
          </AppButton>
        </div>
        {browser.root &&
          (browser.setRoot &&
          (browser.roots.length > 1 ||
            !browser.roots.some((root) => root.path === browser.root)) ? (
            <div className="files-controls">
              <div>
                <CarbonSelect
                  labelText={<>Root</>}
                  aria-label="File root"
                  value={browser.root}
                  onChange={(event) => browser.setRoot?.(event.target.value)}
                >
                  {!browser.roots.some((root) => root.path === browser.root) && (
                    <option value={browser.root}>Unavailable: {browser.root}</option>
                  )}
                  {browser.roots.map((root) => (
                    <option key={root.path} value={root.path}>
                      {root.label}
                    </option>
                  ))}
                </CarbonSelect>
              </div>
            </div>
          ) : (
            <span className="file-root-name" title={browser.root}>
              {browser.roots.find((root) => root.path === browser.root)?.label ?? browser.root}
            </span>
          ))}
      </header>
      {!browser.root && (
        <div className="files-status">
          <SelectProjectButton onClick={onOpenProject} />
        </div>
      )}
      {browser.error && <ErrorNotice message={browser.error} />}
      {browser.root && (
        <FileTree
          key={`${browser.workspace}:${browser.root}`}
          browser={browser}
          hidden={hidden}
          onOpenFile={onOpenFile}
          onPreviewFile={onPreviewFile}
          opener={opener}
          label={treeLabel}
        />
      )}
      {settings && active && (
        <FileSettings
          title={`${title} settings`}
          hidden={hidden}
          onHidden={onHidden}
          onClose={() => setSettings(false)}
        />
      )}
    </section>
  );
}

function FileSettings({
  title,
  hidden,
  onHidden,
  onClose,
}: {
  title: string;
  hidden: boolean;
  onHidden(value: boolean): void;
  onClose(): void;
}) {
  return (
    <Modal
      footer={
        <>
          <AppButton variant="primary" type="button" onClick={onClose}>
            Done
          </AppButton>
        </>
      }
      size="sm"
      title={title}
      busy={false}
      onClose={onClose}
      initialFocus="input"
    >
      <div className="files-hidden">
        <CarbonCheckbox
          labelText={<>Show hidden files</>}
          checked={hidden}
          onChange={(event) => onHidden(event.target.checked)}
        />
      </div>
    </Modal>
  );
}

const unavailable: Partial<Record<FileEntry["kind"], string>> = {
  symlink: "Symbolic link",
  other: "Unsupported file",
};

/**
 * Explorer rows from the listed folders. A folder's children are known only once it is listed;
 * symbolic links and unsupported files stay visible but disabled.
 */
export function fileTreeItems(
  directories: readonly FileDirectory[],
  expanded: ReadonlySet<string>,
  hidden: boolean,
): TreeItem[] {
  const listings = new Map(directories.map((dir) => [dir.path, dir.entries]));
  const items = (path: string): TreeItem[] | undefined =>
    listings
      .get(path)
      ?.filter((entry) => hidden || !entry.name.startsWith("."))
      .map((entry) => {
        const folder = entry.kind === "directory";
        const detail = unavailable[entry.kind];
        return {
          id: entry.path,
          label: entry.name,
          branch: folder,
          icon: folder ? (expanded.has(entry.path) ? FolderOpen : Folder) : Document,
          ...(detail ? { disabled: true, detail } : {}),
          ...(folder ? { children: items(entry.path) } : {}),
        };
      });
  return items("") ?? [];
}

function FileTree({
  browser,
  hidden,
  onOpenFile,
  onPreviewFile,
  opener,
  label,
}: {
  browser: FileBrowser;
  hidden: boolean;
  onOpenFile(path: string): void;
  onPreviewFile: ((path: string) => void) | undefined;
  opener: TreeOpener | undefined;
  label: string;
}) {
  const open = useTreeOpenMenu(opener, onPreviewFile);
  const expanded = useMemo(() => new Set(browser.expanded), [browser.expanded]);
  const items = useMemo(
    () => fileTreeItems(browser.directories, expanded, hidden),
    [browser.directories, expanded, hidden],
  );
  const issues = browser.directories.filter((dir) => dir.error || dir.truncated);
  // A refresh keeps the rows on screen; the status shows only while nothing is listed yet.
  const waiting = browser.loading && browser.directories.length === 0;
  return (
    <>
      {waiting && (
        <p className="files-status" role="status">
          Loading files…
        </p>
      )}
      {issues.map((dir) => (
        <p className="files-status" role="status" key={dir.path}>
          {dir.path || "/"}: {dir.error ?? "Folder listing limit reached."}
        </p>
      ))}
      <CarbonTree
        label={label}
        className="code60-tree--scroll"
        size="xs"
        items={items}
        expanded={expanded}
        onExpandedChange={(next) => browser.setExpanded([...next])}
        selected={browser.selectedFile}
        onSelect={browser.selectFile}
        onActivate={onOpenFile}
        onOpen={open.onOpen}
        selection={open.selection}
        onContextMenu={open.onContextMenu}
        emptyLabel="Empty folder"
      />
      {open.menu}
      {browser.directories.length > 0 && items.length === 0 && issues.length === 0 && (
        <p className="files-status">No files.</p>
      )}
    </>
  );
}

/** What the inspector shows for the open file: its current contents, else its last loaded ones. */
export function shownPreview(
  browser: Pick<FileBrowser, "preview" | "files" | "kept">,
): FilePreview | null {
  const path = browser.preview;
  if (browser.files?.preview?.path === path) return browser.files.preview;
  return browser.kept?.path === path ? browser.kept : null;
}

export function FileInspector({
  browser,
  reveal,
  viewState,
  html,
}: {
  browser: FileBrowser;
  reveal?: { line?: number } | undefined;
  viewState?: { current: PreviewViewState | null } | undefined;
  /** Shows an HTML file as a page; without it, or for any other file, its text. */
  html?: HtmlView | undefined;
}) {
  const path = browser.preview;
  if (path === null) return null;
  const preview = shownPreview(browser);
  const error = browser.error || preview?.error;
  const text = (
    <>
      {preview && (
        <details className="file-metadata">
          <summary>File information</summary>
          <dl>
            <dt>Size</dt>
            <dd>{preview.size === null ? "Unknown" : `${preview.size.toLocaleString()} bytes`}</dd>
            <dt>Modified</dt>
            <dd>{preview.modifiedAt ? formatDateTime(preview.modifiedAt) : "Unknown"}</dd>
          </dl>
        </details>
      )}
      {error ? (
        <ErrorNotice message={error} />
      ) : preview?.text !== null && preview?.text !== undefined ? (
        <Suspense
          fallback={
            <p className="files-status" role="status">
              Loading preview…
            </p>
          }
        >
          <MonacoPreview
            text={preview.text}
            reveal={reveal}
            path={path}
            document={`file:${browser.root}:${path}`}
            viewState={viewState}
          />
        </Suspense>
      ) : (
        <p className="files-status" role="status">
          Loading preview…
        </p>
      )}
    </>
  );
  const isHtmlPreview = Boolean(html && isHtmlPath(path));
  return (
    <aside className="file-inspector" aria-label="File preview">
      {!isHtmlPreview && (
        <div className="file-inspector-context">
          <span>
            {browser.roots.find((root) => root.path === browser.root)?.label ?? browser.root}
          </span>
          <code>{path}</code>
        </div>
      )}
      {isHtmlPreview && html ? (
        <HtmlFile
          key={`${browser.root}:${path}`}
          path={path}
          view={html}
          // A file the text viewer cannot read, such as one over its size limit, still shows.
          version={preview?.modifiedAt ?? (preview || error ? "" : undefined)}
        >
          {text}
        </HtmlFile>
      ) : (
        text
      )}
    </aside>
  );
}
