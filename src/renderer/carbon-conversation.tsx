import {
  BusEventType,
  ChatCustomElement,
  type ChatInstance,
  getRawText,
  type MessageRequest,
  type RenderUserDefinedState,
  textToDoc,
} from "@carbon/ai-chat";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CarbonTranscript } from "./carbon-transcript.js";
import { commandSuggestions } from "./command-composer.js";
import { chatEntries, type EmbeddedChatProps } from "./embedded-chat.js";

const Viewport = createContext<EmbeddedChatProps["onViewport"]>(undefined);
const CompactMode = createContext(false);
function bindTurnHost(
  element: HTMLElement | null,
  isUser: boolean,
  compact: boolean,
  onViewport: EmbeddedChatProps["onViewport"],
): boolean {
  let node: HTMLElement | null = element;
  let messageMarked = false;
  let viewportBound = !onViewport;
  while (node && (!messageMarked || !viewportBound)) {
    const root = node.getRootNode();
    if (root instanceof ShadowRoot) suppressShadowFocus(root, compact);
    if (!messageMarked && node.classList.contains("cds-aichat--message")) {
      if (isUser) node.setAttribute("data-code60-user-turn", "");
      else node.removeAttribute("data-code60-user-turn");
      messageMarked = true;
    }
    if (
      !viewportBound &&
      node instanceof HTMLDivElement &&
      getComputedStyle(node).overflowY === "auto"
    ) {
      onViewport?.(node);
      viewportBound = true;
    }
    node =
      node.assignedSlot ??
      node.parentElement ??
      (root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : null);
  }
  return messageMarked;
}
const Entries = createContext<{
  turns: ReturnType<typeof chatEntries>;
  transcript: CarbonTranscript;
} | null>(null);
function Entry({ id, slot }: { id: string; slot: unknown }) {
  const onViewport = useContext(Viewport);
  const compact = useContext(CompactMode);
  const entries = useContext(Entries);
  const turn = entries?.turns.get(id);
  const isUserProp = turn?.from === "user";
  const current = entries?.transcript.isCurrent(id, slot) ?? false;
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!current || !ref.current) return;
    const isUser =
      isUserProp || Boolean(ref.current.querySelector("article.event.prompt:not(.automatic)"));
    if (bindTurnHost(ref.current, isUser, compact, onViewport)) return;
    const frame = requestAnimationFrame(() => {
      if (ref.current) bindTurnHost(ref.current, isUser, compact, onViewport);
    });
    return () => cancelAnimationFrame(frame);
  }, [current, isUserProp, compact, onViewport]);
  return current ? <div ref={ref}>{turn?.children}</div> : null;
}
function renderEntry(state: RenderUserDefinedState) {
  const key = state.fullMessage?.id;
  return key ? <Entry id={key} slot={state.messageItem?.user_defined?.slot} /> : null;
}
// Code60 supplies each snapshot. Carbon only needs session state in memory.
const memorySession = { onStateChange() {} };
const frame = { showFrame: false };
const off = { isOn: false };
const history = { isOn: false, showMobileMenu: false };

