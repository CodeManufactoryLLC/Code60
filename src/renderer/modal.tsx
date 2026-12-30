import { ComposedModal, FeatureFlags, ModalBody, ModalFooter, ModalHeader } from "@carbon/react";
import {
  createContext,
  type FocusEvent,
  type KeyboardEventHandler,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

// Carbon 1.121 centers the next control on blur, which can move it between
// pointerdown and click. Native dialog focus already scrolls controls into view.
const sectionFocusProps = {
  onBlur(event: FocusEvent<HTMLElement>) {
    event.stopPropagation();
  },
};

/** The editor footer, `null` until it mounts, or `undefined` outside an editor modal. */
const FooterTarget = createContext<HTMLElement | null | undefined>(undefined);

/**
 * Keep editor-owned validation beside its form while rendering actions in the modal footer. Until
 * the footer mounts, the actions wait rather than mount in the body and move (#1087).
 */
export function ModalActions({ children }: { children: ReactNode }) {
  const target = useContext(FooterTarget);
  if (target === undefined) return children;
  return target ? createPortal(children, target) : null;
}

/** Focuses the step's own target, else the first field or primary action the dialog holds. */
function focusInitialTarget(container: HTMLDialogElement, initialFocus: string | undefined) {
  const field =
    "input:not([type=hidden], :disabled), textarea:not(:disabled), select:not(:disabled)";
  const target =
    (initialFocus && container.querySelector<HTMLElement>(initialFocus)) ||
    container.querySelector<HTMLElement>(
      ".cds--modal-footer:has(.cds--btn--danger) .cds--btn--secondary:not(:disabled)",
    ) ||
    container.querySelector<HTMLElement>(field) ||
    container.querySelector<HTMLElement>(
      ".cds--modal-footer .cds--btn--primary:not(:disabled), [data-modal-primary-focus]:not(:disabled)",
    ) ||
    container.querySelector<HTMLElement>(".cds--modal-close");
  target?.focus();
}

/** Backend-owned decisions keep their existing callbacks and busy refusal. */
export function Modal({
  title,
  titleContent,
  headerActions,
  busy,
  wide = false,
  size = wide ? "lg" : "md",
  footer,
  editorFooter = false,
  className = "",
  passive = false,
  returnFocus,
  returnFocusFallback,
  initialFocus,
  onKeyDown,
  onKeyDownCapture,
  closeLabel,
  onClose,
  children,
}: {
  title: string;
  titleContent?: ReactNode;
  headerActions?: ReactNode;
  busy: boolean;
  wide?: boolean;
  size?: "sm" | "md" | "lg";
  editorFooter?: boolean;
  footer?: ReactNode;
  className?: string;
  passive?: boolean;
  returnFocus?: HTMLElement | null | undefined;
  /** Resolve after dismissal, when a live view may have replaced the launcher. */
  returnFocusFallback?: () => HTMLElement | null;
  initialFocus?: string | undefined;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>;
  closeLabel?: string;
  onClose(): void;
  children: ReactNode;
}) {
  const [footerTarget, setFooterTarget] = useState<HTMLElement | null>(null);
  const header = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // ModalHeader does not expose a disabled prop for its owned close control.
    const close = header.current?.querySelector<HTMLButtonElement>(".cds--modal-close, button");
    if (close) close.disabled = busy;
    // Opening a host chooser disables its launcher before the server returns the nested dialog.
    if (!busy && lastFocused.current) {
      const frame = requestAnimationFrame(() => {
        const dialog = header.current?.closest("dialog");
        const target = lastFocused.current;
        if (
          dialog?.matches(":modal") &&
          target &&
          dialog.contains(target) &&
          (document.activeElement === document.body || document.activeElement === dialog)
        )
          target.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [busy]);
  // A later step's target takes focus before that step paints. On mount the dialog is not open
  // yet, so the first focus waits for the effect below.
  useLayoutEffect(() => {
    const container = header.current?.closest("dialog");
    if (container?.matches(":modal")) focusInitialTarget(container, initialFocus);
  }, [initialFocus]);
  useEffect(() => {
    const container = header.current?.closest("dialog");
    if (container) focusInitialTarget(container, initialFocus);
  }, [initialFocus]);
  const dismissed = useRef(false);
  const previous = useRef({
    target:
      returnFocus ??
      (!returnFocusFallback &&
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null),
    fallback: returnFocusFallback,
  });
  useEffect(
    () => () => {
      const { target, fallback } = previous.current;
      // A replacement dialog can mount during a database change without a dismissal.
      if (fallback && !dismissed.current) return;
      if (
        target?.isConnected &&
        !target.closest("[hidden], [inert]") &&
        !target.matches(":disabled")
      )
        target.focus(fallback ? { preventScroll: true } : undefined);
      // The browser can refuse focus, for example when CSS hides a row.
      if (fallback && (!target || document.activeElement !== target))
        fallback()?.focus({ preventScroll: true });
    },
    [],
  );
  const modal = (
    <FeatureFlags flags={{ "enable-dialog-element": true }}>
      <ComposedModal
        open
        {...(onKeyDown ? { onKeyDown } : {})}
        {...(onKeyDownCapture ? { onKeyDownCapture } : {})}
        onFocusCapture={(event) => {
          if (
            event.target instanceof HTMLElement &&
            event.target.closest("dialog") === header.current?.closest("dialog")
          )
            lastFocused.current = event.target;
        }}
        preventCloseOnClickOutside={!passive || busy}
        size={size}
        className="code60-modal"
        containerClassName={className}
        aria-label={title}
        aria-busy={busy}
        selectorPrimaryFocus="input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [data-modal-primary-focus]"
        onClose={(event) => {
          if (busy) return false;
          // Nested dialogs portal to the body, but their cancel and click events still
          // bubble through React. A passive parent must not dismiss with its child.
          const source = event.target instanceof Element && event.target.closest("dialog");
          if (passive && source && source !== header.current?.closest("dialog")) return false;
          dismissed.current = true;
          onClose();
          return false;
        }}
      >
        <ModalHeader
          {...sectionFocusProps}
          ref={header}
          title={titleContent ?? title}
          iconDescription={closeLabel ?? `Close ${title}`}
        >
          {headerActions}
        </ModalHeader>
        <ModalBody hasScrollingContent {...sectionFocusProps}>
          {editorFooter ? (
            <FooterTarget.Provider value={footerTarget}>{children}</FooterTarget.Provider>
          ) : (
            children
          )}
        </ModalBody>
        {(footer || editorFooter) && (
          <ModalFooter {...sectionFocusProps} ref={editorFooter ? setFooterTarget : undefined}>
            {footer}
          </ModalFooter>
        )}
      </ComposedModal>
    </FeatureFlags>
  );
  return typeof document === "undefined" ? modal : createPortal(modal, document.body);
}
