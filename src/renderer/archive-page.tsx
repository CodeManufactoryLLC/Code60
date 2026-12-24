import {
  OverflowMenu,
  OverflowMenuItem,
  Search,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import { useCallback, useEffect, useId, useState } from "react";
import type {
  ApplicationClient,
  ArchivedItem,
  ArchiveList,
  ArchiveOpenTarget,
} from "../bridge/index.js";
import {
  ALL_PROJECTS,
  bothText,
  deleteText,
  emptyText,
  kindLabel,
  needsCampaign,
  projectChoices,
  projectName,
  shownItems,
} from "./archive-model.js";
import { Button } from "./carbon/button.js";
import { Select } from "./carbon/fields.js";
import { formatDateTime } from "./date-format.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { Modal } from "./modal.js";
import type { ToastMessage, ToastTone } from "./overlays.js";
import { RefreshAction } from "./refresh-action.js";
import { SettingsHeader } from "./settings-layout.js";

export type ArchiveApi = Pick<
  ApplicationClient,
  "archiveList" | "archiveRestore" | "archiveDelete"
>;

/** Where Open in a restore toast goes: the item, and its project's folder when it has one. */
export type OpenRestored = (target: ArchiveOpenTarget, project: string | undefined) => void;

type Notify = (text: string, tone?: ToastTone, action?: ToastMessage["action"]) => void;

interface ArchiveActionPorts {
  api: ArchiveApi;
  databaseEpoch: number | undefined;
  notify: Notify;
  onOpen: OpenRestored;
  /** Reads the list again, so a restored or deleted item leaves it (REQ-006, REQ-011). */
  reload(): Promise<void>;
}

const identity = (item: ArchivedItem, databaseEpoch: number | undefined) => ({
  kind: item.kind,
  id: item.id,
  projectId: item.project?.id ?? null,
  ...(databaseEpoch === undefined ? {} : { databaseEpoch }),
});

/**
 * What Restore and Delete do. Restore shows a toast that names the item with Open (REQ-007); a
 * delete that left something behind returns what, so the page can say so.
 */
export function archiveActions({ api, databaseEpoch, notify, onOpen, reload }: ArchiveActionPorts) {
  return {
    async restore(item: ArchivedItem, withCampaign: boolean): Promise<void> {
      if (!api.archiveRestore) throw new Error("Could not restore the item. Reload the page.");
      const restored = await api.archiveRestore({ ...identity(item, databaseEpoch), withCampaign });
      await reload();
      notify(`Restored ${restored.name}.`, "success", {
        label: "Open",
        run: () => onOpen(restored.open, item.project?.path),
      });
    },
    async remove(item: ArchivedItem): Promise<string[]> {
      if (!api.archiveDelete) throw new Error("Could not delete the item. Reload the page.");
      const { notRemoved } = await api.archiveDelete(identity(item, databaseEpoch));
      await reload();
      notify(
        notRemoved.length ? `Deleted ${item.name}, but not everything.` : `Deleted ${item.name}.`,
        notRemoved.length ? "warning" : "success",
      );
      return notRemoved;
    },
  };
}

type Confirm = { type: "delete" | "both"; item: ArchivedItem };

/** What the Archive page shows, and what each of its controls asks for. */
export interface ArchiveViewProps {
  id: string;
  list: ArchiveList | null;
  error: string;
  loading: boolean;
  busy: boolean;
  lastCheckedAt: number | null;
  project: string;
  query: string;
  confirm: Confirm | undefined;
  /** What a delete could not remove. */
  left: { name: string; lines: string[] } | undefined;
  onProject(project: string): void;
  onQuery(query: string): void;
  onRefresh(): void;
  /** Restore; `withCampaign` once the person agreed to restore its campaign too. */
  onRestore(item: ArchivedItem, withCampaign: boolean): void;
  onAskDelete(item: ArchivedItem): void;
  onDelete(item: ArchivedItem): void;
  onCancel(): void;
}

/** The Archive page's content, without state of its own. */
export function ArchiveView({
  id,
  list,
  error,
  loading,
  busy,
  lastCheckedAt,
  project,
  query,
  confirm,
  left,
  onProject,
  onQuery,
  onRefresh,
  onRestore,
  onAskDelete,
  onDelete,
  onCancel,
}: ArchiveViewProps) {
  const items = list?.items ?? [];
  const choices = projectChoices(items);
  // A project that no longer has archived items is not offered; the filter goes back to all.
  const chosen = choices.some((choice) => choice.id === project) ? project : ALL_PROJECTS;
  const shown = shownItems(items, chosen, query);
  return (
    <section className="settings-section archive-page" aria-labelledby={`${id}-archive`}>
      <SettingsHeader
        page="archive"
        id={`${id}-archive`}
        actionBarItems={
          <RefreshAction
            lastCheckedAt={lastCheckedAt}
            busy={loading}
            disabled={busy}
            onRefresh={onRefresh}
          />
        }
      />
      {error && <ErrorNotice title="Could not load the archive." message={error} />}
      {list?.problems.map((problem) => (
        <ErrorNotice key={problem} title="Could not read everything." message={problem} />
      ))}
      {left && (
        <ErrorNotice title={`Could not remove everything of ${left.name}.`}>
          <ul className="archive-left">
            {left.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </ErrorNotice>
      )}
      <div className="archive-controls">
        <div className="archive-project">
          <Select
            labelText="Project"
            value={chosen}
            onChange={(event) => onProject(event.target.value)}
          >
            <option value={ALL_PROJECTS}>All projects</option>
            {choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="archive-search">
          <Search
            id={`${id}-search`}
            size="md"
            labelText="Search"
            placeholder="Search by name"
            closeButtonLabelText="Clear search"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onClear={() => onQuery("")}
          />
        </div>
      </div>
      <TableContainer>
        <Table size="md" aria-label="Archived items">
          <TableHead>
            <TableRow>
              <TableHeader>Name</TableHeader>
              <TableHeader>Kind</TableHeader>
              <TableHeader>Project</TableHeader>
              <TableHeader>Archived</TableHeader>
              <TableHeader>
                <span className="cds--visually-hidden">Actions</span>
              </TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list && shown.length === 0 && (
              <TableRow>
                <TableCell colSpan={5}>{emptyText(items.length)}</TableCell>
              </TableRow>
            )}
            {shown.map((item) => (
              <TableRow key={`${item.kind}:${item.project?.id ?? ""}:${item.id}`}>
                <TableCell>
                  <span className="archive-name">{item.name}</span>
                  {item.campaign && (
                    <span className="archive-detail">Campaign: {item.campaign.name}</span>
                  )}
                </TableCell>
                <TableCell>{kindLabel(item)}</TableCell>
                <TableCell>
                  {projectName(item)}
                  {item.folderMissing && (
                    <span className="archive-detail archive-missing">
                      Project folder is missing
                    </span>
                  )}
                </TableCell>
                <TableCell>{formatDateTime(item.archivedAt, { empty: "Unknown" })}</TableCell>
                <TableCell className="cds--table-column-menu">
                  <OverflowMenu
                    aria-label={`Actions for ${item.name}`}
                    iconDescription={`Actions for ${item.name}`}
                    flipped
                    size="sm"
                    disabled={busy}
                  >
                    <OverflowMenuItem
                      itemText="Restore"
                      disabled={item.folderMissing}
                      onClick={() => onRestore(item, false)}
                    />
                    <OverflowMenuItem
                      itemText="Delete"
                      isDelete
                      hasDivider
                      onClick={() => onAskDelete(item)}
                    />
                  </OverflowMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {confirm?.type === "delete" && (
        <Modal
          title={`Delete ${confirm.item.name}?`}
          size="sm"
          busy={busy}
          initialFocus="[data-archive-cancel]"
          onClose={onCancel}
          footer={
            <>
              <Button variant="secondary" data-archive-cancel="" disabled={busy} onClick={onCancel}>
                Cancel
              </Button>
              <Button
                className="destructive"
                disabled={busy}
                onClick={() => onDelete(confirm.item)}
              >
                Delete
              </Button>
            </>
          }
        >
          <p>{deleteText(confirm.item)}</p>
        </Modal>
      )}
      {confirm?.type === "both" && (
        <Modal
          title={`Restore ${confirm.item.campaign?.name ?? "its campaign"} too?`}
          size="sm"
          busy={busy}
          onClose={onCancel}
          footer={
            <>
              <Button variant="secondary" disabled={busy} onClick={onCancel}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => onRestore(confirm.item, true)}
              >
                Restore both
              </Button>
            </>
          }
        >
          <p>{bothText(confirm.item)}</p>
        </Modal>
      )}
    </section>
  );
}

/** Settings, Archive: every archived item in one list, to restore or delete (REQ-001). */
export function ArchivePage({
  api,
  active,
  databaseEpoch,
  notify,
  onOpen,
}: {
  api: ArchiveApi;
  active: boolean;
  databaseEpoch: number | undefined;
  notify: Notify;
  onOpen: OpenRestored;
}) {
  const id = useId();
  const [list, setList] = useState<ArchiveList | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [project, setProject] = useState(ALL_PROJECTS);
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState<Confirm>();
  const [left, setLeft] = useState<{ name: string; lines: string[] }>();

  const load = useCallback(async () => {
    if (!api.archiveList) return;
    setLoading(true);
    try {
      setList(await api.archiveList());
      setError("");
      setLastCheckedAt(Date.now());
    } catch (cause) {
      setError(errorMessage(cause, "Could not load the archive."));
    } finally {
      setLoading(false);
    }
  }, [api]);
  // Read each time the page is shown, never in the background.
  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const actions = archiveActions({ api, databaseEpoch, notify, onOpen, reload: load });
  const run = async (operation: () => Promise<void>, failure: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
    } catch (cause) {
      notify(errorMessage(cause, failure), "error");
    } finally {
      setBusy(false);
      setConfirm(undefined);
    }
  };
  return (
    <ArchiveView
      {...{ id, list, error, loading, busy, lastCheckedAt, project, query, confirm, left }}
      onProject={setProject}
      onQuery={setQuery}
      onRefresh={() => void load()}
      onRestore={(item, withCampaign) => {
        // An item of an archived campaign asks first (REQ-017); Cancel leaves both (REQ-019).
        if (needsCampaign(item) && !withCampaign) return setConfirm({ type: "both", item });
        void run(() => actions.restore(item, withCampaign), `Could not restore ${item.name}.`);
      }}
      onAskDelete={(item) => setConfirm({ type: "delete", item })}
      onDelete={(item) =>
        void run(async () => {
          const lines = await actions.remove(item);
          setLeft(lines.length ? { name: item.name, lines } : undefined);
        }, `Could not delete ${item.name}.`)
      }
      onCancel={() => setConfirm(undefined)}
    />
  );
}
