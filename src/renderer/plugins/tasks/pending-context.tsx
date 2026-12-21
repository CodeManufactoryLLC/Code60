import { useEffect, useRef } from "react";
import {
  type SpecContextItemInput,
  specContextItemInputSchema,
  specContextProblems,
} from "../../../bridge/index.js";
import { Button, ErrorNotice } from "../../kit.js";
import { ContextFields } from "../specs/specs-context.js";
import {
  type ContextDraft,
  contextPathLabel,
  contextSave,
  newContextDraft,
} from "../specs/specs-model.js";

export interface PendingEditor {
  draft: ContextDraft;
  index?: number;
}

function label(item: SpecContextItemInput) {
  if (item.kind === "note") return item.title;
  if (item.kind === "file") return contextPathLabel(item.path);
  return item.label ? `${item.label} (${item.url})` : item.url;
}

export function PendingContext({
  items,
  editor,
  busy,
  unconfirmed,
  destination,
  onEdit,
  onChange,
  onConfirm,
}: {
  items: SpecContextItemInput[];
  editor: PendingEditor | undefined;
  busy: boolean;
  unconfirmed: ReadonlySet<SpecContextItemInput>;
  destination: string | undefined;
  onEdit(editor: PendingEditor | undefined): void;
  onChange(items: SpecContextItemInput[]): void;
  onConfirm(item: SpecContextItemInput): void;
}) {
  const fields = useRef<HTMLDivElement>(null);
  const editing = !!editor;
  useEffect(() => {
    if (editing) fields.current?.querySelector("input")?.focus();
  }, [editing]);

  const save = editor && contextSave(editor.draft);
  let next: SpecContextItemInput[] | undefined;
  let problem: string | undefined;
  if (editor && save?.action === "add") {
    const result = specContextItemInputSchema.safeParse(save.item, { jitless: true });
    if (!result.success) problem = result.error.issues[0]?.message;
    else {
      next =
        editor.index === undefined
          ? [...items, result.data]
          : items.with(editor.index, result.data);
      problem = specContextProblems(next);
    }
  }
  const disabled = busy || !!editor;
  return (
    <section className="pending-context" aria-label="Context">
      {items.length > 0 && (
        <ol aria-label="Pending context">
          {items.map((item, index) => {
            const name = label(item);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: duplicate labels are allowed, and all edit state lives outside these rows.
              <li key={`${index}-${name}`}>
                <span>
                  {index + 1}. {name}
                </span>
                {unconfirmed.has(item) && (
                  <Button
                    className="small"
                    disabled={disabled}
                    aria-label={`Confirm ${name} in ${destination}`}
                    onClick={() => onConfirm(item)}
                  >
                    Confirm in {destination}
                  </Button>
                )}
                <Button
                  className="small"
                  disabled={disabled}
                  aria-label={`Edit ${name}`}
                  onClick={() =>
                    onEdit({
                      index,
                      draft: item.kind === "link" ? { ...item, label: item.label ?? "" } : item,
                    })
                  }
                >
                  Edit
                </Button>
                <Button
                  className="small"
                  disabled={disabled}
                  aria-label={`Remove ${name}`}
                  onClick={() => onChange(items.toSpliced(index, 1))}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ol>
      )}
      {items.some((item) => unconfirmed.has(item)) && (
        <p role="status">
          Confirm, edit or remove each file before creating this spec in {destination}.
        </p>
      )}
      {editor ? (
        <>
          <div ref={fields}>
            <ContextFields
              draft={editor.draft}
              onChange={(draft) => onEdit({ ...editor, draft })}
            />
          </div>
          {problem && (
            <ErrorNotice message={`Could not use this ${editor.draft.kind}. ${problem}.`} />
          )}
          <Button
            className="small"
            variant="secondary"
            disabled={busy || !next || !!problem}
            onClick={() => {
              if (next && !problem && !busy) onChange(next);
            }}
          >
            {editor.index === undefined ? "Add" : "Apply changes"}
            {editor.draft.kind === "file" && destination ? ` in ${destination}` : ""}
          </Button>
          <Button className="small" disabled={busy} onClick={() => onEdit(undefined)}>
            Discard changes
          </Button>
        </>
      ) : (
        (["note", "file", "link"] as const).map((kind) => (
          <Button
            key={kind}
            className="small"
            disabled={busy}
            onClick={() => onEdit({ draft: newContextDraft(kind) })}
          >
            Add {kind}
          </Button>
        ))
      )}
    </section>
  );
}
