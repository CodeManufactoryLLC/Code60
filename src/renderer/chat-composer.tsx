import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  availableCommands,
  type ChatDelivery,
  type Command,
  type SessionCommand,
} from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { CommandPreview } from "./command-composer.js";
import { savedCommandId } from "./command-registry.js";
import { Icon } from "./icons.js";
import { useItemSource } from "./item-commands.js";
import { shortcutPlatform } from "./keymap.js";

/** Commands offered while the caret is inside a leading `$` token. */
export function matchingCommands(commands: readonly Command[], text: string, cursor: number) {
  const token = /^\$([^\s]*)/.exec(text);
  if (!token || cursor < 1 || cursor > token[0].length) return [];
  const query = (token[1] ?? "").toLowerCase();
  return availableCommands(commands).filter(
    (entry) => entry.name.includes(query) || entry.title.toLowerCase().includes(query),
  );
}

/** The canonical `$name` token replaces whatever was typed; arguments stay editable. */
export function insertCommand(text: string, name: string) {
  const prefix = `$${name} `;
  return { text: prefix + text.replace(/^\$\S*\s?/, ""), caret: prefix.length };
}

function suggestions(
  commands: readonly Command[],
  agent: readonly SessionCommand[] | undefined,
  text: string,
  cursor: number,
) {
  const token = /^\/(\S*)/.exec(text);
  if (!token) return matchingCommands(commands, text, cursor);
  if (!agent || cursor < 1 || cursor > token[0].length) return [];
  const query = (token[1] ?? "").toLowerCase();
  return agent
    .filter(
      ({ name, description }) =>
        name.toLowerCase().includes(query) || description.toLowerCase().includes(query),
    )
    .map(({ name, description }) => ({
      id: "agent-" + name,
      name,
      title: description,
      slash: true,
    }));
}

export type ComposerKey =
  | { type: "send"; delivery?: ChatDelivery }
  | { type: "insert" }
  | { type: "select"; index: number }
  | { type: "dismiss" };

/**
 * Enter sends, Shift+Enter breaks the line, and an open command list takes the keys first. While a
 * turn runs, Enter queues the message and Cmd+Enter (macOS) or Ctrl+Enter sends it now.
 */
export function composerKey(input: {
  key: string;
  shiftKey: boolean;
  composing: boolean;
  /** Commands currently offered; zero when the list is closed. */
  options: number;
  selected: number;
  /** A turn is running, so a message is queued or interrupts it. */
  busy?: boolean;
  /** Cmd on macOS, Ctrl elsewhere, was held. */
  modifier?: boolean;
}): ComposerKey | null {
  if (input.composing) return null;
  if (input.options > 0) {
    if (input.key === "Escape") return { type: "dismiss" };
    if (input.key === "ArrowDown" || input.key === "ArrowUp") {
      const step = input.key === "ArrowDown" ? 1 : -1;
      return { type: "select", index: (input.selected + step + input.options) % input.options };
    }
    if (input.key === "Tab" || (input.key === "Enter" && !input.shiftKey))
      return { type: "insert" };
  }
  if (input.key !== "Enter" || input.shiftKey) return null;
  if (!input.busy) return { type: "send" };
  return { type: "send", delivery: input.modifier ? "interrupt" : "queue" };
}

/** The shortcut that sends now while a turn runs, as tooltips show it. */
export function sendNowShortcut(platform = shortcutPlatform()): string {
  return platform === "mac" ? "⌘Enter" : "Ctrl+Enter";
}

/** Opening a conversation may place the caret, but never steals focus from other work. */
function canTakeAutoFocus(root: HTMLElement): boolean {
  if (root.closest('dialog[open], [role="dialog"]')) return true;
  if (document.querySelector('dialog[open], [role="dialog"]')) return false;
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return true;
  if (root.contains(active)) return true;
  return Boolean(
    active.closest(".orchestration-chat-page, cds-aichat-history-shell, .review-panel"),
  );
}

