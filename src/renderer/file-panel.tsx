import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ApplicationClient, KnowledgeOwner, ReviewSummary } from "../bridge/index.js";
import { ChangedFilesStore } from "./changed-files.js";
import { ChangedFiles } from "./changed-files-view.js";
import { SidecarNewTabPage, sidecarChoiceAction } from "./chat-sidecar.js";
import {
  activeSidecarTab,
  type FileTab,
  type FileTabAction,
  type FileTabs,
  sidecarChoicesFor,
  sidecarPanelLabel,
} from "./file-tabs.js";
import { type FileBrowser, FileInspector, FilesPage } from "./files.js";
import type { HtmlView } from "./html-preview.js";
import { useKnowledgePanel } from "./knowledge-report.js";
import { MemoryRecall, type RecallSource } from "./memory-recall.js";
import type { PreviewViewState } from "./monaco-preview.js";
import { PanelShell } from "./panel-shell.js";
import { PreviewEditorContext, PreviewEditorHost } from "./preview-editor-host.js";
import { ReviewFilePreview } from "./review-content.js";
import { ReviewPanelLoader } from "./review-panel.js";
import { ReviewPreviewPanel } from "./review-preview.js";
import { TerminalPanel } from "./terminal-panel.js";
import type { TerminalSource } from "./terminal-source.js";
import type { TreeOpener } from "./tree-open-model.js";

