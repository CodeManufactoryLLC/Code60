import { Link } from "@carbon/react";
import { type ComponentProps, useState } from "react";
import {
  SPEC_LIMITS,
  type SpecContextChanges,
  type SpecContextItem,
  type SpecContextItemInput,
  type SpecContextKind,
  specContextProblems,
} from "../../../bridge/index.js";
import {
  Button as AppButton,
  DropdownMenu,
  ErrorNotice,
  errorMessage,
  formatDateTime,
  Icon,
  Modal,
  Textarea,
  TextInput,
} from "../../kit.js";
import type { SpecsApi } from "./specs-api.js";
import {
  CONTEXT_ACTION_LABELS,
  CONTEXT_KIND_LABELS,
  type ContextDraft,
  type ContextRow,
  contextRows,
  contextSave,
  editContextDraft,
  newContextDraft,
  noteCount,
} from "./specs-model.js";

/** The person's changes to the open spec's context, each sent with the spec's revision. */
export interface SpecContextControls {
  add(item: SpecContextItemInput): Promise<unknown>;
  update(itemId: string, changes: SpecContextChanges, expected?: string): Promise<unknown>;
  refresh(itemId: string, expected?: string): Promise<unknown>;
  remove(itemId: string): Promise<unknown>;
}

const KIND_ICONS: Record<SpecContextKind, ComponentProps<typeof Icon>["name"]> = {
  note: "document",
  file: "attachment",
  link: "link",
};

type Dialog =
  | { type: "draft"; draft: ContextDraft; saved?: SpecContextItem | undefined }
  | { type: "remove"; row: ContextRow };

/**
 * The spec's context: notes, project files and links the person attached. It sits beside the
 * steps, so it stays open to changes at every step and while the chat works.
 */
export function SpecContextPanel({
  context,
  controls,
  reveal,
  openFile,
  openLink,
  active,
}: {
  context: readonly SpecContextItem[];
  controls: SpecContextControls;
  reveal?: ((path: string) => Promise<boolean> | undefined) | undefined;
  openFile?: ((path: string) => void) | undefined;
  openLink: SpecsApi["openWebLink"];
  active: boolean;
}) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [rowError, setRowError] = useState("");
  const rows = contextRows(context);

  /** Runs a change; a dialog closes when it saves and shows the host's words when it does not. */
  async function save(change: () => Promise<unknown>, inDialog: boolean) {
    if (saving) return;
    setSaving(true);
    setError("");
    setRowError("");
    try {
      await change();
      if (inDialog) setDialog(null);
    } catch (cause) {
      (inDialog ? setError : setRowError)(errorMessage(cause, "Try again."));
    } finally {
      setSaving(false);
    }
  }
  const open = (next: Dialog) => {
    setError("");
    setDialog(next);
  };
  const run = (row: ContextRow, action: ContextRow["actions"][number]) => {
    const item = row.item;
    const draft = action === "edit" ? editContextDraft(item) : undefined;
    if (draft) open({ type: "draft", draft, saved: item });
    else if (action === "refresh")
      void save(
        () => controls.refresh(item.id, ...(item.attachment ? [item.attachment.digest] : [])),
        false,
      );
    else if (action === "open" && item.kind === "link") void openLink({ url: item.url });
    else if (action === "remove") open({ type: "remove", row });
  };
  const revealAction = (attachment: SpecContextItem["attachment"]) =>
    attachment && reveal && (!attachment.unavailable || attachment.unavailable === "unreadable")
      ? [
          {
            id: "specs-context-reveal",
            label: attachment.label,
            run: () =>
              void save(async () => {
                await reveal(attachment.path);
              }, false),
          },
        ]
      : [];
  const fileName = (row: ContextRow) => {
    const file = row.item.attachment;
    if (!file) return row.name;
    const label = file.path === row.name ? row.name : `${row.name} · ${file.path}`;
    if (!openFile || file.unavailable) return label;
    return (
      <Link
        href="#"
        onClick={(event) => {
          event.preventDefault();
          openFile(file.path);
        }}
      >
        {label}
      </Link>
    );
  };
  const submit = (draft: ContextDraft, saved: SpecContextItem | undefined) => {
    const change = contextSave(draft, saved);
    if (!change) return;
    void save(
      () =>
        change.action === "add"
          ? controls.add(change.item)
          : controls.update(
              change.itemId,
              change.changes,
              ...(saved?.attachment ? [saved.attachment.digest] : []),
            ),
      true,
    );
  };

  return (
    <section id="specs-context" className="specs-context" aria-label="Context">
      <div className="specs-context-head">
        <h3>Attachments</h3>
        <DropdownMenu
          label="Add"
          active={active}
          disabled={saving}
          items={(["note", "file", "link"] as const).map((kind) => ({
            id: `specs-context-add-${kind}`,
            label: CONTEXT_KIND_LABELS[kind],
            icon: KIND_ICONS[kind],
            run: () => open({ type: "draft", draft: newContextDraft(kind) }),
          }))}
        />
      </div>
      {rowError && <ErrorNotice message={rowError} />}
      {rows.length === 0 ? (
        <p className="specs-note">No context yet.</p>
      ) : (
        <ul className="specs-context-list">
          {rows.map((row) => (
            <li key={row.item.id} className="specs-context-row">
              <Icon name={KIND_ICONS[row.item.kind]} className="carbon-icon" />
              <span className="specs-context-name" title={row.name}>
                <span className="sr-only">{CONTEXT_KIND_LABELS[row.item.kind]}: </span>
                {fileName(row)}
              </span>
              <span className="specs-context-meta">
                {[row.size, row.copiedAt && `Copied ${formatDateTime(row.copiedAt)}`]
                  .filter(Boolean)
                  .join(", ")}
              </span>
              <DropdownMenu
                iconOnly
                label={`Actions for ${row.name}`}
                active={active}
                disabled={saving}
                items={[
                  ...revealAction(row.item.attachment),
                  ...row.actions.map((action) => ({
                    id: `specs-context-${action}`,
                    label: CONTEXT_ACTION_LABELS[action],
                    ...(action === "remove" ? { danger: true } : {}),
                    run: () => run(row, action),
                  })),
                ]}
              />
            </li>
          ))}
        </ul>
      )}
      {dialog?.type === "draft" && (
        <ContextDialog
          draft={dialog.draft}
          editing={!!dialog.saved}
          busy={saving}
          error={error}
          onChange={(draft) => setDialog({ ...dialog, draft })}
          onSave={() => submit(dialog.draft, dialog.saved)}
          onClose={() => setDialog(null)}
          canSave={!!contextSave(dialog.draft, dialog.saved)}
        />
      )}
      {dialog?.type === "remove" && (
        <Modal
          title={`Remove ${dialog.row.name}?`}
          busy={saving}
          size="sm"
          onClose={() => setDialog(null)}
          footer={
            <>
              <AppButton variant="secondary" disabled={saving} onClick={() => setDialog(null)}>
                Cancel
              </AppButton>
              <AppButton
                className="destructive"
                disabled={saving}
                onClick={() => void save(() => controls.remove(dialog.row.item.id), true)}
              >
                Remove
              </AppButton>
            </>
          }
        >
          {error && <ErrorNotice message={error} />}
          <p>
            This removes the {CONTEXT_KIND_LABELS[dialog.row.item.kind].toLowerCase()} from the
            spec.
            {dialog.row.item.attachment &&
              !dialog.row.item.attachment.unavailable &&
              " The file stays in Files."}
          </p>
        </Modal>
      )}
    </section>
  );
}

