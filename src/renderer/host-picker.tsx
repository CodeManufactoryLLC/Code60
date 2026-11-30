import { Document, Folder, FolderAdd, FolderOpen } from "@carbon/icons-react";
import { Button, FeatureFlags, TreeNode, TreeView } from "@carbon/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { BrowserSession, Choice, Choices, Interaction } from "../bridge/index.js";
import { browserRequest } from "./browser-client.js";
import { Button as AppButton } from "./carbon/button.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { Modal } from "./modal.js";

export interface HostPickerAnswerOptions {
  disableAutoApprove?: boolean;
  acknowledgeWarning?: boolean;
}

/** One folder or file in the tree. `children` stays undefined until the folder is first opened. */
export interface PickerNode {
  entry: Choice;
  children?: PickerNode[];
  /** Offset of the next page when the folder holds more entries than one listing returns. */
  more?: number | undefined;
}

type Visit = { directory?: string; createDirectory?: string; offset?: number; rootsView?: true };

const MORE = ":more";
const LOADING = ":loading";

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

/** Why a row cannot be chosen, shown as its tooltip. */
export function disabledReason(entry: Choice): string | undefined {
  if (!isRowDisabled(entry)) return undefined;
  return (
    entry.unavailableReason ??
    entry.symlinkHint ??
    entry.restrictionReason ??
    "This location cannot be chosen."
  );
}

type PickerKind = NonNullable<Interaction["picker"]>;

/** Whether this picker can choose the entry: folders, Git repository roots, or database files. */
export function canChooseEntry(picker: PickerKind, entry: Choice | undefined): boolean {
  if (!entry || isRowDisabled(entry)) return false;
  if (picker === "database-open") return !entry.directory;
  if (!entry.directory) return false;
  return picker !== "repository" || entry.isGitRepo === true;
}

/** A short fact shown with the selection when a repository picker cannot choose it. */
export function selectionNote(picker: PickerKind, entry: Choice | undefined): string | undefined {
  if (picker !== "repository" || !entry?.directory || isRowDisabled(entry) || entry.isGitRepo)
    return undefined;
  return "Not a Git repository";
}

export function toNodes(choices: Choices): PickerNode[] {
  return choices.entries
    .filter((entry) => entry.name !== "." && entry.name !== "..")
    .map((entry) => ({ entry }));
}

export function withChildren(node: PickerNode, choices: Choices): PickerNode {
  return {
    entry: node.entry,
    children: toNodes(choices),
    more: choices.nextOffset,
  };
}

export function findNode(nodes: readonly PickerNode[], id: string): PickerNode | undefined {
  for (const node of nodes) {
    if (node.entry.id === id) return node;
    const found = node.children && findNode(node.children, id);
    if (found) return found;
  }
  return undefined;
}

/** The full path of a node: roots are named by their absolute path, folders by their own name. */
export function pathOf(
  nodes: readonly PickerNode[],
  id: string,
  parent?: string,
): string | undefined {
  for (const node of nodes) {
    const here =
      parent === undefined
        ? node.entry.name
        : `${parent.endsWith("/") ? parent : `${parent}/`}${node.entry.name}`;
    if (node.entry.id === id) return here;
    const found = node.children && pathOf(node.children, id, here);
    if (found) return found;
  }
  return undefined;
}

export function updateNode(
  nodes: readonly PickerNode[],
  id: string,
  change: (node: PickerNode) => PickerNode,
): PickerNode[] {
  return nodes.map((node) =>
    node.entry.id === id
      ? change(node)
      : node.children
        ? { ...node, children: updateNode(node.children, id, change) }
        : node,
  );
}

/**
 * Opens the tree down to the location the server chose to start in. `crumbs` are the ancestors
 * of that location from its workspace root, and `listings` hold each one's own contents.
 */