export interface ChatComposerProps {
  active: boolean;
  label: string;
  draft: string;
  disabled: boolean;
  canSend: boolean;
  onEdit(text: string): void;
  onImages?(files: File[]): void;
  hasImages?: boolean;
  /**
   * Resolves true once the message was accepted; the owner then clears the draft. While `busy`,
   * `delivery` says whether to queue the message or interrupt the running turn.
   */
  onSend(text: string, delivery?: ChatDelivery): Promise<boolean>;
  stop?: (() => unknown) | undefined;
  /**
   * A turn is running: the field stays editable and Queue and Send now sit beside Stop. Enter
   * queues and Cmd/Ctrl+Enter sends now.
   */
  busy?: boolean;
  commands?: readonly Command[] | undefined;
  agentCommands?: readonly SessionCommand[] | undefined;
  limit?: number;
  /** A new truthy value requests focus once. */
  focus?: number | boolean | undefined;
  /** Session controls shown beside Send. */
  controls?: ReactNode;
  /** Attachments and hints about the draft, shown above the text. */
  tray?: ReactNode;
  /** Keep the controls but offer no text entry. */
  hideInput?: boolean;
  /**
   * False while the conversation is retained off screen. Its draft is kept, but only
   * the conversation on screen has a text field to find, focus or type into.
   */
  present?: boolean;
}

/**
 * The dock at the bottom of every chat. The draft is owned by the caller and read
 * directly, so what is typed, sent and restored is always one value.
 */
