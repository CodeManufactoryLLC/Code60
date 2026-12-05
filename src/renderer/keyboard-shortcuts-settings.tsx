import { Layer, Search } from "@carbon/react";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import {
  emptyUserKeymap,
  type KeyConflict,
  keysText,
  type UserKeymap,
  withCommandKeys,
} from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { Switch } from "./carbon/switch.js";
import { widgetKeys } from "./command-registry.js";
import { ErrorNotice } from "./error-notice.js";
import {
  conflictMessage,
  EXPORT_FILENAME,
  exportKeymap,
  filterRows,
  groupRows,
  type Recording,
  readImport,
  recorderStep,
  replaceConflicts,
  type ShortcutRow,
  searchStep,
  shortcutRows,
} from "./keyboard-shortcuts-model.js";
import { formatRecording, useKeymap, useKeymapStore } from "./keymap.js";
import { Modal } from "./modal.js";
import { SettingsHeader } from "./settings-layout.js";

interface Editing {
  command: string;
  recording: Recording;
  /** Keys that clash with other commands, waiting for Replace or Cancel. */
  pending?: { user: UserKeymap; conflicts: KeyConflict[] } | undefined;
}

function triggerDownload(filename: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** Settings → Keyboard Shortcuts: every bindable command, its keys, and how to change them. */
export function KeyboardShortcutsSettings() {
  const id = useId();
  const keymap = useKeymap();
  const store = useKeymapStore();
  const [query, setQuery] = useState("");
  const [recordSearch, setRecordSearch] = useState(false);
  const [searchKeys, setSearchKeys] = useState<Recording>({ chords: [] });
  const [editing, setEditing] = useState<Editing>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const rows = useMemo(() => shortcutRows(keymap), [keymap]);
  const titles = useMemo(
    () => new Map(keymap.definitions.map((definition) => [definition.command, definition.title])),
    [keymap.definitions],
  );
  const recorded = searchKeys.chords.length ? keysText(searchKeys.chords) : undefined;
  const groups = groupRows(
    filterRows(rows, recordSearch ? "" : query, recordSearch ? recorded : undefined),
  );
  const disabled = !store.loaded || saving;

  const save = (user: UserKeymap, done: string) => {
    setSaving(true);
    setError(null);
    store.save(user).then(
      () => {
        setSaving(false);
        setEditing(undefined);
        setStatus(done);
      },
      () => {
        setSaving(false);
        setError("Could not save shortcuts. Try again.");
      },
    );
  };
  const focusRowAction = (command: string) =>
    requestAnimationFrame(() => document.getElementById(`${id}-change-${command}`)?.focus());

  const recorderKeyDown = (row: ShortcutRow) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (!editing || editing.pending) return;
    const step = recorderStep(keymap, row, editing.recording, event.nativeEvent);
    if (step.type === "ignore") return;
    event.preventDefault();
    if (step.type === "cancel") {
      setEditing(undefined);
      focusRowAction(row.command);
    } else if (step.type === "record")
      setEditing({ command: row.command, recording: step.recording });
    else if (step.type === "conflict") setEditing({ ...editing, pending: step.pending });
    else save(step.user, step.message);
  };

  const searchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = searchStep(searchKeys, event.nativeEvent, keymap.platform);
    if (step.type === "ignore") return;
    event.preventDefault();
    if (step.type === "stop") setRecordSearch(false);
    setSearchKeys(step.type === "record" ? step.recording : { chords: [] });
  };

  const importFile = (file: File | undefined) => {
    file?.text().then(
      (text) => {
        const result = readImport(text);
        if ("error" in result) setError(result.error);
        else save(result.user, "Shortcuts imported.");
      },
      () => setError("Could not import shortcuts. The file could not be read."),
    );
  };

  return (
    <section className="settings-section keyboard-shortcuts" aria-labelledby={`${id}-heading`}>
      <SettingsHeader
        page="keyboard-shortcuts"
        id={`${id}-heading`}
        tip="Mod is ⌘ on macOS and Ctrl elsewhere. Plain letters never act while you type in a text field, editor or terminal."
        actions={[
          {
            id: "import",
            label: "Import",
            disabled,
            ...(disabled ? { reason: "Shortcuts are not loaded." } : {}),
            run: () => fileInput.current?.click(),
          },
          {
            id: "export",
            label: "Export",
            disabled: !store.loaded,
            run: () => triggerDownload(EXPORT_FILENAME, exportKeymap(keymap.user)),
          },
          {
            id: "reset-all",
            label: "Reset All Shortcuts",
            danger: true,
            disabled: disabled || keymap.user.bindings.length === 0,
            ...(keymap.user.bindings.length === 0 ? { reason: "No shortcuts are changed." } : {}),
            run: () => setConfirmReset(true),
          },
        ]}
      />
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          importFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <div className="keyboard-shortcuts-toolbar">
        <Layer>
          {recordSearch ? (
            <div className="cds--form-item">
              <label className="cds--label" htmlFor={`${id}-keys`}>
                Find by keys
              </label>
              <input
                id={`${id}-keys`}
                className="cds--text-input keyboard-shortcuts-recorder"
                data-key-recorder=""
                readOnly
                placeholder="Press keys…"
                value={formatRecording(searchKeys, keymap.platform)}
                aria-describedby={`${id}-keys-help`}
                onKeyDown={searchKeyDown}
              />
              <span id={`${id}-keys-help`} className="sr-only">
                Press a shortcut to list the commands bound to it. Backspace clears; Escape stops.
              </span>
            </div>
          ) : (
            <Search
              id={`${id}-search`}
              size="lg"
              labelText="Search shortcuts"
              placeholder="Search commands"
              closeButtonLabelText="Clear search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onClear={() => setQuery("")}
            />
          )}
        </Layer>
        <Switch
          labelText="Record keys"
          checked={recordSearch}
          onChange={(on) => {
            setRecordSearch(on);
            setSearchKeys({ chords: [] });
            if (on) requestAnimationFrame(() => document.getElementById(`${id}-keys`)?.focus());
          }}
        />
      </div>
      {error && <ErrorNotice message={error} />}
      {!store.loaded && store.error && (
        <ErrorNotice message={store.error} action={{ label: "Try again", onClick: store.reload }} />
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>
      {groups.length === 0 && <p className="keyboard-shortcuts-note">No commands match.</p>}
      {groups.map((group) => (
        <table key={group.name} className="keyboard-shortcuts-table">
          <caption>{group.name}</caption>
          <thead>
            <tr>
              <th scope="col">Command</th>
              <th scope="col">Shortcut</th>
              <th scope="col">Where</th>
              <th scope="col">Source</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {group.rows.map((row) => {
              const editingRow = editing?.command === row.command ? editing : undefined;
              return (
                <tr key={row.command} data-editing={editingRow ? "" : undefined}>
                  <th scope="row">{row.title}</th>
                  <td>
                    {editingRow ? (
                      <div className="keyboard-shortcuts-editing">
                        <input
                          // biome-ignore lint/a11y/noAutofocus: Change moves focus here to record keys.
                          autoFocus
                          className="cds--text-input keyboard-shortcuts-recorder"
                          data-key-recorder=""
                          readOnly
                          aria-label={`New keys for ${row.title}`}
                          aria-describedby={`${id}-record-help`}
                          placeholder="Press keys…"
                          value={formatRecording(editingRow.recording, keymap.platform)}
                          onKeyDown={recorderKeyDown(row)}
                        />
                        <span id={`${id}-record-help`} className="sr-only">
                          Press the new keys, or two keys one after the other for a sequence. Enter
                          saves, Backspace clears and Escape cancels.
                        </span>
                        {editingRow.pending && (
                          <div className="keyboard-shortcuts-conflict" role="alert">
                            {editingRow.pending.conflicts.map((conflict) => (
                              <p key={conflict.bindings.map((binding) => binding.command).join()}>
                                {conflictMessage(conflict, row.command, titles, keymap.platform)}
                              </p>
                            ))}
                            <div className="keyboard-shortcuts-conflict-actions">
                              <Button
                                className="small"
                                variant="primary"
                                disabled={saving}
                                onClick={() => {
                                  const pending = editingRow.pending;
                                  if (!pending) return;
                                  save(
                                    replaceConflicts(
                                      keymap,
                                      pending.user,
                                      row.command,
                                      pending.conflicts,
                                    ),
                                    `${row.title} is now ${formatRecording(editingRow.recording, keymap.platform)}.`,
                                  );
                                  focusRowAction(row.command);
                                }}
                              >
                                Replace
                              </Button>
                              <Button
                                className="small"
                                variant="secondary"
                                onClick={() => {
                                  setEditing(undefined);
                                  focusRowAction(row.command);
                                }}
                              >
                                Cancel
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : row.labels.length ? (
                      row.labels.map((label, index) => (
                        <span key={label} className="keyboard-shortcuts-key">
                          {index > 0 && " or "}
                          <kbd>{label}</kbd>
                          {row.desktopOnly.includes(row.keys[index] ?? "") && (
                            <span className="keyboard-shortcuts-note">Desktop app only</span>
                          )}
                        </span>
                      ))
                    ) : (
                      <span className="keyboard-shortcuts-note">None</span>
                    )}
                  </td>
                  <td>{row.where}</td>
                  <td>{row.changed ? "Changed" : "Default"}</td>
                  <td className="keyboard-shortcuts-actions">
                    <Button
                      id={`${id}-change-${row.command}`}
                      className="ghost small"
                      disabled={disabled || editingRow !== undefined}
                      aria-label={`Change ${row.title}`}
                      onClick={() => {
                        setStatus("");
                        setEditing({ command: row.command, recording: { chords: [] } });
                      }}
                    >
                      Change
                    </Button>
                    {row.keys.length > 0 && (
                      <Button
                        className="ghost small"
                        disabled={disabled}
                        aria-label={`Remove ${row.title}`}
                        onClick={() =>
                          save(
                            withCommandKeys(keymap.user, row.command, []),
                            `${row.title} has no shortcut.`,
                          )
                        }
                      >
                        Remove
                      </Button>
                    )}
                    {row.changed && (
                      <Button
                        className="ghost small"
                        disabled={disabled}
                        aria-label={`Reset ${row.title}`}
                        onClick={() =>
                          save(
                            withCommandKeys(keymap.user, row.command, undefined),
                            `${row.title} is back to its default.`,
                          )
                        }
                      >
                        Reset
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
      <table className="keyboard-shortcuts-table">
        <caption>In lists, menus and fields</caption>
        <thead>
          <tr>
            <th scope="col">Action</th>
            <th scope="col">Keys</th>
          </tr>
        </thead>
        <tbody>
          {widgetKeys.map((entry) => (
            <tr key={entry.keys}>
              <th scope="row">{entry.action}</th>
              <td>
                <kbd>{entry.keys}</kbd>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {confirmReset && (
        <Modal
          title="Reset all shortcuts?"
          size="sm"
          busy={saving}
          initialFocus=".cds--btn--secondary"
          onClose={() => setConfirmReset(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmReset(false)}>
                Cancel
              </Button>
              <Button
                className="destructive"
                disabled={saving}
                onClick={() => {
                  setConfirmReset(false);
                  save(emptyUserKeymap, "All shortcuts are back to their defaults.");
                }}
              >
                Reset All Shortcuts
              </Button>
            </>
          }
        >
          <p>
            Every command goes back to its default keys. Export first to keep a copy of your
            changes.
          </p>
        </Modal>
      )}
    </section>
  );
}