const CODE60_SHADOW_SHEET = Symbol.for("code60.shadow-focus-sheet");
const CODE60_COMPACT_SHADOW_SHEET = Symbol.for("code60.shadow-compact-sheet");
let shadowFocusSheet: CSSStyleSheet | null | undefined;
let shadowCompactSheet: CSSStyleSheet | null | undefined;
function getShadowFocusSheet(): CSSStyleSheet | null {
  if (shadowFocusSheet !== undefined) return shadowFocusSheet;
  if (typeof CSSStyleSheet !== "function" || !("replaceSync" in CSSStyleSheet.prototype)) {
    shadowFocusSheet = null;
    return null;
  }
  const sheet = new CSSStyleSheet();
  (sheet as unknown as Record<symbol, boolean>)[CODE60_SHADOW_SHEET] = true;
  sheet.replaceSync(
    ":focus:not(:focus-visible){outline:none !important;box-shadow:none !important;}" +
      ":focus-visible{outline:2px solid var(--focus-outline, #0f62fe) !important;outline-offset:-2px !important;}" +
      ":host .cds--btn:focus:not(:focus-visible)," +
      ".cds--btn:focus:not(:focus-visible)," +
      ":host .cds-custom--btn:focus:not(:focus-visible)," +
      ".cds-aichat--chain-of-thought-accordion-item button.cds-aichat--chain-of-thought-accordion-item-header:focus:not(:focus-visible)" +
      "{outline:none !important;box-shadow:none !important;}" +
      ":host .cds--btn:not(.cds--btn--tertiary,.cds--btn--danger--tertiary):focus:not(:focus-visible)," +
      ".cds--btn:not(.cds--btn--tertiary,.cds--btn--danger--tertiary):focus:not(:focus-visible)" +
      "{border-color:transparent !important;}" +
      ":host .cds-aichat--messages" +
      "{block-size:auto !important;min-block-size:100% !important;}" +
      ":host .cds-aichat--message--request .cds-aichat--message__avatar-line," +
      ":host .cds-aichat--message[data-code60-user-turn] .cds-aichat--message__avatar-line" +
      "{display:none !important;}" +
      ":host .cds-aichat--message--request," +
      ":host .cds-aichat--message[data-code60-user-turn]" +
      "{padding-block-start:0.875rem !important;}" +
      ":host .cds-aichat--message__avatar-line" +
      "{padding-block-start:14px !important;}" +
      ":host .cds-aichat--message--response .cds-aichat--message__avatar-line .cds-aichat--message__label" +
      "{padding-block:0.25rem !important;}" +
      ":host .cds-aichat--message--response .cds-aichat--message__avatar-line + .cds-aichat--message--padding" +
      "{padding-block-start:0.125rem !important;}" +
      ":host .cds-aichat--message:not(.cds-aichat--message--with-avatar-line):not(.cds-aichat--message--custom) .cds-aichat--message-vertical-padding," +
      ":host .cds-aichat--message:not(.cds-aichat--message--with-avatar-line):not(.cds-aichat--message--custom) .cds-aichat--ui-customization-element--response" +
      "{padding-block-start:0.5rem !important;}" +
      ":host .cds-aichat--message.cds-aichat--message--last-message .cds-aichat--message--padding" +
      "{padding-block-end:0.75rem !important;}" +
      ":host .cds-aichat--input-container--expanded," +
      ".cds-aichat--input-container--expanded" +
      "{display:grid !important;grid-template-columns:minmax(0,1fr) auto !important;grid-template-rows:auto auto minmax(0,1fr) auto !important;align-items:stretch !important;padding:0 !important;}" +
      ".cds-aichat--input-container--expanded > .cds-aichat--input-uploads-and-autocomplete" +
      "{grid-column:1 / -1 !important;grid-row:1 !important;margin-inline-end:0 !important;}" +
      ".cds-aichat--input-container--expanded > .cds-aichat--field-messaging-container" +
      "{grid-column:1 / -1 !important;grid-row:2 !important;margin-inline-end:0 !important;}" +
      ":host .cds-aichat--input-container--expanded .cds-aichat--input-text-area," +
      ".cds-aichat--input-container--expanded .cds-aichat--input-text-area" +
      "{grid-column:1 / -1 !important;grid-row:3 !important;display:flex !important;flex-direction:column !important;align-items:stretch !important;margin:0 !important;padding:0 !important;inline-size:100% !important;block-size:100% !important;min-block-size:var(--code60-input-text-min-height,clamp(3.5rem,10dvh,5.5rem)) !important;cursor:text;}" +
      ".cds-aichat--input-container--expanded .cds-aichat--input-text-area > ::slotted([slot=editor])" +
      "{display:flex !important;flex-direction:column !important;flex:1 1 auto !important;inline-size:100% !important;block-size:100% !important;min-block-size:100% !important;}" +
      ".cds-aichat--input-container--expanded ::slotted([slot=message-actions]:not([data-prompt-line-slot]))" +
      "{grid-column:1 !important;grid-row:4 !important;align-self:center !important;padding-inline-start:0.5rem !important;}" +
      ".cds-aichat--input-container--expanded .cds-aichat--input-send-control-container" +
      "{grid-column:2 !important;grid-row:4 !important;justify-self:end !important;align-self:center !important;margin:0 !important;padding:0.375rem 0.5rem !important;}" +
      ":host([slot=editor])" +
      "{display:flex !important;flex-direction:column !important;flex:1 1 auto !important;inline-size:100% !important;block-size:100% !important;}" +
      ":host([slot=editor]) > .frame" +
      "{display:flex !important;flex-direction:column !important;flex:1 1 auto !important;inline-size:100% !important;block-size:100% !important;}" +
      ":host([slot=editor]) > .frame > ::slotted([slot=editor])" +
      "{flex:1 1 auto !important;inline-size:100% !important;block-size:100% !important;min-block-size:100% !important;}" +
      ".cds-aichat--input-textarea-grow" +
      "{display:grid !important;flex:1 1 auto !important;inline-size:100% !important;block-size:100% !important;min-block-size:100% !important;}" +
      ".cds-aichat--input-textarea," +
      ".cds-aichat--input-textarea-mirror" +
      "{box-sizing:border-box !important;inline-size:100% !important;block-size:100% !important;min-block-size:100% !important;padding:0.75rem 0.75rem 0.25rem !important;}" +
      ".cds-aichat--input-pm-content" +
      "{box-sizing:border-box !important;flex:1 1 auto !important;inline-size:100% !important;block-size:100% !important;min-block-size:100% !important;padding:0.75rem 0.75rem 0.25rem !important;}" +
      ":host([content-max-width]:not([show-workspace])) .input-and-messages:not(.at-max-width)>.input-after," +
      ".input-and-messages>.input-after" +
      "{margin-block-end:var(--code60-input-after-margin-end,0.5rem) !important;}",
  );
  shadowFocusSheet = sheet;
  return sheet;
}

