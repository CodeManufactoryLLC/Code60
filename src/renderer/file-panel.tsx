import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ApplicationClient, KnowledgeOwner, ReviewSummary } from "../bridge/index.js";
import { ChangedFilesStore } from "./changed-files.js";
import { ChangedFiles } from "./changed-files-view.js";
import { chatViewLabel, type FileTabAction, type FileTabs, fileTabViews } from "./file-tabs.js";
import { type FileBrowser, FileInspector, FilesPage } from "./files.js";
import { FilesView } from "./files-view.js";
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
}) {
  const view = tabs.view;
  // `open` lets the chat's views show at all; the chat's own view leaves its area to the chat.
  const shown = open && view !== "chat";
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
  const views = useRef(new Map<number, { current: PreviewViewState | null }>());
  // File tabs share one editor: switching tabs swaps its model instead of building an editor.
  const [previewEditor] = useState(() => new PreviewEditorHost());
  useEffect(() => () => previewEditor.dispose(), [previewEditor]);
  const selected = tabs.entries.find((tab) => tab.id === tabs.active);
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
  if (selected?.kind === "file" && !views.current.has(selected.id))
    views.current.set(selected.id, { current: null });
  useEffect(() => {
    for (const id of views.current.keys()) {
      if (!tabs.entries.some((tab) => tab.id === id)) views.current.delete(id);
    }
  }, [tabs.entries]);
  // The area is named for its view, and for the file the Files view shows: "Files: main.ts".
  const viewLabel = chatViewLabel(view);
  const fileTitle =
    view === "files" && selected
      ? fileTabViews(tabs.entries).find((tab) => tab.id === selected.id)?.title
      : undefined;
  const panelTabs = useMemo(() => (fileTitle ? [{ id: 0, title: fileTitle }] : []), [fileTitle]);
  const act = onAction;
  const reading = active && shown && visible;
  // Views without their own polling stay mounted while the window is hidden, so returning shows
  // them as they were instead of building them again.
  const mounted = active && shown;
  const terminal = tabs.terminal;
  return (
    <PanelShell
      id={panelId}
      name={viewLabel}
      emptyLabel={viewLabel}
      tabs={panelTabs}
      selectedId={fileTitle ? 0 : null}
      open={shown}
      active={active}
    >
      {(focusContent) => (
        <PreviewEditorContext value={previewEditor}>
          {changesContent && (
            <div className="file-panel-changes" hidden={view !== "changes"}>
              {changesContent}
            </div>
          )}
          {api && terminal && (
            <div className="file-panel-terminal-slot" hidden={view !== "terminal"}>
              <TerminalPanel
                api={api}
                target={terminal.target}
                label={terminal.label}
                visible={reading && view === "terminal"}
              />
            </div>
          )}
          {targetLabel && view === "files" && (
            <p className="file-target-label" role="note" aria-label="File target">
              Project files: {targetLabel}
            </p>
          )}
          {disabled && view !== "chat" ? (
            <p className="file-panel-empty">Connect a database to use files.</p>
          ) : view === "terminal" ? (
            terminal ? null : (
              <p className="file-panel-empty" role="status">
                {terminalSource?.unavailable ?? "No terminal is available for this chat."}
              </p>
            )
          ) : view === "recall" ? (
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
          ) : view === "changes" ? (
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
          ) : view === "files" ? (
            <FilesView
              tabs={tabs}
              onAction={(action) => {
                focusContent();
                act(action);
              }}
            >
              {!selected ? (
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
                <FileInspector browser={browser} viewState={views.current.get(selected.id)} />
              ) : null}
            </FilesView>
          ) : null}
        </PreviewEditorContext>
      )}
    </PanelShell>
  );
}