export function revealLocation(
  tops: readonly PickerNode[],
  crumbs: readonly { label: string }[],
  listings: readonly Choices[],
): { nodes: PickerNode[]; expanded: string[]; target: string | undefined } {
  const first = crumbs[0];
  const rootIndex = first ? tops.findIndex((node) => node.entry.name === first.label) : -1;
  const top = tops[rootIndex];
  const rootListing = listings[0];
  if (!top || !rootListing) return { nodes: [...tops], expanded: [], target: undefined };
  const path: PickerNode[] = [withChildren(top, rootListing)];
  for (let index = 1; index < crumbs.length; index++) {
    const listing = listings[index];
    const label = crumbs[index]?.label;
    const child = path[index - 1]?.children?.find(
      (node) => node.entry.name === label && node.entry.directory,
    );
    if (!child || !listing) break;
    path.push(withChildren(child, listing));
  }
  for (let index = path.length - 1; index > 0; index--) {
    const child = path[index];
    const parent = path[index - 1];
    if (child && parent)
      path[index - 1] = {
        ...parent,
        children: (parent.children ?? []).map((node) =>
          node.entry.id === child.entry.id ? child : node,
        ),
      };
  }
  const nodes = tops.map((node, index) => (index === rootIndex ? (path[0] ?? node) : node));
  return {
    nodes,
    expanded: path.map((node) => node.entry.id),
    target: path[path.length - 1]?.entry.id,
  };
}