function getShadowCompactSheet(): CSSStyleSheet | null {
  if (shadowCompactSheet !== undefined) return shadowCompactSheet;
  if (typeof CSSStyleSheet !== "function" || !("replaceSync" in CSSStyleSheet.prototype)) {
    shadowCompactSheet = null;
    return null;
  }
  const sheet = new CSSStyleSheet();
  (sheet as unknown as Record<symbol, boolean>)[CODE60_COMPACT_SHADOW_SHEET] = true;
  sheet.replaceSync(
    ":host .cds-aichat--messages{max-inline-size:100% !important;min-block-size:0 !important;block-size:auto !important;margin:0 !important;padding:0 !important;}" +
      ":host .cds-aichat--message{margin:0 !important;padding:0 !important;background:var(--cds-background,#ffffff) !important;border-block-end:1px solid var(--cds-border-subtle-01,#e0e0e0) !important;}" +
      ":host .cds-aichat--message[data-code60-user-turn]{padding-block-start:0 !important;background:var(--cds-layer-01,#f4f4f4) !important;}" +
      ":host .cds-aichat--message__avatar-line{padding-block-start:0 !important;}" +
      ":host .cds-aichat--message--response .cds-aichat--message__avatar-line .cds-aichat--message__label{padding-block:0.375rem 0 !important;}" +
      ":host .cds-aichat--message--response .cds-aichat--message__avatar-line + .cds-aichat--message--padding{padding-block-start:0 !important;}" +
      ":host .cds-aichat--message .cds-aichat--received," +
      ":host .cds-aichat--message .cds-aichat--sent-container," +
      ":host .cds-aichat--container--render :where(cds-aichat-shell) .cds-aichat--message .cds-aichat--received," +
      ":host .cds-aichat--container--render :where(cds-aichat-shell) .cds-aichat--message .cds-aichat--sent-container" +
      "{margin:0 !important;padding:0 !important;inline-size:100% !important;max-inline-size:100% !important;}" +
      ":host .cds-aichat--message .cds-aichat--message-vertical-padding," +
      ":host .cds-aichat--message .cds-aichat--ui-customization-element--response," +
      ":host .cds-aichat--message.cds-aichat--message--last-message .cds-aichat--message--padding" +
      "{padding:0 !important;margin:0 !important;}" +
      ":host .cds-aichat--received--width-reduced{inline-size:100% !important;max-inline-size:100% !important;}" +
      ":host .cds-aichat--message-footer{margin:0 !important;}" +
      ":host .cds-aichat--typing-indicator--hidden," +
      ":host #chat-bottom-spacer{display:none !important;min-block-size:0 !important;block-size:0 !important;margin:0 !important;padding:0 !important;border:0 !important;}" +
      ".input-and-messages .messages-max-width{max-inline-size:100% !important;margin:0 !important;}" +
      ".input-and-messages>.input-before:not(.has-content)," +
      ".input-and-messages>.input-after:not(.has-content){display:none !important;}",
  );
  shadowCompactSheet = sheet;
  return sheet;
}

