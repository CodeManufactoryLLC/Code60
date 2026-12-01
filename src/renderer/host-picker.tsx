import { Document, Folder, FolderAdd, FolderOpen } from "@carbon/icons-react";
import { Button, FeatureFlags, TreeNode, TreeView } from "@carbon/react";
import { type ReactNode, useEffect, useMemo, useSyncExternalStore } from "react";
import type { BrowserSession, Choices, Interaction } from "../bridge/index.js";
import { browserRequest } from "./browser-client.js";
import { Button as AppButton } from "./carbon/button.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import {
  chooserBody,
  disabledReason,
  isRowDisabled,
  type PickerAnswer,
  type PickerKind,
  PickerModel,
  type PickerNode,
  type PickerState,
  pickerView,
  validName,
} from "./host-picker-model.js";
import { Modal } from "./modal.js";

const MORE = ":more";
const LOADING = ":loading";

/** Scrolls a tree row into view and focuses it once it has rendered. */
export function revealTreeNode(id: string | undefined) {
  if (!id) return;
  requestAnimationFrame(() => {
    const target = document.getElementById(id);
    target?.scrollIntoView({ block: "nearest" });
    target?.focus({ preventScroll: true });
  });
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
  answer: PickerAnswer;
}) {
  const picker: PickerKind = interaction.picker ?? "folder";
  const model = useMemo(
    () =>
      new PickerModel(picker, (visit) =>
        browserRequest<Choices>("/api/chooser", session, chooserBody(interaction.id, visit)),
      ),
    [picker, session, interaction.id],
  );
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  useEffect(() => {
    void model.start();
    return () => model.dispose();
  }, [model]);
  useEffect(() => revealTreeNode(state.reveal), [state.reveal]);
  return (
    <HostPickerView
      picker={picker}
      title={interaction.title}
      state={state}
      model={model}
      busy={busy}
      error={error}
      answer={answer}
    />
  );
}

/** The tree itself. Folders show a Loading row until first opened, and Show more for long ones. */
export function PickerTree({
  nodes,
  expanded,
  selected,
  label,
  onToggle,
  onSelect,
  onMore,
}: {
  nodes: readonly PickerNode[];
  expanded: ReadonlySet<string>;
  selected: string | undefined;
  label: string;
  onToggle(id: string, open: boolean | undefined): void;
  onSelect(id: string): void;
  onMore(id: string, offset: number): void;
}) {
  const renderNode = (node: PickerNode): ReactNode => {
    const { entry } = node;
    const disabled = isRowDisabled(entry);
    const open = expanded.has(entry.id);
    const more = node.more;
    const children =
      !entry.directory || disabled
        ? undefined
        : node.children === undefined
          ? [
              <TreeNode
                key={`${entry.id}${LOADING}`}
                id={`${entry.id}${LOADING}`}
                label="Loading…"
                disabled
              />,
            ]
          : node.children.length > 0 || more !== undefined
            ? [
                ...node.children.map(renderNode),
                ...(more !== undefined
                  ? [
                      <TreeNode
                        key={`${entry.id}${MORE}`}
                        id={`${entry.id}${MORE}`}
                        label="Show more"
                        onSelect={() => onMore(entry.id, more)}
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
        onToggle={(isOpen?: boolean) => onToggle(entry.id, isOpen)}
      >
        {children}
      </TreeNode>
    );
  };
  return (
    <FeatureFlags flags={{ "enable-treeview-controllable": true }}>
      <TreeView
        label={label}
        hideLabel
        selected={selected ? [selected] : []}
        {...(selected ? { active: selected } : {})}
        onActivate={() => {}}
        onSelect={(ids: Array<string | number> | undefined) => {
          const id = ids?.[0];
          if (typeof id === "string") onSelect(id);
        }}
      >
        {nodes.map(renderNode)}
      </TreeView>
    </FeatureFlags>
  );
}

/** The chooser dialog for a given state. It has no hooks, so tests can render and drive it. */
export function HostPickerView({
  picker,
  title,
  state,
  model,
  busy,
  error,
  answer,
}: {
  picker: PickerKind;
  title: string;
  state: PickerState;
  model: PickerModel;
  busy: boolean;
  error: string;
  answer: PickerAnswer;
}) {
  const folder = picker === "folder";
  const creating = picker === "database-create";
  const repository = picker === "repository";
  const folderLike = folder || repository;
  const { chosen, chosenPath, chosenFolder, note, locked, canChoose } = pickerView(
    state,
    picker,
    busy,
  );
  const { folderName } = state;
  return (
    <Modal
      title={title}
      className="host-picker"
      size="sm"
      busy={busy || state.working}
      onClose={() => void answer(false)}
      footer={
        <>
          <Button
            kind="secondary"
            disabled={busy || state.working}
            onClick={() => void answer(false)}
          >
            Cancel
          </Button>
          <Button kind="primary" disabled={!canChoose} onClick={() => model.choose(answer, busy)}>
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
            onClick={() => model.openNameEditor()}
          >
            New folder
          </Button>
        </div>
      )}

      {folderName !== null && (
        <form
          className="picker-name-form"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || locked) return;
            event.preventDefault();
            event.stopPropagation();
            model.closeNameEditor();
          }}
          onSubmit={(event) => {
            event.preventDefault();
            void model.createFolder(busy);
          }}
        >
          <CarbonTextInput
            labelText="New folder name"
            autoFocus
            maxLength={200}
            value={folderName}
            invalid={state.folderTouched && !validName(folderName)}
            invalidText="Enter a name without slashes."
            onChange={(event) => model.setFolderName(event.target.value)}
          />
          <div className="picker-tools">
            <Button
              type="button"
              kind="ghost"
              size="sm"
              disabled={locked}
              onClick={() => model.closeNameEditor()}
            >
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

      <div className="picker-tree">
        {state.loading ? (
          <p role="status" className="picker-status">
            Loading folders…
          </p>
        ) : state.nodes.length === 0 ? (
          <p role="status" className="picker-status">
            No folders available.
          </p>
        ) : (
          <PickerTree
            nodes={state.nodes}
            expanded={state.expanded}
            selected={state.selected}
            label={folderLike || creating ? "Folders" : "Folders and databases"}
            onToggle={(id, open) => model.toggle(id, open)}
            onSelect={(id) => model.select(id, busy)}
            onMore={(id, offset) => void model.loadChildren(id, offset)}
          />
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
            void model.submit(answer, busy);
          }}
        >
          <CarbonTextInput
            labelText="Database filename"
            value={state.filename}
            maxLength={200}
            invalid={!validName(state.filename)}
            invalidText="Enter a name without slashes."
            onChange={(event) => model.setFilename(event.target.value)}
          />
        </form>
      )}

      {state.failure && (
        <p className="picker-error" role="alert">
          {state.failure}{" "}
          {state.nodes.length === 0 && (
            <AppButton type="button" onClick={() => void model.start()}>
              Retry
            </AppButton>
          )}
        </p>
      )}
      {state.showAnswerError && error && (
        <p role="alert" className="picker-error">
          {error}
        </p>
      )}

      {state.confirming && chosen && (
        <Modal
          title={repository ? "Choose this repository?" : "Open this folder?"}
          size="sm"
          busy={state.working}
          initialFocus=".cds--btn--secondary"
          onClose={() => model.cancelConfirmation()}
          footer={
            <>
              <AppButton
                variant="secondary"
                type="button"
                onClick={() => model.cancelConfirmation()}
              >
                Cancel
              </AppButton>
              <AppButton
                variant="primary"
                type="button"
                className="destructive"
                disabled={state.working}
                onClick={() => model.confirm(answer, busy)}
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
