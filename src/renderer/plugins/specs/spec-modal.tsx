import type { KeyboardEvent, ReactNode } from "react";
import { ErrorNotice, Modal, PageTitleNavigationContext } from "../../kit.js";

// Native dialogs make the page inert, but Chromium can still tab into browser controls.
function wrapSpecFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.key !== "Tab" ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  )
    return;
  const dialog = event.currentTarget.querySelector("dialog:modal");
  // A nested dialog can bubble events through its React portal.
  if (!dialog || !(event.target instanceof Element) || event.target.closest("dialog") !== dialog)
    return;
  const stops = Array.from(dialog.querySelectorAll<HTMLElement>("*")).filter(
    (control) =>
      control.tabIndex >= 0 &&
      !control.matches(":disabled") &&
      !control.closest("[inert]") &&
      control.checkVisibility({ visibilityProperty: true }),
  );
  const first = stops[0];
  const last = stops.at(-1);
  if (event.target === (event.shiftKey ? first : last) || event.target === dialog) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

export function specModal(
  close: () => void,
  title: string,
  workspace: ReactNode,
  error?: string,
  trigger?: HTMLElement,
  fallback?: () => HTMLElement | null,
) {
  return (
    <Modal
      title={title}
      busy={false}
      wide
      className="factory-spec-modal"
      closeLabel="Close"
      initialFocus=".cds--modal-close"
      returnFocus={trigger}
      {...(fallback ? { returnFocusFallback: fallback } : {})}
      onKeyDown={wrapSpecFocus}
      onClose={close}
    >
      {error ? (
        <div ref={focusCloseOnError}>
          <ErrorNotice message={error} />
        </div>
      ) : workspace ? (
        <PageTitleNavigationContext.Provider value={null}>
          {workspace}
        </PageTitleNavigationContext.Provider>
      ) : (
        <p role="status">Reading the spec…</p>
      )}
    </Modal>
  );
}

// Removing a focused detail can leave focus on the body while the dialog stays open.
function focusCloseOnError(content: HTMLDivElement | null) {
  const dialog = content?.closest("dialog:modal");
  if (dialog && (document.activeElement === document.body || document.activeElement === dialog))
    dialog.querySelector<HTMLElement>(".cds--modal-close")?.focus({ preventScroll: true });
}
