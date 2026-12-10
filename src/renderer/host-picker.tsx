import { Document, Folder, FolderAdd, FolderOpen } from "@carbon/icons-react";
import { Button } from "@carbon/react";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { BrowserSession, Choices, Interaction } from "../bridge/index.js";
import { browserRequest } from "./browser-client.js";
import { Button as AppButton } from "./carbon/button.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { CarbonTree, type TreeItem } from "./carbon/tree.js";
import { ErrorNotice } from "./error-notice.js";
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

/** Picker rows: a folder shows Loading until first listed, and Show more for long ones. */
function pickerTreeItems(
  nodes: readonly PickerNode[],
  expanded: ReadonlySet<string>,
  onMore: (id: string, offset: number) => void,
): TreeItem[] {
  return nodes.map((node) => {
    const { entry, more } = node;
    const reason = disabledReason(entry);
    const title = reason ?? (entry.name.startsWith("/") ? entry.name : undefined);
    return {
      id: entry.id,
      label: entry.name,
      branch: entry.directory,
      icon: !entry.directory ? Document : expanded.has(entry.id) ? FolderOpen : Folder,
      disabled: isRowDisabled(entry),
      ...(title ? { title } : {}),
      ...(node.children ? { children: pickerTreeItems(node.children, expanded, onMore) } : {}),
      ...(more !== undefined
        ? { more: { label: "Show more", onMore: () => onMore(entry.id, more) } }
        : {}),
    };
  });
}

/** The folder tree, on the shared Carbon tree. */
export function PickerTree({
  nodes,
  expanded,
  selected,
  label,
  reveal,
  onToggle,
  onSelect,
  onMore,
}: {
  nodes: readonly PickerNode[];
  expanded: ReadonlySet<string>;
  selected: string | undefined;
  label: string;
  reveal?: string | undefined;
  onToggle(id: string, open: boolean | undefined): void;
  onSelect(id: string): void;
  onMore(id: string, offset: number): void;
}) {
  return (
    <CarbonTree
      label={label}
      size="sm"
      items={pickerTreeItems(nodes, expanded, onMore)}
      expanded={expanded}
      onExpandedChange={(next) => {
        for (const id of expanded) if (!next.has(id)) onToggle(id, false);
        for (const id of next) if (!expanded.has(id)) onToggle(id, true);
      }}
      selected={selected}
      onSelect={onSelect}
      reveal={reveal}
    />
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
              kind="ghost"
              className="carbon-link-button"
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
            reveal={state.reveal}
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
      {state.showAnswerError && error && <ErrorNotice message={error} />}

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