export function FilePanel({
  tabs,
  onAction,
  browser,
  open,
  active,
  onOpenProject,
  disabled = false,
  api,
  reviews = [],
  changeReviews = reviews,
  project = "",
  panelId = "chat-file-panel",
  targetLabel,
  changesContent,
  knowledgeOwner,
  recallSource,
  terminalSource,
  changedFiles: sharedChangedFiles,
  opener,
  workspace,
  campaignHome,
  campaignHomeStatus,
  subagents,
}: {
  tabs: FileTabs;
  onAction(action: FileTabAction): void;
  browser: FileBrowser;
  open: boolean;
  active: boolean;
  onOpenProject(): void;
  disabled?: boolean;
  api?: ApplicationClient;
  reviews?: ReviewSummary[];
  /** The reviews the Changes tab lists: the shown conversation's. Defaults to every review. */
  changeReviews?: readonly ReviewSummary[];
  project?: string;
  panelId?: string;
  targetLabel?: string | undefined;
  changesContent?: ReactNode;
  knowledgeOwner?: KnowledgeOwner | undefined;
  recallSource?: RecallSource | undefined;
  terminalSource?: TerminalSource | undefined;
  /** The session's Changes store, shared with the chat's changes tag; otherwise the panel owns one. */
  changedFiles?: ChangedFilesStore | undefined;
  /** Open and Open with for the File Explorer's rows; without it the rows have no menu. */
  opener?: TreeOpener | undefined;
  /** A campaign's workspace, for its Work Owner and assistants: the Workspace tab and its files. */
  workspace?: { browser: FileBrowser; opener?: TreeOpener | undefined } | undefined;
  /**
   * What the Campaign Home tab shows: the Home of the campaign the chat belongs to. Undefined for
   * a chat of no campaign, which is then offered no Campaign Home choice either.
   */
  campaignHome?: ReactNode;
  /** Shown in an open Campaign Home tab while its campaign is not known: loading, or why not. */
  campaignHomeStatus?: ReactNode;
  /** What the Subagents tab shows: the active agent's dispatched subagents. */
  subagents?: ReactNode;
}) {
  const shown = open;
  useKnowledgePanel(api, knowledgeOwner, {
    tabs,
    open: shown,
    active,
    fileSubscription: browser.subscriptionId,
  });
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  const [hiddenFiles, setHiddenFiles] = useState(false);
  const [hiddenWorkspace, setHiddenWorkspace] = useState(false);
  // HTML files last shown as source, by tab kind and path; the others show as pages.
  const [sources, setSources] = useState<ReadonlySet<string>>(new Set());
  const showSource = (key: string, source: boolean) =>
    setSources((shown) => {
      const next = new Set(shown);
      if (source) next.add(key);
      else next.delete(key);
      return next;
    });
  const htmlView = (
    kind: "file" | "workspace-file",
    path: string,
    from: TreeOpener | undefined,
  ): HtmlView | undefined =>
    from?.preview && {
      source: sources.has(`${kind}:${path}`),
      onSource: (source) => showSource(`${kind}:${path}`, source),
      open: from.preview,
    };
  const views = useRef(new Map<number, { current: PreviewViewState | null }>());
  // File tabs share one editor: switching tabs swaps its model instead of building an editor.
  const [previewEditor] = useState(() => new PreviewEditorHost());
  useEffect(() => () => previewEditor.dispose(), [previewEditor]);
  const selected = activeSidecarTab(tabs);
  const selectedReview =
    selected?.kind === "revision"
      ? reviews.find((review) => review.id === selected.reviewId)
      : undefined;
  const ownChangedFiles = useMemo(
    () => (api && !sharedChangedFiles ? new ChangedFilesStore(api) : undefined),
    [api, sharedChangedFiles],
  );
  useEffect(() => () => ownChangedFiles?.dispose(), [ownChangedFiles]);
  const changedFiles = sharedChangedFiles ?? ownChangedFiles;
  if (
    (selected?.kind === "file" || selected?.kind === "workspace-file") &&
    !views.current.has(selected.id)
  )
    views.current.set(selected.id, { current: null });
  useEffect(() => {
    for (const id of views.current.keys()) {
      if (!tabs.entries.some((tab) => tab.id === id)) views.current.delete(id);
    }
  }, [tabs.entries]);

  const { name: viewLabel, emptyLabel, fileTitle } = sidecarPanelLabel(tabs);
  const panelTabs = useMemo(() => (fileTitle ? [{ id: 0, title: fileTitle }] : []), [fileTitle]);
  const act = onAction;
  const reading = active && shown && visible;
  const mounted = active && shown;
  const terminals = tabs.entries.filter(
    (tab): tab is Extract<FileTab, { kind: "terminal" }> => tab.kind === "terminal",
  );
  const hasChangesTab = tabs.entries.some((tab) => tab.kind === "changes");
  const isFilesKind =
    selected?.kind === "explorer" ||
    selected?.kind === "file" ||
    selected?.kind === "revision" ||
    selected?.kind === "application";

  return (
    <PanelShell
      id={panelId}
      name={viewLabel}
      emptyLabel={emptyLabel}
      tabs={panelTabs}
      selectedId={fileTitle ? 0 : null}
      open={shown}
      active={active}
    >
      {() => (
        <PreviewEditorContext value={previewEditor}>
          {changesContent && hasChangesTab && (
            <div className="file-panel-changes" hidden={selected?.kind !== "changes"}>
              {changesContent}
            </div>
          )}
          {terminals.map((terminalTab) => {
            const isSelectedTerminal = selected?.id === terminalTab.id;
            const resolvedTarget = terminalTab.target ?? terminalSource?.target ?? null;
            return (
              <div
                key={terminalTab.id}
                className="file-panel-terminal-slot"
                hidden={!isSelectedTerminal}
              >
                {api && resolvedTarget ? (
                  <TerminalPanel
                    api={api}
                    target={resolvedTarget}
                    label={terminalTab.label}
                    visible={reading && isSelectedTerminal}
                  />
                ) : isSelectedTerminal ? (
                  <p className="file-panel-empty" role="status">
                    {terminalSource?.unavailable ?? "No terminal is available for this chat."}
                  </p>
                ) : null}
              </div>
            );
          })}
          {targetLabel && isFilesKind && (
            <p className="file-target-label" role="note" aria-label="File target">
              Project files: {targetLabel}
            </p>
          )}
          {!selected ? (
            <SidecarNewTabPage
              choices={sidecarChoicesFor(!!workspace, campaignHome !== undefined)}
              onPick={(choice) => act(sidecarChoiceAction(choice, terminalSource))}
            />
          ) : selected.kind === "campaign-home" ? (
            <div className="chat-sidecar-campaign-home">{campaignHome ?? campaignHomeStatus}</div>
          ) : selected.kind === "subagents" ? (
            <div className="chat-sidecar-subagents">
              {subagents ?? <p className="file-panel-empty">No subagents yet.</p>}
            </div>
          ) : disabled && selected.kind !== "terminal" && selected.kind !== "recall" ? (
            <p className="file-panel-empty">Connect a database to use files.</p>
          ) : selected.kind === "terminal" ? null : selected.kind === "recall" ? (
            mounted && api ? (
              recallSource ? (
                <MemoryRecall
                  key={recallSource.owner}
                  api={api}
                  source={recallSource}
                  visible={visible}
                />
              ) : (
                <p role="status">Recall source history is unavailable.</p>
              )
            ) : null
          ) : selected.kind === "changes" ? (
            changesContent ? null : api && changedFiles ? (
              <ChangedFiles
                api={api}
                store={changedFiles}
                reviews={changeReviews}
                project={project}
                active={reading}
              />
            ) : changeReviews.length ? null : (
              <p className="file-panel-empty">No changes yet.</p>
            )
          ) : selected.kind === "workspace" || selected.kind === "workspace-file" ? (
            !workspace ? (
              <p className="file-panel-empty" role="status">
                This campaign's workspace is not available now.
              </p>
            ) : selected.kind === "workspace" ? (
              <FilesPage
                browser={workspace.browser}
                title="Workspace"
                treeLabel="Workspace files"
                onOpenProject={onOpenProject}
                active={active && shown}
                hidden={hiddenWorkspace}
                onHidden={setHiddenWorkspace}
                onOpenFile={(path) => {
                  workspace.browser.selectFile(path);
                  act({ type: "workspace-file", path });
                }}
                onPreviewFile={(path) => {
                  showSource(`workspace-file:${path}`, false);
                  workspace.browser.selectFile(path);
                  act({ type: "workspace-file", path });
                }}
                opener={workspace.opener}
              />
            ) : active && shown ? (
              <FileInspector
                browser={workspace.browser}
                viewState={views.current.get(selected.id)}
                html={htmlView("workspace-file", selected.path, workspace.opener)}
              />
            ) : null
          ) : selected.kind === "explorer" ? (
            <FilesPage
              browser={browser}
              onOpenProject={onOpenProject}
              active={active && shown}
              hidden={hiddenFiles}
              onHidden={setHiddenFiles}
              onOpenFile={(path) => {
                browser.selectFile(path);
                act({ type: "file", path });
              }}
              onPreviewFile={(path) => {
                showSource(`file:${path}`, false);
                browser.selectFile(path);
                act({ type: "file", path });
              }}
              opener={opener}
            />
          ) : selected.kind === "application" ? (
            api && mounted ? (
              <ReviewPreviewPanel api={api} preview={selected.preview} />
            ) : null
          ) : selected.kind === "revision" ? (
            selected.scope ? (
              api && mounted ? (
                <ReviewPreviewPanel
                  api={api}
                  preview={{
                    scope: selected.scope,
                    revisionId: selected.revisionId,
                    title: selected.title,
                    ...(selected.related ? { related: selected.related } : {}),
                  }}
                />
              ) : null
            ) : api && active && shown && selectedReview ? (
              <ReviewPanelLoader
                key={`${selected.reviewId}:${selected.revisionId}`}
                api={api}
                project={project}
                review={selectedReview}
                revisionId={selected.revisionId}
              />
            ) : selectedReview ? null : (
              <p role="status">Revision unavailable.</p>
            )
          ) : active && shown && selected.source && api ? (
            <ReviewFilePreview
              key={selected.id}
              api={api}
              project={project}
              address={selected.source}
              viewState={views.current.get(selected.id)}
            />
          ) : active && shown ? (
            <FileInspector
              browser={browser}
              viewState={views.current.get(selected.id)}
              reveal={selected}
              html={
                selected.root || selected.line ? undefined : htmlView("file", selected.path, opener)
              }
            />
          ) : null}
        </PreviewEditorContext>
      )}
    </PanelShell>
  );
}