function suppressShadowFocus(root: ShadowRoot, compact = false) {
  const sheet = getShadowFocusSheet();
  if (!sheet || !("adoptedStyleSheets" in root)) return;
  const compactSheet = compact ? getShadowCompactSheet() : null;
  const base = root.adoptedStyleSheets.filter(
    (item) =>
      item !== sheet &&
      item !== compactSheet &&
      !(CODE60_SHADOW_SHEET in item) &&
      !(CODE60_COMPACT_SHADOW_SHEET in item),
  );
  const next = compactSheet ? [...base, sheet, compactSheet] : [...base, sheet];
  const current = root.adoptedStyleSheets;
  if (current.length === next.length && current.every((item, idx) => item === next[idx])) return;
  root.adoptedStyleSheets = next;
}

function suppressNestedShadowFocus(node: ParentNode, compact = false) {
  if (node instanceof ShadowRoot) suppressShadowFocus(node, compact);
  for (const element of node.querySelectorAll("*")) {
    if (element.shadowRoot) suppressNestedShadowFocus(element.shadowRoot, compact);
  }
}

function canTakeAutoFocus(root: HTMLElement): boolean {
  if (typeof document === "undefined") return false;
  if (root.closest('dialog[open], [role="dialog"]')) return true;
  if (document.querySelector('dialog[open], [role="dialog"]')) return false;
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return true;
  if (root.contains(active)) return true;
  return Boolean(
    active.closest(".orchestration-chat-page, cds-aichat-history-shell, .review-panel"),
  );
}

function focusComposerInput(node: ParentNode): boolean {
  const input = node.querySelector<HTMLElement>(
    'textarea:not(:disabled), [contenteditable="true"][role="textbox"]',
  );
  if (input) {
    input.focus();
    return true;
  }
  for (const element of node.querySelectorAll("*")) {
    if (element.shadowRoot && focusComposerInput(element.shadowRoot)) return true;
  }
  return false;
}

