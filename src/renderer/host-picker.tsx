import { Button } from "@carbon/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ListBox, ListBoxItem } from "react-aria-components/ListBox";
import type { BrowserSession, Choice, Choices, Interaction } from "../bridge/index.js";
import { browserRequest } from "./browser-client.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";

type Visit = {
  directory?: string | undefined;
  index?: number;
  createDirectory?: string;
  filter?: string | undefined;
  filterOnly?: boolean;
  showHidden?: boolean | undefined;
  offset?: number | undefined;
  append?: boolean;
  rootsView?: boolean;
};

type HistoryEntry = {
  directory?: string | undefined;
  rootsView?: boolean;
};

type Listing = {
  choices: Choices;
  history: HistoryEntry[];
  index: number;
  directoryKey: string;
  serverFiltered: boolean;
};

export interface HostPickerAnswerOptions {
  disableAutoApprove?: boolean;
  acknowledgeWarning?: boolean;
}

const validName = (name: string) =>
  !!name.trim() &&
  name !== "." &&
  name !== ".." &&
  !/[/\\]/.test(name) &&
  ![...name].some((c) => (c.codePointAt(0) ?? 0) < 32);

export function isRowDisabled(entry: Choice): boolean {
  return Boolean(
    entry.unavailable || entry.kind === "symlink-outside-root" || entry.restriction === "blocked",
  );
}

export function rowMetadataLabels(entry: Choice): string[] {
  const labels: string[] = [];
  if (entry.unavailable) {
    labels.push("Unavailable");
    return labels;
  }
  if (entry.kind === "symlink-outside-root") {
    labels.push("Outside roots");
    return labels;
  }
  if (entry.kind === "symlink-in-root") labels.push("Symlink");
  if (entry.restriction === "blocked" || entry.restriction === "warn") labels.push("Restricted");
  if (entry.access === "denied") labels.push("No access");
  if (entry.isGitRepo) labels.push("Git");
  if (entry.alreadyOpen) labels.push("Open");
  return labels;
}

export function rowIconName(entry: Choice) {
  if (entry.unavailable || entry.access === "denied" || entry.restriction === "blocked") {
    return "locked" as const;
  }
  if (entry.kind === "symlink-in-root" || entry.kind === "symlink-outside-root") {
    return "link" as const;
  }
  return entry.directory ? ("folder" as const) : ("document" as const);
}

export function targetDisplayPath(
  choices: Choices | undefined,
  item: Choice | undefined,
): string | null {
  if (!choices) return null;
  if (!item) return choices.isRootsView ? null : choices.directory;
  if (choices.isRootsView) return item.name;
  const base = choices.directory.endsWith("/") ? choices.directory.slice(0, -1) : choices.directory;
  return `${base}/${item.name}`;
}

