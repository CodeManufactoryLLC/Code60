import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApplicationClient,
  KnowledgeOwner,
  PlanSummary,
  ReviewSummary,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { ChangedFilesStore } from "./changed-files.js";
import { ChangedFiles } from "./changed-files-view.js";
import { type FileTabAction, type FileTabs, fileMainViews, fileTabLabel } from "./file-tabs.js";
import { type FileBrowser, FileInspector, FilesPage } from "./files.js";
import { useKnowledgePanel } from "./knowledge-report.js";
import { MemoryRecall, type RecallSource } from "./memory-recall.js";
import type { PreviewViewState } from "./monaco-preview.js";
import { type PanelPage, PanelShell } from "./panel-shell.js";
import { PlanPanelLoader } from "./plan-panel.js";
import { ReviewFilePreview } from "./review-content.js";
import { ReviewPanelLoader } from "./review-panel.js";
import { ReviewPreviewPanel } from "./review-preview.js";
import { TerminalPanel } from "./terminal-panel.js";
import type { TerminalSource } from "./terminal-source.js";

export function FilePanel({
  tabs,
  onAction,
  browser,
  open,
  active,
  onOpenProject,
  onToggle,
  disabled = false,
  api,
  reviews = [],
  changesReviews = reviews,
  plans = [],
  project = "",
  currentChat,
  viewPlan,
  onViewPlan,
  panelId = "chat-file-panel",
  targetLabel,
  emptyContent,
  changesContent,
  knowledgeOwner,
  recallSource,
  terminalSource,
  changedFiles: sharedChangedFiles,
}: {
  tabs: FileTabs;
  onAction(action: FileTabAction): void;
  browser: FileBrowser;
  open: boolean;
  active: boolean;
  onOpenProject(): void;
  onToggle(): void;
  disabled?: boolean;
  api?: ApplicationClient;
  reviews?: ReviewSummary[];
  /** The reviews the Changes tab counts; `reviews` when unset. Revision tabs read `reviews`. */
  changesReviews?: readonly ReviewSummary[];
  plans?: PlanSummary[];
  project?: string;
  currentChat?: string | undefined;
  viewPlan?: PlanSummary | undefined;
  onViewPlan?: (() => void) | undefined;
  panelId?: string;
  targetLabel?: string | undefined;
  emptyContent?: ReactNode;
  changesContent?: ReactNode;
  knowledgeOwner?: KnowledgeOwner | undefined;
  recallSource?: RecallSource | undefined;
  terminalSource?: TerminalSource | undefined;
  /** The session's Changes store, shared with the chat's changes tag; otherwise the panel owns one. */
  changedFiles?: ChangedFilesStore | undefined;
}) {
  useKnowledgePanel(api, knowledgeOwner, {
    tabs,
    open,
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
  const selected = tabs.entries.find((tab) => tab.id === tabs.active);
  const currentPlan = viewPlan ?? plans.filter((plan) => plan.chatId === currentChat).at(-1);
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
  const panelTabs = useMemo(
    () =>
      tabs.entries.map((tab) => ({
        id: tab.id,
        label: fileTabLabel(tab, tabs.entries),
        title: tab.kind === "file" ? tab.path : fileTabLabel(tab, tabs.entries),
        closeButton:
          tab.kind === "file" ||
          tab.kind === "plan" ||
          tab.kind === "revision" ||
          tab.kind === "application" ||
          tab.kind === "terminal",
        icon:
          tab.kind === "changes" || tab.kind === "explorer" || tab.kind === "recall"
            ? fileMainViews[tab.kind].icon
            : tab.kind === "terminal"
              ? ("terminal" as const)
              : tab.kind === "revision"
                ? ("file--diff" as const)
                : ("document" as const),
      })),
    [tabs.entries],
  );
  const act = onAction;
  // Offer unopened destinations without mounting readers or changing stored tabs.
  const pages: PanelPage[] = [];
  for (const kind of ["explorer", "changes", "recall"] as const) {
    const { label, icon } = fileMainViews[kind];
    if (!tabs.entries.some((tab) => tab.kind === kind))
      pages.push({
        id: `page-${kind}`,
        label,
        icon,
        select: () => {
          act({ type: kind });
        },
      });
  }
  if (terminalSource?.target) {
    const target = terminalSource.target;
    const label = terminalSource.label;
    pages.push({
      id: "page-terminal",
      label: "Terminal",
      icon: "terminal",
      select: () => {
        act({ type: "terminal", target, label });
      },
    });
  }
  const terminalTabs = tabs.entries.filter(
    (tab): tab is Extract<FileTabs["entries"][number], { kind: "terminal" }> =>
      tab.kind === "terminal",
  );
  return (
    <PanelShell
      disabled={disabled}
      id={panelId}
      name="Files"
      emptyLabel="Open files"
      tabs={panelTabs}
      pages={pages}
      selectedId={tabs.active}
      onAction={(action) => act(action.type === "add" ? { type: "blank" } : action)}
      open={open}
      active={active}
      onToggle={onToggle}
    >
      {(focusActiveTab) => (
        <>
          {changesContent && (
            <div className="file-panel-changes" hidden={selected?.kind !== "changes"}>
              {changesContent}
            </div>
          )}
          {api &&
            terminalTabs.map((tab) => (
              <div
                key={`terminal-${tab.id}`}
                className="file-panel-terminal-slot"
                hidden={selected?.id !== tab.id}
              >
                <TerminalPanel
                  api={api}
                  target={tab.target}
                  label={tab.label}
                  visible={active && open && visible && selected?.id === tab.id}
                />
              </div>
            ))}
          {targetLabel && (selected?.kind === "explorer" || selected?.kind === "file") && (
            <p className="file-target-label" role="note" aria-label="File target">
              Project files: {targetLabel}
            </p>
          )}
          {disabled ? (
            <p className="file-panel-empty">Connect a database to use files.</p>
          ) : !selected || selected.kind === "blank" ? (
            <div className="file-panel-empty">
              <div className="file-panel-empty-actions">
                {emptyContent}
                {currentPlan && (
                  <AppButton
                    type="button"
                    className="file-open-link"
                    onClick={() => {
                      if (onViewPlan) onViewPlan();
                      else {
                        focusActiveTab();
                        act({ type: "plan", planId: currentPlan.id, title: currentPlan.title });
                      }
                    }}
                  >
                    View Plan
                  </AppButton>
                )}
                <AppButton
                  type="button"
                  className="file-open-link"
                  onClick={() => {
                    focusActiveTab();
                    act({ type: "explorer" });
                  }}
                >
                  Open Files
                </AppButton>
                <AppButton
                  type="button"
                  className="file-open-link"
                  onClick={() => {
                    focusActiveTab();
                    act({ type: "recall" });
                  }}
                >
                  Open Memory Recall
                </AppButton>
                {terminalSource && (
                  <AppButton
                    type="button"
                    className="file-open-link"
                    disabled={!terminalSource.target}
                    title={terminalSource.unavailable}
                    onClick={() => {
                      if (!terminalSource.target) return;
                      focusActiveTab();
                      act({
                        type: "terminal",
                        target: terminalSource.target,
                        label: terminalSource.label,
                      });
                    }}
                  >
                    Open Terminal
                  </AppButton>
                )}
              </div>
            </div>
          ) : selected.kind === "terminal" ? null : selected.kind === "recall" ? (
            active && open && visible && api ? (
              recallSource ? (
                <MemoryRecall key={recallSource.owner} api={api} source={recallSource} />
              ) : (
                <p role="status">Recall source history is unavailable.</p>
              )
            ) : null
          ) : selected.kind === "plan" ? (
            api && active && open && plans.some((plan) => plan.id === selected.planId) ? (
              <PlanPanelLoader
                key={selected.planId}
                api={api}
                summary={plans.find((plan) => plan.id === selected.planId) as PlanSummary}
                currentChat={currentChat}
                project={project || null}
              />
            ) : (
              <p role="status">Plan conversation unavailable.</p>
            )
          ) : selected.kind === "changes" ? (
            changesContent ? null : api && changedFiles ? (
              <ChangedFiles
                api={api}
                store={changedFiles}
                reviews={changesReviews}
                project={project}
                active={active && open && visible}
              />
            ) : changesReviews.length ? null : (
              <p className="file-panel-empty">No changes yet.</p>
            )
          ) : selected.kind === "application" ? (
            api && active && open && visible ? (
              <ReviewPreviewPanel api={api} preview={selected.preview} />
            ) : null
          ) : selected.kind === "revision" ? (
            selected.scope ? (
              api && active && open && visible ? (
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
            ) : api && active && open && selectedReview ? (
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
          ) : selected.kind === "explorer" ? (
            <FilesPage
              key={selected.id}
              browser={browser}
              onOpenProject={onOpenProject}
              active={active && open}
              hidden={hiddenFiles}
              onHidden={setHiddenFiles}
              onOpenFile={(path) => {
                focusActiveTab();
                browser.selectFile(path);
                act({ type: "file", path });
              }}
            />
          ) : active && open && selected.kind === "file" && selected.source && api ? (
            <ReviewFilePreview
              key={selected.id}
              api={api}
              project={project}
              address={selected.source}
              viewState={views.current.get(selected.id)}
            />
          ) : active && open ? (
            <FileInspector
              key={selected.id}
              browser={browser}
              viewState={views.current.get(selected.id)}
            />
          ) : null}
        </>
      )}
    </PanelShell>
  );
}