export function ChatComposer({
  active,
  label,
  draft,
  disabled,
  canSend,
  onEdit,
  onImages,
  hasImages = false,
  onSend,
  stop,
  busy = false,
  commands,
  agentCommands,
  limit = 1_000_000,
  focus,
  controls,
  tray,
  hideInput = false,
  present = true,
}: ChatComposerProps) {
  const id = useId();
  const root = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  const mounted = useRef(true);
  const requested = useRef<number | boolean>(false);
  // The accepted text leaves the field at once; a refused send shows it again.
  const [sending, setSending] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [selected, setSelected] = useState(0);
  const value = sending !== null && draft === sending ? "" : draft;
  const offered = commands && !disabled && !dismissed ? commands : [];
  const agent = !disabled && !dismissed ? agentCommands : undefined;
  const matches = suggestions(offered, agent, value, cursor);
  const hint = agentCommands?.find((command) => value === "/" + command.name + " ")?.hint;
  const open = focused && matches.length > 0;
  const index = Math.min(selected, Math.max(0, matches.length - 1));
  const listId = `${id}-commands`;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const field = !hideInput && present;
  useLayoutEffect(() => {
    const element = input.current;
    if (!element || !field) return;
    void value;
    // Grow with the text up to the CSS maximum, then scroll inside the field.
    element.style.height = "auto";
    if (element.scrollHeight > 0) element.style.height = `${element.scrollHeight}px`;
    if (caret.current !== null) {
      element.focus();
      element.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [value, field]);
  useEffect(() => {
    if (!focus || !active || disabled || requested.current === focus) return;
    requested.current = focus;
    if (root.current && canTakeAutoFocus(root.current)) input.current?.focus();
  }, [focus, active, disabled]);

  const insert = (command: Command | { name: string; slash: boolean }) => {
    const prefix = "/" + command.name + " ";
    const next =
      "slash" in command
        ? { text: prefix + value.replace(/^\/\S*\s?/, ""), caret: prefix.length }
        : insertCommand(value, command.name);
    caret.current = next.caret;
    setCursor(next.caret);
    setDismissed(true);
    onEdit(next.text);
  };
  // A shortcut bound to a saved Command inserts it here, in the chat on screen, as choosing it
  // from the list does; nothing is sent until Enter.
  useItemSource({
    kind: "composer",
    describe: () => {
      const element = root.current;
      if (!commands || disabled || !field || !active || !element) return undefined;
      if (element.closest("[hidden], [inert]")) return undefined;
      return {
        title: label,
        actions: availableCommands(commands).map((command) => ({
          command: savedCommandId(command.id),
          label: `$${command.name}`,
          run: () => insert(command),
        })),
      };
    },
  });
  const submit = async (delivery?: ChatDelivery) => {
    const text = value.trim();
    if (!canSend || (!text && !hasImages) || sending !== null) return;
    // The chat owner moves images and their caption out of the draft synchronously.
    // Its receipt must not lock Queue or Send now for the next message.
    if (hasImages) {
      await onSend(text, delivery);
      return;
    }
    setSending(draft);
    try {
      await (delivery ? onSend(text, delivery) : onSend(text));
    } finally {
      if (mounted.current) setSending(null);
    }
  };
  return (
    <section
      className="chat-composer"
      ref={root}
      aria-label="Chat composer"
      data-can-send={canSend || undefined}
    >
      {tray && <div className="chat-composer-tray">{tray}</div>}
      {field && commands && !open && <CommandPreview text={value} commands={commands} />}
      {field && open && (
        <div className="command-picker">
          <div role="listbox" id={listId} aria-label="Commands">
            {matches.map((command, position) => (
              <button
                type="button"
                role="option"
                tabIndex={-1}
                key={command.id}
                id={`${listId}-${command.id}`}
                aria-selected={position === index}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insert(command)}
              >
                <span>
                  {"slash" in command ? "/" : "$"}
                  {command.name}
                </span>
                <span>{command.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {field && hint && (
        <small id={id + "-hint"} className="agent-command-hint">
          {hint}
        </small>
      )}
      {field && (
        <textarea
          ref={input}
          id={id}
          className="chat-composer-input"
          aria-label={label}
          // Stays a multiline textbox; the command list is announced as its suggestions.
          aria-autocomplete={commands || agentCommands?.length ? "list" : undefined}
          aria-describedby={hint ? id + "-hint" : undefined}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={
            open && matches[index] ? `${listId}-${matches[index].id}` : undefined
          }
          placeholder={hint || (commands ? "Message" : label)}
          rows={2}
          value={value}
          disabled={disabled}
          maxLength={limit}
          // Windows native spellchecking of long pasted code or JSON can keep the app
          // from exiting. Prompts are often code, like the other code editors.
          spellCheck={false}
          onPaste={(event) => {
            if (!onImages) return;
            const { files, items } = event.clipboardData;
            const images = files.length
              ? [...files].filter((file) => file.type.startsWith("image/"))
              : Array.from(items ?? []).flatMap((item) => {
                  const file =
                    item.kind === "file" && item.type.startsWith("image/")
                      ? item.getAsFile()
                      : null;
                  return file ? [file] : [];
                });
            if (!images.length) return;
            event.preventDefault();
            onImages(images);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
          onChange={(event) => {
            onEdit(event.target.value);
            setCursor(event.target.selectionStart);
            setSelected(0);
            setDismissed(false);
          }}
          onKeyDown={(event) => {
            // Selection events can trail input, so read the caret from the field itself.
            const element = event.currentTarget;
            const live = suggestions(offered, agent, element.value, element.selectionStart);
            const position = Math.min(selected, Math.max(0, live.length - 1));
            const action = composerKey({
              key: event.key,
              shiftKey: event.shiftKey,
              composing: event.nativeEvent.isComposing,
              options: live.length,
              selected: position,
              busy,
              modifier: shortcutPlatform() === "mac" ? event.metaKey : event.ctrlKey,
            });
            if (!action) return;
            event.preventDefault();
            if (action.type === "dismiss") setDismissed(true);
            else if (action.type === "select") {
              setSelected(action.index);
              document
                .getElementById(`${listId}-${live[action.index]?.id}`)
                ?.scrollIntoView({ block: "nearest" });
            } else if (action.type === "insert") {
              const command = live[position];
              if (command) insert(command);
            } else void submit(action.delivery);
          }}
        />
      )}
      <div className="chat-composer-actions">
        <div className="chat-composer-controls">{controls}</div>
        {!hideInput && busy && (
          <>
            {stop && (
              <Button
                type="button"
                className="icon-button chat-composer-stop"
                aria-label="Stop"
                data-tooltip="Stop"
                onClick={() => void stop()}
              >
                <Icon name="stop" aria-hidden="true" />
              </Button>
            )}
            <Button
              type="button"
              className="icon-button chat-composer-queue"
              aria-label="Queue"
              data-tooltip="Queue"
              disabled={disabled || !canSend || (!value.trim() && !hasImages) || sending !== null}
              onClick={() => void submit("queue")}
            >
              <Icon name="time" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="primary"
              className="icon-button chat-composer-send-now"
              aria-label="Send now"
              data-tooltip={`Send now (${sendNowShortcut()})`}
              disabled={disabled || !canSend || (!value.trim() && !hasImages) || sending !== null}
              onClick={() => void submit("interrupt")}
            >
              <Icon name="arrow--up" aria-hidden="true" />
            </Button>
          </>
        )}
        {!hideInput &&
          !busy &&
          (stop ? (
            <Button
              type="button"
              className="icon-button chat-composer-stop"
              aria-label="Stop"
              data-tooltip="Stop"
              onClick={() => void stop()}
            >
              <Icon name="stop" aria-hidden="true" />
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              className="icon-button chat-composer-send"
              aria-label="Send"
              data-tooltip="Send"
              disabled={disabled || !canSend || (!value.trim() && !hasImages) || sending !== null}
              onClick={() => void submit()}
            >
              <Icon name="arrow--up" aria-hidden="true" />
            </Button>
          ))}
      </div>
    </section>
  );
}