export default function HostPicker({
  session,
  interaction,
  busy,
  error,
  answer,
}: {
  session: BrowserSession;
  interaction: Interaction;
  busy: boolean;
  error: string;
  answer(
    accepted: boolean,
    choice?: string,
    filename?: string,
    options?: HostPickerAnswerOptions,
  ): Promise<void>;
}) {
  const [listing, setListing] = useState<Listing>();
  const [selected, select] = useState<string>();
  const [folderName, setFolderName] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(interaction.picker !== "folder");
  const [rootsPanelOpen, setRootsPanelOpen] = useState(false);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [disableAutoApprove, setDisableAutoApprove] = useState(false);
  const [ackedTargetId, setAckedTargetId] = useState<string | null>(null);
  const [filename, setFilename] = useState("code60.sqlite");
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ message: string; visit: Visit }>();
  const [showAnswerError, setShowAnswerError] = useState(false);
  const generation = useRef(0);
  const pending = useRef(false);
  const formInput = useRef<HTMLInputElement>(null);
  const newFolder = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const touch = useRef(false);
  const lastFocusedDir = useRef<string | undefined>(undefined);
  const showHiddenRef = useRef(showHidden);
  showHiddenRef.current = showHidden;

  const load = useCallback(
    async (visit: Visit) => {
      if (pending.current && !visit.filterOnly) return;
      pending.current = true;
      const token = ++generation.current;
      setLoading(true);
      setFailure(undefined);
      setShowAnswerError(false);
      if (!visit.filterOnly && !visit.append) setFilter("");
      const effectiveHidden = visit.showHidden ?? showHiddenRef.current;
      try {
        const trimmedFilter = visit.filter?.trim();
        const choices = await browserRequest<Choices>("/api/chooser", session, {
          id: interaction.id,
          ...(visit.directory ? { directory: visit.directory } : {}),
          ...(visit.createDirectory ? { createDirectory: visit.createDirectory } : {}),
          ...(trimmedFilter ? { filter: trimmedFilter } : {}),
          showHidden: effectiveHidden,
          ...(visit.offset ? { offset: visit.offset } : {}),
          ...(visit.rootsView ? { rootsView: true } : {}),
        });
        if (generation.current !== token) return;
        if (choices.showHidden !== undefined) setShowHidden(choices.showHidden);
        const currentEntryId = choices.entries.find((entry) => entry.name === ".")?.id;
        setListing((previous) => {
          if (previous && visit.append) {
            const existingIds = new Set(previous.choices.entries.map((entry) => entry.id));
            const appended = choices.entries.filter(
              (entry) => entry.name !== "." && entry.name !== ".." && !existingIds.has(entry.id),
            );
            return {
              ...previous,
              choices: {
                ...choices,
                entries: [...previous.choices.entries, ...appended],
              },
            };
          }
          if (previous && visit.filterOnly) {
            return {
              ...previous,
              choices,
              serverFiltered: Boolean(trimmedFilter),
            };
          }
          if (previous && visit.index !== undefined)
            return {
              choices,
              history: previous.history,
              index: visit.index,
              directoryKey: choices.directory,
              serverFiltered: false,
            };
          const history = previous ? previous.history.slice(0, previous.index + 1) : [];
          history.push(choices.isRootsView ? { rootsView: true } : { directory: currentEntryId });
          return {
            choices,
            history,
            index: history.length - 1,
            directoryKey: choices.directory,
            serverFiltered: false,
          };
        });
        if (!visit.append) select(undefined);
        if (!visit.filterOnly && !visit.append) setFolderName(null);
      } catch (cause) {
        if (generation.current === token)
          setFailure({
            message: cause instanceof Error ? cause.message : "Could not list this folder.",
            visit,
          });
      } finally {
        if (generation.current === token) {
          pending.current = false;
          setLoading(false);
        }
      }
    },
    [interaction.id, session],
  );

  useEffect(() => {
    void load({});
    return () => {
      generation.current++;
      pending.current = false;
    };
  }, [load]);

  useLayoutEffect(() => {
    if (listing && listing.directoryKey !== lastFocusedDir.current) {
      lastFocusedDir.current = listing.directoryKey;
      listRef.current?.focus();
    }
  }, [listing]);

  const editing = folderName !== null;
  useEffect(() => {
    if (editing) formInput.current?.focus();
  }, [editing]);

  const choices = listing?.choices;
  const entries = choices?.entries ?? [];
  const current = entries.find((entry) => entry.name === ".");
  const parent = entries.find((entry) => entry.name === "..");
  const allItems = entries.filter((entry) => entry.name !== "." && entry.name !== "..");
  const needle = filter.trim().toLowerCase();
  const items =
    needle && !listing?.serverFiltered
      ? allItems.filter((entry) => entry.name.toLowerCase().includes(needle))
      : allItems;
  const disabledKeys = useMemo(() => items.filter(isRowDisabled).map((entry) => entry.id), [items]);
  const currentId = current?.id;
  const needsServerFilter = Boolean(choices?.truncated || listing?.serverFiltered);
  useEffect(() => {
    if (!currentId || !needsServerFilter) return;
    if (!needle && !listing?.serverFiltered) return;
    const timer = setTimeout(() => {
      void load({
        directory: currentId,
        filter: needle || undefined,
        filterOnly: true,
        showHidden,
      });
    }, 180);
    return () => clearTimeout(timer);
  }, [currentId, needle, needsServerFilter, listing?.serverFiltered, showHidden, load]);

  const item = items.find((entry) => entry.id === selected && !isRowDisabled(entry));
  const creating = interaction.picker === "database-create";
  const folder = interaction.picker === "folder";
  let target: Choice | undefined = item?.directory ? undefined : item;
  if (folder) target = item ?? current;
  if (creating) target = validName(filename) ? current : undefined;

  const targetRestriction =
    folder && target
      ? target.restriction === "blocked" || target.restriction === "warn"
        ? { level: target.restriction, reason: target.restrictionReason ?? "" }
        : target.id === current?.id && choices?.currentRestriction
          ? choices.currentRestriction
          : undefined
      : undefined;
  const targetBlocked =
    targetRestriction?.level === "blocked" || Boolean(target && isRowDisabled(target));
  const targetNeedsAck = targetRestriction?.level === "warn";

  const targetId = target?.id;
  const acknowledgeWarning = Boolean(targetId && ackedTargetId === targetId);

  const locked = loading || busy;
  const submitDisabled =
    locked || !target || targetBlocked || editing || (targetNeedsAck && !acknowledgeWarning);

  const submit = async (accepted: boolean, id?: string) => {
    if (pending.current || locked) return;
    pending.current = true;
    setShowAnswerError(true);
    try {
      await answer(
        accepted,
        id,
        creating && accepted ? filename : undefined,
        accepted && folder
          ? {
              ...(disableAutoApprove ? { disableAutoApprove: true } : {}),
              ...(acknowledgeWarning ? { acknowledgeWarning: true } : {}),
            }
          : undefined,
      );
    } finally {
      pending.current = false;
    }
  };

  const confirmChoice = () => {
    if (!submitDisabled && target) void submit(true, target.id);
  };

  const travel = (index: number) => {
    const entry = listing?.history[index];
    if (!entry) return;
    void load({
      index,
      directory: entry.directory,
      rootsView: entry.rootsView === true,
      showHidden,
    });
  };

  const closeEditor = () => {
    setFolderName(null);
    setFailure(undefined);
    newFolder.current?.focus();
  };

  const copyToClipboard = (value: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value).then(
        () => {
          setCopiedText(value);
          setTimeout(() => setCopiedText((prev) => (prev === value ? null : prev)), 2000);
        },
        () => {},
      );
    }
  };

  const breadcrumbs = choices?.breadcrumbs ?? [];
  const roots = choices?.roots ?? [];
  const canGoUp = Boolean(parent || (!choices?.isRootsView && roots.length > 1));
  const showFilter = Boolean(current || (choices?.isRootsView && allItems.length > 1));
  const targetPath = targetDisplayPath(choices, item);
  const rootAddCommand = "code60 roots add /path/to/folder --yes";

  return (
    <Modal
      title={interaction.title}
      className="host-picker"
      busy={locked}
      onClose={() => void submit(false)}
      footer={
        <>
          <Button kind="secondary" disabled={locked} onClick={() => void submit(false)}>
            Cancel
          </Button>
          <Button kind="primary" disabled={submitDisabled} onClick={confirmChoice}>
            {creating ? "Create database" : folder ? "Choose folder" : "Open"}
          </Button>
        </>
      }
    >
      <div className="picker-path">
        <span className="cds--label">Location</span>
        <div className="picker-location">
          {breadcrumbs.length > 1 ? (
            <nav className="picker-breadcrumbs" aria-label="Folder path">
              {breadcrumbs.map((crumb, index) => {
                const isLast = index === breadcrumbs.length - 1;
                return (
                  <span key={crumb.id ?? "roots-crumb"} className="picker-crumb">
                    {index > 0 && (
                      <span className="picker-crumb-sep" aria-hidden="true">
                        /
                      </span>
                    )}
                    {isLast ? (
                      <bdi>{crumb.label}</bdi>
                    ) : (
                      <AppButton
                        type="button"
                        variant="quiet"
                        className="picker-crumb-btn"
                        disabled={locked}
                        onClick={() =>
                          void load(
                            crumb.id
                              ? { directory: crumb.id, showHidden }
                              : { rootsView: true, showHidden },
                          )
                        }
                      >
                        <bdi>{crumb.label}</bdi>
                      </AppButton>
                    )}
                  </span>
                );
              })}
            </nav>
          ) : (
            <bdi>{choices?.directory ?? "Workspace roots"}</bdi>
          )}
        </div>
      </div>

      <nav className="picker-navigation" aria-label="Folder navigation">
        <div className="picker-directions">
          <AppButton
            type="button"
            className="icon-button"
            aria-label="Back"
            disabled={locked || !listing?.index}
            onClick={() => listing && travel(listing.index - 1)}
          >
            <Icon name="arrow--left" />
          </AppButton>
          <AppButton
            type="button"
            className="icon-button"
            aria-label="Forward"
            disabled={locked || !listing || listing.index >= listing.history.length - 1}
            onClick={() => listing && travel(listing.index + 1)}
          >
            <Icon name="arrow--right" />
          </AppButton>
          <AppButton
            type="button"
            className="icon-button"
            aria-label="Up"
            disabled={locked || !canGoUp}
            onClick={() =>
              void load(
                parent ? { directory: parent.id, showHidden } : { rootsView: true, showHidden },
              )
            }
          >
            <Icon name="arrow--up" />
          </AppButton>
        </div>
        <div className="picker-tools">
          <Button
            kind="ghost"
            size="sm"
            disabled={locked || !item?.directory}
            onClick={() => item?.directory && void load({ directory: item.id, showHidden })}
          >
            Open folder
          </Button>
          <Button
            kind="ghost"
            size="sm"
            ref={newFolder}
            disabled={locked || !current}
            onClick={() => setFolderName("")}
          >
            New folder
          </Button>
          <Button
            kind="ghost"
            size="sm"
            aria-expanded={rootsPanelOpen}
            onClick={() => setRootsPanelOpen((open) => !open)}
          >
            Manage roots
          </Button>
        </div>
      </nav>

      {rootsPanelOpen && (
        <section className="picker-roots-panel" aria-label="Configured workspace roots">
          <div className="picker-roots-header">
            <strong>Configured workspace roots</strong>
          </div>
          {roots.length > 0 && (
            <ul className="picker-roots-list">
              {roots.map((rootEntry) => (
                <li key={rootEntry.path} className="picker-roots-item">
                  <span className="picker-roots-path">
                    <bdi>{rootEntry.path}</bdi>
                  </span>
                  <span className="picker-roots-state">
                    {rootEntry.available ? "Available" : (rootEntry.reason ?? "Unavailable")}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="picker-roots-cli">
            <span>Add or remove roots from your local terminal:</span>
            <div className="picker-roots-command">
              <code>{rootAddCommand}</code>
              <AppButton
                type="button"
                variant="quiet"
                onClick={() => copyToClipboard(rootAddCommand)}
              >
                {copiedText === rootAddCommand ? "Copied" : "Copy command"}
              </AppButton>
            </div>
          </div>
        </section>
      )}

      {folderName !== null && (
        <form
          className="picker-name-form"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !locked) {
              event.preventDefault();
              event.stopPropagation();
              closeEditor();
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            if (current && validName(folderName))
              void load({ directory: current.id, createDirectory: folderName, showHidden });
          }}
        >
          <div>
            <CarbonTextInput
              labelText="New folder name"
              ref={formInput}
              maxLength={200}
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
            />
          </div>
          <div className="picker-tools">
            <Button type="button" kind="ghost" size="sm" disabled={locked} onClick={closeEditor}>
              Dismiss
            </Button>
            <Button
              kind="tertiary"
              size="sm"
              type="submit"
              disabled={locked || !validName(folderName)}
            >
              Create folder
            </Button>
          </div>
        </form>
      )}

      {(showFilter || current) && (
        <div className="picker-controls-row">
          {showFilter && (
            <div className="picker-filter">
              <CarbonTextInput
                labelText="Filter folders"
                placeholder="Filter folders in this location"
                value={filter}
                maxLength={120}
                disabled={busy}
                onChange={(event) => setFilter(event.target.value)}
              />
            </div>
          )}
          {current && (
            <div className="picker-hidden-toggle">
              <CarbonCheckbox
                id={`picker-hidden-${interaction.id}`}
                labelText="Show hidden folders"
                checked={showHidden}
                disabled={locked}
                onChange={(event) => {
                  const nextHidden = event.target.checked;
                  setShowHidden(nextHidden);
                  void load({
                    directory: current.id,
                    filter: filter.trim() || undefined,
                    filterOnly: true,
                    showHidden: nextHidden,
                  });
                }}
              />
            </div>
          )}
        </div>
      )}

      {choices?.diagnostic && (
        <section className="picker-diagnostic" role="alert">
          <strong>
            {choices.diagnostic.category === "macos-tcc"
              ? "macOS folder access required"
              : "Folder permission denied"}
          </strong>
          <p>{choices.diagnostic.message}</p>
          {choices.diagnostic.runtimePath && (
            <div className="picker-roots-command">
              <span>
                Backend runtime: <code>{choices.diagnostic.runtimePath}</code>
              </span>
              <AppButton
                type="button"
                variant="quiet"
                onClick={() => copyToClipboard(choices.diagnostic?.runtimePath ?? "")}
              >
                {copiedText === choices.diagnostic.runtimePath ? "Copied" : "Copy path"}
              </AppButton>
            </div>
          )}
          <div>
            <AppButton
              type="button"
              disabled={locked || !current}
              onClick={() => current && void load({ directory: current.id, showHidden })}
            >
              Retry folder access
            </AppButton>
          </div>
        </section>
      )}

      <div
        className="picker-contents"
        onPointerDownCapture={(e) => {
          touch.current = e.pointerType === "touch" || e.pointerType === "pen";
        }}
        onKeyDownCapture={() => {
          touch.current = false;
        }}
      >
        <ListBox
          ref={listRef}
          aria-label="Folders and databases"
          items={items}
          selectionMode="single"
          selectionBehavior="replace"
          selectedKeys={selected ? [selected] : []}
          disabledKeys={disabledKeys}
          escapeKeyBehavior="none"
          onSelectionChange={(keys) => {
            if (!locked && keys !== "all") select(keys.values().next().value?.toString());
          }}
          onAction={(id) => {
            const entry = items.find((option) => option.id === id);
            if (!entry || locked || isRowDisabled(entry)) return;
            if (touch.current) select(entry.id);
            else if (entry.directory) void load({ directory: entry.id, showHidden });
            else void submit(true, entry.id);
          }}
          renderEmptyState={() =>
            loading
              ? "Loading folders…"
              : failure || choices?.diagnostic
                ? null
                : needle
                  ? "No matching folders."
                  : "No items in this location."
          }
        >
          {(entry) => {
            const disabled = isRowDisabled(entry);
            const metaLabels = rowMetadataLabels(entry);
            const subtext =
              entry.symlinkHint ??
              entry.unavailableReason ??
              (entry.restriction === "blocked" ? entry.restrictionReason : undefined);
            return (
              <ListBoxItem
                id={entry.id}
                textValue={entry.name}
                aria-label={entry.name}
                className="picker-row"
                data-disabled-row={disabled || undefined}
              >
                <Icon name={rowIconName(entry)} />
                <div className="picker-row-main">
                  <div className="picker-row-line">
                    <span className="file-entry-name" title={entry.name}>
                      {entry.name}
                    </span>
                    {metaLabels.length > 0 && (
                      <span className="picker-row-meta">{metaLabels.join(", ")}</span>
                    )}
                  </div>
                  {subtext && <span className="picker-row-subtext">{subtext}</span>}
                </div>
                {entry.directory && !disabled && (
                  <button
                    type="button"
                    className="icon-button picker-row-open"
                    aria-label={`Open ${entry.name}`}
                    disabled={locked}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      void load({ directory: entry.id, showHidden });
                    }}
                  >
                    <Icon name="chevron--right" />
                  </button>
                )}
              </ListBoxItem>
            );
          }}
        </ListBox>
      </div>

      {choices?.truncated && choices.nextOffset !== undefined && current && (
        <div className="picker-load-more">
          <span role="status">
            Showing {allItems.length}
            {choices.totalCount ? ` of ${choices.totalCount}` : ""} items.
          </span>
          <Button
            kind="ghost"
            size="sm"
            disabled={locked}
            onClick={() =>
              void load({
                directory: current.id,
                filter: filter.trim() || undefined,
                offset: choices.nextOffset,
                append: true,
                showHidden,
              })
            }
          >
            Load more
          </Button>
        </div>
      )}

      {choices?.truncated && choices.nextOffset === undefined && (
        <p role="status">
          Folder listing limit reached. Type in Filter folders to narrow this directory.
        </p>
      )}

      {loading && choices && <p role="status">Loading folders…</p>}

      {targetPath && (
        <section className="picker-summary" aria-label="Selection summary">
          <div className="picker-summary-target">
            <span>
              Will choose:{" "}
              <strong>
                <bdi>{targetPath}</bdi>
              </strong>
            </span>
            {folder && item && current && (
              <AppButton
                type="button"
                variant="quiet"
                disabled={locked}
                onClick={() => select(undefined)}
              >
                Use current folder
              </AppButton>
            )}
          </div>
          {folder && target && !targetBlocked && (
            <dl className="picker-summary-grid">
              <div className="picker-summary-field">
                <dt>Git isolation</dt>
                <dd>{target.isGitRepo ? "Worktree ready" : "No Git: direct in-place edits"}</dd>
              </div>
              <div className="picker-summary-field">
                <dt>Execution boundary</dt>
                <dd>Agents run unsandboxed with your OS user permissions.</dd>
              </div>
              {target.hasMcpConfig && (
                <div className="picker-summary-field">
                  <dt>Project MCP config</dt>
                  <dd>.mcp.json detected. Servers stay inactive until approved in MCP Servers.</dd>
                </div>
              )}
              {choices?.autoApproveEnabled !== undefined && (
                <div className="picker-summary-field">
                  <dt>Auto-approve</dt>
                  <dd>
                    {choices.autoApproveEnabled
                      ? "Currently on for orchestration chats and workers."
                      : "Currently off."}
                  </dd>
                </div>
              )}
            </dl>
          )}
          {folder && target && !targetBlocked && choices?.autoApproveEnabled && (
            <div className="picker-summary-option">
              <CarbonCheckbox
                id={`picker-auto-approve-${interaction.id}`}
                labelText="Turn off auto-approve before opening"
                checked={disableAutoApprove}
                disabled={locked}
                onChange={(event) => setDisableAutoApprove(event.target.checked)}
              />
            </div>
          )}
          {targetRestriction?.level === "blocked" && (
            <p className="picker-error" role="alert">
              {targetRestriction.reason || "This folder cannot be opened as a project."}
            </p>
          )}
          {targetRestriction?.level === "warn" && (
            <div className="picker-warning" role="alert">
              <p>
                <strong>Restricted folder warning:</strong> {targetRestriction.reason}
              </p>
              <CarbonCheckbox
                id={`picker-ack-${interaction.id}`}
                labelText="I understand the risks and want to open this folder"
                checked={acknowledgeWarning}
                disabled={locked}
                onChange={(event) =>
                  setAckedTargetId(event.target.checked && targetId ? targetId : null)
                }
              />
            </div>
          )}
        </section>
      )}

      {failure && (
        <div className="picker-error" role="alert">
          {failure.message}{" "}
          {!failure.visit.createDirectory && (
            <AppButton type="button" disabled={locked} onClick={() => void load(failure.visit)}>
              Retry
            </AppButton>
          )}
        </div>
      )}
      {showAnswerError && error && (
        <p role="alert" className="picker-error">
          {error}
        </p>
      )}
      {creating && (
        <form
          className="picker-filename"
          onSubmit={(event) => {
            event.preventDefault();
            confirmChoice();
          }}
        >
          <CarbonTextInput
            labelText="Database filename"
            value={filename}
            maxLength={200}
            onChange={(event) => setFilename(event.target.value)}
          />
        </form>
      )}
    </Modal>
  );
}
