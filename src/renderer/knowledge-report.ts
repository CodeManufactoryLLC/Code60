import { useEffect, useState } from "react";
import {
  type ApplicationClient,
  isKnowledgeRelativePath,
  KNOWLEDGE_LIMITS,
  type KnowledgeOwner,
  type KnowledgeReport,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { useConnectionState } from "./connection-state.js";
import { type FileTab, type FileTabs, viewTabIds } from "./file-tabs.js";
import type { PageId, SettingsSectionId } from "./navigation.js";

type View = KnowledgeReport["view"];
type ReportedTab = Extract<View, { kind: "panel" }>["tabs"][number];

// One renderer generation per active connection epoch; reconnect without detach keeps the same
// backend renderer and its sequence high-water marks, so `sequence` stays monotonic.
let renderer: Promise<string | null> | undefined;
let sequence = 0;
let lastEpoch = 0;

function syncEpoch(epoch: number): void {
  if (epoch === lastEpoch) return;
  lastEpoch = epoch;
  renderer = undefined;
}

/** Presentation-only metadata. Main validates and ignores it for authority. */
function report(api: ApplicationClient | undefined, view: View): void {
  if (!api?.reportKnowledge || !api.knowledgeRenderer) return;
  if (!renderer) renderer = api.knowledgeRenderer().catch(() => null);
  const activeRenderer = renderer;
  const order = ++sequence;
  void activeRenderer
    .then((id) => {
      if (id) return api.reportKnowledge?.({ renderer: id, sequence: order, view });
      if (renderer === activeRenderer) renderer = undefined;
    })
    .catch(() => {
      // A stale owner or renderer generation means the main process already discarded this view.
      // Clear cached renderer so subsequent reports fetch the rotated generation cleanly.
      if (renderer === activeRenderer) renderer = undefined;
    });
}

function reportedTab(tab: FileTab): ReportedTab | null {
  if (tab.kind === "file")
    return isKnowledgeRelativePath(tab.path)
      ? { id: tab.id, kind: "file", path: tab.path, savedRevision: tab.source !== undefined }
      : null;
  if (tab.kind === "revision")
    return { id: tab.id, kind: "revision", reviewId: tab.reviewId, revisionId: tab.revisionId };
  return { id: tab.id, kind: tab.kind };
}

/** The tab id a chat's shown view is reported as, or null while the conversation shows. */
function selectedTab(tabs: FileTabs): number | null {
  if (tabs.view === "files") return tabs.active ?? viewTabIds.explorer;
  return tabs.view === "chat" ? null : viewTabIds[tabs.view];
}

export function useKnowledgeNavigation(
  api: ApplicationClient,
  view: {
    page: PageId;
    settingsSection: SettingsSectionId | null;
    splash: boolean;
    workerId: string | undefined;
    theme: "light" | "dark" | "system";
  },
): void {
  const { page, settingsSection, splash, workerId, theme } = view;
  const { connected, epoch } = useConnectionState();
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    if (!connected) return;
    syncEpoch(epoch);
    report(api, {
      kind: "navigation",
      page,
      settingsSection,
      splash,
      visible,
      workerId: workerId && workerId.length <= 256 ? workerId : null,
      theme,
    });
  }, [api, page, settingsSection, splash, visible, workerId, theme, connected, epoch]);
}

/** Bounded presentation summary; unsupported file paths are omitted and marked incomplete. */
/**
 * Bounded presentation summary; unsupported file paths are omitted and marked incomplete. The
 * chat's views are reported as tabs too: Changes, Explorer and Memory Recall always, a terminal
 * once opened.
 */
export function panelReport(tabs: FileTabs) {
  const views: ReportedTab[] = [
    { id: viewTabIds.changes, kind: "changes" },
    { id: viewTabIds.explorer, kind: "explorer" },
    { id: viewTabIds.recall, kind: "recall" },
    ...(tabs.terminal ? [{ id: viewTabIds.terminal, kind: "terminal" as const }] : []),
  ];
  const files = tabs.entries.slice(0, KNOWLEDGE_LIMITS.tabs - views.length);
  const reported = [...views, ...files.flatMap((tab) => reportedTab(tab) ?? [])];
  const selected = selectedTab(tabs);
  return {
    tabs: reported,
    selected: reported.some((tab) => tab.id === selected) ? selected : null,
    incomplete: reported.length !== views.length + tabs.entries.length,
  };
}

export function useKnowledgePanel(
  api: ApplicationClient | undefined,
  owner: KnowledgeOwner | undefined,
  panel: { tabs: FileTabs; open: boolean; active: boolean; fileSubscription?: string | undefined },
): void {
  const [id] = useState(() => randomId());
  const { connected, epoch } = useConnectionState();
  const { tabs, open, active, fileSubscription } = panel;
  const ownerKey = owner && JSON.stringify(owner);
  // biome-ignore lint/correctness/useExhaustiveDependencies: ownerKey canonically identifies owner.
  useEffect(() => {
    if (!owner || !connected) return;
    syncEpoch(epoch);
    report(api, {
      kind: "panel",
      id,
      owner,
      active,
      open,
      ...(fileSubscription ? { fileSubscription } : {}),
      ...panelReport(tabs),
    });
  }, [api, id, ownerKey, tabs, open, active, fileSubscription, connected, epoch]);
  useEffect(() => {
    if (ownerKey) return () => report(api, { kind: "remove", id });
  }, [api, id, ownerKey]);
}