const message = (cause: unknown, fallback: string) =>
  cause instanceof Error && cause.message ? cause.message : fallback;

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
  const folder = interaction.picker === "folder";
  const creating = interaction.picker === "database-create";
  const repository = interaction.picker === "repository";
  const folderLike = folder || repository;
  const picker: PickerKind = interaction.picker ?? "folder";
  const [nodes, setNodes] = useState<PickerNode[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [folderName, setFolderName] = useState<string | null>(null);
  const [folderTouched, setFolderTouched] = useState(false);
  const [filename, setFilename] = useState("code60.sqlite");
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [showAnswerError, setShowAnswerError] = useState(false);
  const opening = useRef(new Set<string>());
  const mounted = useRef(true);
  const tree = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);

  const request = useCallback(
    (visit: Visit) =>
      browserRequest<Choices>("/api/chooser", session, {
        id: interaction.id,
        ...(visit.directory ? { directory: visit.directory } : {}),
        ...(visit.createDirectory ? { createDirectory: visit.createDirectory } : {}),
        ...(visit.offset ? { offset: visit.offset } : {}),
        ...(visit.rootsView ? { rootsView: true } : {}),
      }),
    [interaction.id, session],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry counter reloads the tree.
  useEffect(() => {
    mounted.current = true;
    let current = true;
    setLoading(true);
    setFailure("");
    void (async () => {
      try {
        const [roots, start] = await Promise.all([request({ rootsView: true }), request({})]);
        const tops = toNodes(roots);
        const crumbs = start.isRootsView
          ? []
          : (start.breadcrumbs ?? []).flatMap((crumb) =>
              crumb.id ? [{ id: crumb.id, label: crumb.label }] : [],
            );
        const listings = await Promise.all(crumbs.map((crumb) => request({ directory: crumb.id })));
        if (!current) return;
        const reveal = revealLocation(tops, crumbs, listings);
        setNodes(reveal.nodes);
        setExpanded(new Set(reveal.expanded));
        if (creating) setSelected(reveal.target);
        setLoading(false);
        requestAnimationFrame(() => {
          const target = reveal.target && document.getElementById(reveal.target);
          if (target) {
            target.scrollIntoView({ block: "nearest" });
            target.focus({ preventScroll: true });
          }
        });
      } catch (cause) {
        if (!current) return;
        setFailure(message(cause, "Could not list folders."));
        setLoading(false);
      }
    })();
    return () => {
      current = false;
      mounted.current = false;
    };
  }, [request, creating, attempt]);

  const loadChildren = useCallback(
    async (id: string, offset?: number) => {
      if (opening.current.has(id)) return;
      opening.current.add(id);
      setFailure("");
      try {
        const listing = await request({
          directory: id,
          ...(offset ? { offset } : {}),
        });
        if (!mounted.current) return;
        setNodes((previous) =>
          updateNode(previous, id, (node) =>
            offset
              ? {
                  entry: node.entry,
                  children: [...(node.children ?? []), ...toNodes(listing)],
                  more: listing.nextOffset,
                }
              : withChildren(node, listing),
          ),
        );
        if (listing.diagnostic) setFailure(listing.diagnostic.message);
      } catch (cause) {
        if (!mounted.current) return;
        setFailure(message(cause, "Could not list this folder."));
        setExpanded((previous) => {
          const next = new Set(previous);
          next.delete(id);
          return next;
        });
      } finally {
        opening.current.delete(id);
      }
    },
    [request],
  );

  const toggle = (node: PickerNode, open: boolean | undefined) => {
    const id = node.entry.id;
    setExpanded((previous) => {
      const next = new Set(previous);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
    if (open && node.children === undefined) void loadChildren(id);
  };

  const chosen = selected ? findNode(nodes, selected) : undefined;
  const chosenPath = selected ? pathOf(nodes, selected) : undefined;
  const chosenFolder = chosen?.entry.directory === true && !isRowDisabled(chosen.entry);
  const needsConfirmation = folderLike && chosen?.entry.restriction === "warn";
  const note = selectionNote(picker, chosen?.entry);
  const locked = loading || busy || working;
  const canChoose =
    !locked && canChooseEntry(picker, chosen?.entry) && (!creating || validName(filename));

  const submit = async (options?: HostPickerAnswerOptions) => {
    if (!canChoose || !chosen) return;
    setWorking(true);
    setShowAnswerError(true);
    try {
      await answer(true, chosen.entry.id, creating ? filename : undefined, options);
    } finally {
      if (mounted.current) setWorking(false);
    }
  };

  const choose = () => {
    if (needsConfirmation) setConfirming(true);
    else void submit();
  };

  const createFolder = async () => {
    if (!chosen || !chosenFolder || folderName === null || !validName(folderName) || locked) return;
    const name = folderName.trim();
    setWorking(true);
    setFailure("");
    try {
      await request({ directory: chosen.entry.id, createDirectory: name });
      const refreshed = await request({ directory: chosen.entry.id });
      if (!mounted.current) return;
      setNodes((previous) =>
        updateNode(previous, chosen.entry.id, (node) => withChildren(node, refreshed)),
      );
      setExpanded((previous) => new Set(previous).add(chosen.entry.id));
      const created = toNodes(refreshed).find((node) => node.entry.name === name);
      if (created) setSelected(created.entry.id);
      setFolderName(null);
      setFolderTouched(false);
      requestAnimationFrame(() => {
        const target = created && document.getElementById(created.entry.id);
        target?.scrollIntoView({ block: "nearest" });
        target?.focus({ preventScroll: true });
      });
    } catch (cause) {
      if (mounted.current) setFailure(message(cause, "Could not create the folder."));
    } finally {
      if (mounted.current) setWorking(false);
    }
  };

  const closeEditor = () => {
    setFolderName(null);
    setFolderTouched(false);
  };

  const renderNode = (node: PickerNode): ReactNode => {
    const { entry } = node;
    const disabled = isRowDisabled(entry);
    const open = expanded.has(entry.id);
    const loaded = node.children !== undefined;
    const children =
      !entry.directory || disabled
        ? undefined
        : !loaded
          ? [
              <TreeNode
                key={`${entry.id}${LOADING}`}
                id={`${entry.id}${LOADING}`}
                label="Loading…"
                disabled
              />,
            ]
          : node.children && (node.children.length > 0 || node.more !== undefined)
            ? [
                ...node.children.map(renderNode),
                ...(node.more !== undefined
                  ? [
                      <TreeNode
                        key={`${entry.id}${MORE}`}
                        id={`${entry.id}${MORE}`}
                        label="Show more"
                        onSelect={() => void loadChildren(entry.id, node.more)}
                      />,
                    ]
                  : []),
              ]
            : undefined;
    const reason = disabledReason(entry);
    return (
      <TreeNode
        key={entry.id}
        id={entry.id}
        value={entry.id}
        label={entry.name}
        aria-label={entry.name}
        disabled={disabled}
        {...(reason || entry.name.startsWith("/") ? { title: reason ?? entry.name } : {})}
        renderIcon={!entry.directory ? Document : open ? FolderOpen : Folder}
        isExpanded={open}
        onToggle={(isOpen?: boolean) => toggle(node, isOpen)}
      >
        {children}
      </TreeNode>
    );
  };

  const title = interaction.title;
  return (
    <Modal
      title={title}
      className="host-picker"
      size="sm"
      busy={busy || working}
      onClose={() => void answer(false)}
      footer={
        <>
          <Button kind="secondary" disabled={busy || working} onClick={() => void answer(false)}>
            Cancel
          </Button>
          <Button kind="primary" disabled={!canChoose} onClick={choose}>
            {creating
              ? "Create database"
              : repository
                ? "Choose repository"
                : folder
                  ? "Choose folder"
                  : "Open"}
          </Button>
        </>
      }
    >
      {(folder || creating) && (
        <div className="picker-toolbar">
          <Button
            kind="ghost"
            size="sm"
            renderIcon={FolderAdd}
            disabled={locked || !chosenFolder}
            onClick={() => setFolderName("")}
          >
            New folder
          </Button>
        </div>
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
          onSubmit={(event) => {
            event.preventDefault();
            void createFolder();
          }}
        >
          <CarbonTextInput
            labelText="New folder name"
            autoFocus
            maxLength={200}
            value={folderName}
            invalid={folderTouched && !validName(folderName)}
            invalidText="Enter a name without slashes."
            onChange={(event) => {
              setFolderTouched(true);
              setFolderName(event.target.value);
            }}
          />
          <div className="picker-tools">
            <Button type="button" kind="ghost" size="sm" disabled={locked} onClick={closeEditor}>
              Cancel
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

      <div className="picker-tree" ref={tree}>
        {loading ? (
          <p role="status" className="picker-status">
            Loading folders…
          </p>
        ) : nodes.length === 0 ? (
          <p role="status" className="picker-status">
            No folders available.
          </p>
        ) : (
          <FeatureFlags flags={{ "enable-treeview-controllable": true }}>
            <TreeView
              label={folderLike || creating ? "Folders" : "Folders and databases"}
              hideLabel
              selected={selected ? [selected] : []}
              {...(selected ? { active: selected } : {})}
              onActivate={() => {}}
              onSelect={(ids: Array<string | number> | undefined) => {
                const id = ids?.[0];
                if (typeof id === "string" && !locked && findNode(nodes, id)) setSelected(id);
              }}
            >
              {nodes.map(renderNode)}
            </TreeView>
          </FeatureFlags>
        )}
      </div>

      <div className="picker-selected" role="status">
        <span className="picker-selected-label">
          {folderLike || creating ? "Selected folder" : "Selected database"}
        </span>
        {chosen ? (
          <>
            <strong className="picker-selected-name">{chosen.entry.name}</strong>
            {chosenPath && chosenPath !== chosen.entry.name && (
              <span className="picker-selected-path">{chosenPath}</span>
            )}
            {note && <span className="picker-selected-note">{note}</span>}
          </>
        ) : (
          <span className="picker-selected-none">None</span>
        )}
      </div>

      {creating && (
        <form
          className="picker-filename"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <CarbonTextInput
            labelText="Database filename"
            value={filename}
            maxLength={200}
            invalid={!validName(filename)}
            invalidText="Enter a name without slashes."
            onChange={(event) => setFilename(event.target.value)}
          />
        </form>
      )}

      {failure && (
        <p className="picker-error" role="alert">
          {failure}{" "}
          {nodes.length === 0 && (
            <AppButton type="button" onClick={() => setAttempt((value) => value + 1)}>
              Retry
            </AppButton>
          )}
        </p>
      )}
      {showAnswerError && error && (
        <p role="alert" className="picker-error">
          {error}
        </p>
      )}

      {confirming && chosen && (
        <Modal
          title={repository ? "Choose this repository?" : "Open this folder?"}
          size="sm"
          busy={working}
          initialFocus=".cds--btn--secondary"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <AppButton variant="secondary" type="button" onClick={() => setConfirming(false)}>
                Cancel
              </AppButton>
              <AppButton
                variant="primary"
                type="button"
                className="destructive"
                disabled={working}
                onClick={() => {
                  setConfirming(false);
                  void submit({ acknowledgeWarning: true });
                }}
              >
                {repository ? "Choose repository" : "Open folder"}
              </AppButton>
            </>
          }
        >
          <p>{chosen.entry.restrictionReason ?? "This folder is restricted."}</p>
        </Modal>
      )}
    </Modal>
  );
}