export default function CarbonConversation(props: EmbeddedChatProps) {
  const latest = useRef(props);
  latest.current = props;
  const namespace = useId();
  const [chat, setChat] = useState<ChatInstance>();
  const [error, setError] = useState("");
  const entries = chatEntries(props.children);
  // UI content (including streamed chunks) flows through the React portal. Only
  // changes to stable IDs or author/timestamp metadata touch the SDK transcript.
  const order = JSON.stringify([...entries].map(([id, turn]) => [id, turn.from, turn.at]));
  const queue = useRef(Promise.resolve());
  const [transcript] = useState(() => new CarbonTranscript());
  const [, refreshSlots] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!chat) return;
    let current = true;
    queue.current = queue.current
      .then(async () => {
        if (!current) return;
        await transcript.reconcile(chat.messaging, JSON.parse(order), () => current);
        if (current) refreshSlots((version) => version + 1);
      })
      .catch(() => {
        if (current) setError("Could not display the conversation.");
      });
    return () => {
      current = false;
    };
  }, [chat, order, transcript]);

  // The native editor clears its local field on submit. Only user edits change the
  // durable draft. The owning send handler clears it after an authenticated ack.
  const clearingForSend = useRef(false);
  const onInput = useCallback((event: Event) => {
    const { content, rawValue } = (
      event as CustomEvent<{ rawValue: string; content?: Parameters<typeof getRawText>[0] }>
    ).detail;
    const value = content ? getRawText(content) : rawValue;
    if (clearingForSend.current && value === "") return;
    if (typeof value === "string" && value !== latest.current.draft) latest.current.onEdit(value);
  }, []);
  const container = useRef<HTMLDivElement>(null);
  const workspace = props.footer !== undefined;
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const submitting = () => {
      clearingForSend.current = true;
      queueMicrotask(() => {
        clearingForSend.current = false;
      });
    };
    const intents = ["cds-aichat-input-send", "cds-aichat-prompt-send-intent"];
    for (const type of intents) element.addEventListener(type, submitting, true);
    element.addEventListener("cds-aichat-prompt-change", onInput);
    const onShadowInteraction = (event: Event) => {
      for (const target of event.composedPath()) {
        if (target instanceof ShadowRoot)
          suppressShadowFocus(target, latest.current.compact === true);
      }
    };
    element.addEventListener("pointerdown", onShadowInteraction, true);
    element.addEventListener("focusin", onShadowInteraction, true);
    suppressNestedShadowFocus(element, latest.current.compact === true);
    return () => {
      for (const type of intents) element.removeEventListener(type, submitting, true);
      element.removeEventListener("cds-aichat-prompt-change", onInput);
      element.removeEventListener("pointerdown", onShadowInteraction, true);
      element.removeEventListener("focusin", onShadowInteraction, true);
    };
  }, [onInput]);
  useEffect(() => {
    const element = container.current;
    if (!chat || !element) return;
    let active = true;
    const apply = () => {
      if (active) suppressNestedShadowFocus(element, props.compact === true);
    };
    apply();
    const frame = requestAnimationFrame(apply);
    if (typeof customElements !== "undefined") {
      void Promise.allSettled([
        customElements.whenDefined("cds-aichat-prompt-line-shell"),
        customElements.whenDefined("cds-aichat-prompt-line"),
      ]).then(() => requestAnimationFrame(apply));
    }
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [chat, props.compact]);

  const messaging = useMemo(
    () => ({
      skipWelcome: true,
      messageTimeoutSecs: 0,
      messageLoadingIndicatorTimeoutSecs: 0,
      customSendMessage: async (
        request: MessageRequest,
        _options: unknown,
        instance: ChatInstance,
      ) => {
        const owner = latest.current;
        // Carbon has already created a local echo. Only the backend snapshot can
        // acknowledge a prompt (also after reconnect, Undo or a failed send).
        const text = request.input.display_content
          ? getRawText(request.input.display_content)
          : request.input.text;
        if (!mounted.current) return;
        const sent = owner.canSend && text?.trim() ? owner.onSend(text) : Promise.resolve(false);
        if (request.id) await instance.messaging.removeMessages([request.id]);
        if (
          !(await sent) &&
          mounted.current &&
          latest.current.draft &&
          !instance.state.get().input.rawValue
        )
          await instance.input.updateContent(() => textToDoc(latest.current.draft));
      },
    }),
    [],
  );
  const stop = useCallback(async () => {
    await latest.current.stop?.();
  }, []);
  useEffect(() => {
    if (!chat) return;
    const handler = { type: BusEventType.STOP_STREAMING, handler: stop };
    chat.on(handler);
    return () => {
      chat.off(handler);
    };
  }, [chat, stop]);
  useEffect(() => {
    if (chat && props.draft !== getRawText(chat.state.get().input.content))
      void chat.input
        .updateContent(() => textToDoc(props.draft))
        .catch(() => setError("Could not restore the draft."));
  }, [chat, props.draft]);
  const reportFocus = props.onInputFocusChange;
  useEffect(() => {
    if (!reportFocus || !chat || !props.active || props.disabled) return;
    reportFocus(chat.state.get().input.focused);
    const unsubscribe = chat.state.select((state) => state.input.focused, reportFocus);
    return () => {
      unsubscribe();
      reportFocus(false);
    };
  }, [chat, props.active, props.disabled, reportFocus]);

  const focused = useRef<number | boolean>(false);
  useEffect(() => {
    const intent = props.focus;
    const root = container.current;
    if (!chat || !root || !intent || !props.active || props.disabled || focused.current === intent)
      return;
    if (!canTakeAutoFocus(root)) {
      focused.current = intent;
      return;
    }
    if (focusComposerInput(root)) {
      focused.current = intent;
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (!container.current) return;
      if (!canTakeAutoFocus(container.current)) {
        focused.current = intent;
        return;
      }
      if (focusComposerInput(container.current)) focused.current = intent;
    });
    return () => cancelAnimationFrame(frame);
  }, [chat, props.focus, props.active, props.disabled]);

  useEffect(() => {
    const root = container.current;
    if (!root || !props.commands) return;
    const listener = completeCommandOnKey(
      new Set(commandSuggestions(props.commands).map((item) => item.id)),
    );
    // Capture on the host's ancestor runs before Carbon's editor and send handlers.
    root.addEventListener("keydown", listener, true);
    return () => root.removeEventListener("keydown", listener, true);
  }, [props.commands]);

  const command = useMemo(
    () =>
      props.commands && {
        trigger: "/",
        triggerPosition: "start" as const,
        items: commandSuggestions(props.commands),
      },
    [props.commands],
  );
  return (
    <Viewport.Provider value={props.onViewport}>
      <CompactMode.Provider value={props.compact === true}>
        <Entries.Provider value={{ turns: entries, transcript }}>
          {error && <p role="alert">{error}</p>}
          <div ref={container} className="embedded-chat">
            <ChatCustomElement
              className="embedded-chat-element"
              namespace={namespace}
              openChatByDefault
              disableCustomElementMobileEnhancements
              shouldTakeFocusIfOpensAutomatically={false}
              layout={frame}
              history={history}
              persistedState={memorySession}
              header={off}
              renderWriteableElements={
                workspace
                  ? {
                      promptLineSendButtonStart: props.promptControls,
                      afterInputElement: props.footer,
                    }
                  : {}
              }
              launcher={off}
              assistantName="Code60"
              hideAvatar
              strings={{
                window_ariaChatRegionNamespace: props.label,
                input_ariaLabel: props.label,
                input_placeholder: props.commands ? "Message… (type / for commands)" : props.label,
                input_buttonLabel: "Send",
                input_stopResponse: "Stop",
              }}
              input={{
                expanded: true,
                isVisible: !props.hideInput,
                isDisabled: props.disabled,
                isSendDisabled: !props.canSend,
                showStopStreamingButton: !!props.stop,
                maxInputCharacters: props.limit ?? 1_000_000,
                ...(command ? { command, mention: { ...command, trigger: "$" } } : {}),
              }}
              messaging={messaging}
              onAfterRender={setChat}
              renderUserDefinedResponse={renderEntry}
            />
          </div>
        </Entries.Provider>
      </CompactMode.Provider>
    </Viewport.Provider>
  );
}