/** Note, File or Link: add one, or edit a saved note or link. */
export function ContextDialog({
  draft,
  editing,
  busy,
  error,
  canSave,
  onChange,
  onSave,
  onClose,
}: {
  draft: ContextDraft;
  editing: boolean;
  busy: boolean;
  error: string;
  canSave: boolean;
  onChange(draft: ContextDraft): void;
  onSave(): void;
  onClose(): void;
}) {
  const kind = CONTEXT_KIND_LABELS[draft.kind];
  const title = editing ? `Edit ${kind.toLowerCase()}` : `Add ${kind.toLowerCase()}`;
  const tooLong = draft.kind === "note" ? specContextProblems([draft]) : undefined;
  return (
    <Modal
      title={title}
      busy={busy}
      size={draft.kind === "note" ? "md" : "sm"}
      onClose={onClose}
      footer={
        <>
          <AppButton variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton variant="primary" disabled={busy || !canSave || !!tooLong} onClick={onSave}>
            {editing ? "Save" : "Add"}
          </AppButton>
        </>
      }
    >
      {error && <ErrorNotice message={error} />}
      <ContextFields draft={draft} onChange={onChange} />
    </Modal>
  );
}

/** Shared by the saved spec and the pending items in New spec. */
export function ContextFields({
  draft,
  onChange,
}: {
  draft: ContextDraft;
  onChange(draft: ContextDraft): void;
}) {
  const tooLong = draft.kind === "note" ? specContextProblems([draft]) : undefined;
  return (
    <>
      {draft.kind === "note" && (
        <>
          <TextInput
            className="field-name"
            labelText="Title"
            value={draft.title}
            maxLength={SPEC_LIMITS.contextTitle}
            onChange={(event) => onChange({ ...draft, title: event.target.value })}
          />
          <Textarea
            labelText="Text"
            hideLabel={false}
            rows={10}
            helperText={noteCount(draft.text)}
            invalid={!!tooLong}
            invalidText={tooLong}
            value={draft.text}
            onChange={(event) => onChange({ ...draft, text: event.target.value })}
          />
        </>
      )}
      {draft.kind === "file" && (
        <TextInput
          labelText="Path in the project folder"
          placeholder="src/index.ts"
          value={draft.path}
          maxLength={SPEC_LIMITS.contextPath}
          onChange={(event) => onChange({ ...draft, path: event.target.value })}
        />
      )}
      {draft.kind === "link" && (
        <>
          <TextInput
            labelText="Address"
            placeholder="https://"
            value={draft.url}
            maxLength={SPEC_LIMITS.contextUrl}
            onChange={(event) => onChange({ ...draft, url: event.target.value })}
          />
          <TextInput
            className="field-name"
            labelText="Label (optional)"
            value={draft.label}
            maxLength={SPEC_LIMITS.contextTitle}
            onChange={(event) => onChange({ ...draft, label: event.target.value })}
          />
        </>
      )}
    </>
  );
}
