import { useEffect, useId, useState } from "react";
import type { ApplicationClient } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { FilePanel } from "./file-panel.js";
import { emptyFileTabs, type FileTabAction, updateFileTabs } from "./file-tabs.js";
import type { RecallSource } from "./memory-recall.js";
import { RelayChanges } from "./relay-changes.js";
import { useRelayFiles } from "./relay-files.js";
import type { ReviewPreview } from "./review-actions.js";
import type { ShownSnapshot } from "./shown-view.js";
import type { TerminalSource } from "./terminal-source.js";

/** Application-owned files never borrow a project's file context or database. */
export function RelayPanel({
  api,
  conversationId,
  generation,
  active,
  open,
  onOpen,
  snapshot,
  recallSource,
  terminalSource,
  revisionPreview,
}: {
  api: ApplicationClient;
  conversationId: string | undefined;
  generation?: number | undefined;
  active: boolean;
  open: boolean;
  onOpen(value: boolean): void;
  snapshot: ShownSnapshot | undefined;
  recallSource?: RecallSource | undefined;
  terminalSource?: TerminalSource | undefined;
  revisionPreview?: { id: number; preview: ReviewPreview } | undefined;
}) {
  const inactivePanelId = useId();
  const [tabs, setTabs] = useState(() => emptyFileTabs());
  const [root, setRoot] = useState("workspace");
  useEffect(() => {
    if (!revisionPreview) return;
    const { preview } = revisionPreview;
    if (
      preview.scope.kind !== "relay" ||
      preview.scope.conversationId !== conversationId ||
      preview.scope.generation !== generation
    )
      return;
    setTabs((tabs) =>
      updateFileTabs(
        tabs,
        preview.application
          ? { type: "application", preview }
          : {
              type: "revision",
              reviewId: preview.scope.reviewId,
              revisionId: preview.revisionId,
              title: preview.title,
              scope: preview.scope,
              ...(preview.related ? { related: preview.related } : {}),
            },
      ),
    );
  }, [revisionPreview, conversationId, generation]);
  const act = (action: FileTabAction) => {
    const next = updateFileTabs(tabs, action);
    setTabs(next);
    return next.active;
  };
  const selected = tabs.entries.find((tab) => tab.id === tabs.active);
  const browser = useRelayFiles(
    api,
    snapshot,
    root,
    tabs.entries.some((tab) => tab.kind === "explorer" || tab.kind === "file"),
    active && open && (selected?.kind === "explorer" || selected?.kind === "file"),
    selected?.kind === "file" ? selected.path : null,
    (root) => {
      setRoot(root);
      setTabs((tabs) =>
        updateFileTabs(
          {
            ...tabs,
            entries: tabs.entries.filter(
              (tab) =>
                tab.kind === "changes" ||
                tab.kind === "recall" ||
                tab.kind === "revision" ||
                tab.kind === "application" ||
                tab.kind === "terminal",
            ),
            active: null,
          },
          { type: "browse" },
        ),
      );
    },
  );
  return (
    <section className="project-file-panel-scope" hidden={!active}>
      <FilePanel
        panelId={
          active
            ? snapshot?.chat.customAgentId
              ? `relay-panel-${conversationId}`
              : "relay-panel"
            : inactivePanelId
        }
        tabs={tabs}
        onAction={act}
        browser={browser}
        open={open}
        active={active}
        onToggle={() => onOpen(!open)}
        onOpenProject={() => {}}
        api={api}
        recallSource={recallSource}
        terminalSource={terminalSource}
        knowledgeOwner={
          conversationId && generation !== undefined
            ? { kind: "relay", conversationId, generation }
            : undefined
        }
        changesContent={
          <RelayChanges
            api={api}
            snapshot={snapshot}
            active={active && open && selected?.kind === "changes"}
          />
        }
        emptyContent={
          <AppButton
            type="button"
            className="file-open-link"
            onClick={() => act({ type: "changes" })}
          >
            Open Changes
          </AppButton>
        }
      />
    </section>
  );
}