interface SuggestionList extends HTMLElement {
  items?: readonly { id: string }[];
  hasNavigated?: () => boolean;
}

/** Finds the open Carbon suggestion list showing our commands, searching only shadow roots. */
function openCommandList(event: Event, ids: ReadonlySet<string>): SuggestionList | undefined {
  const isCommandList = (element: Element): element is SuggestionList => {
    const list = element as SuggestionList;
    return (
      element.localName.endsWith("aichat-autocomplete") &&
      element.isConnected &&
      typeof list.hasNavigated === "function" &&
      Boolean(list.items?.some((item) => ids.has(item.id)))
    );
  };
  const search = (root: ParentNode, depth: number): SuggestionList | undefined => {
    for (const element of root.querySelectorAll("*")) {
      if (isCommandList(element)) return element;
      if (element.shadowRoot && depth < 8) {
        const found = search(element.shadowRoot, depth + 1);
        if (found) return found;
      }
    }
    return undefined;
  };
  for (const node of event.composedPath())
    if (node instanceof ShadowRoot) {
      const found = search(node, 6);
      if (found) return found;
    }
  return event.currentTarget instanceof Element ? search(event.currentTarget, 0) : undefined;
}

/**
 * Carbon sends the typed text when Enter is pressed while the command list is open but no item
 * was reached with the arrow keys (hovering with the mouse does not count). Picking a command
 * should complete it instead, so Enter and Tab insert the hovered command, or the first one,
 * and leave the composer open for arguments (#359).
 */
function completeCommandOnKey(ids: ReadonlySet<string>) {
  return (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== "Tab") return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing)
      return;
    // Only a composer holding a trigger character can have the command list open.
    const editor = event.composedPath()[0];
    if (!(editor instanceof Node) || !/[/$]/.test(editor.textContent ?? "")) return;
    const list = openCommandList(event, ids);
    if (!list || list.hasNavigated?.()) return;
    const options = [
      ...(list.shadowRoot?.querySelectorAll<HTMLElement>(
        'li[role="option"]:not([aria-disabled="true"])',
      ) ?? []),
    ];
    const pick = options.find((option) => option.matches(":hover")) ?? options[0];
    if (!pick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    pick.click();
  };
}
