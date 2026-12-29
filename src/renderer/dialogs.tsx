import type { ReactNode } from "react";
import { Button } from "./carbon/button.js";
import { TextInput } from "./carbon/fields.js";
import { ErrorNotice } from "./error-notice.js";
import { Modal } from "./modal.js";

/**
 * Cancel takes focus before a danger action (UX-1.3.5). Any other confirm keeps Modal's own order:
 * the first enabled field in the body, else the primary action.
 */
export const DANGER_FOCUS = ".cds--modal-footer .cds--btn--secondary:not(:disabled)";

/**
 * Asks before one action: Cancel and a primary or danger action, both disabled while busy, with a
 * failure shown under the body. Closing the dialog is the same as Cancel. The caller must set
 * `busy` in the same handler that starts the action, before awaiting anything: the disabled
 * buttons are what stop a second click from running it twice.
 */
export function ConfirmDialog({
  title,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "primary",
  busy = false,
  confirmDisabled = false,
  error,
  errorTitle,
  size = "sm",
  className,
  onConfirm,
  onCancel,
  children,
}: {
  title: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "primary" | "danger";
  busy?: boolean;
  /** Holds the action back, beside busy, when the caller's own state refuses it. */
  confirmDisabled?: boolean;
  error?: string | null | undefined;
  errorTitle?: string | undefined;
  size?: "sm" | "md" | "lg";
  className?: string | undefined;
  onConfirm(): void;
  onCancel(): void;
  children?: ReactNode;
}) {
  return (
    <Modal
      title={title}
      size={size}
      busy={busy}
      {...(tone === "danger" ? { initialFocus: DANGER_FOCUS } : {})}
      {...(className ? { className } : {})}
      onClose={onCancel}
      footer={
        <>
          <Button variant="secondary" type="button" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            type="button"
            {...(tone === "danger" ? { className: "destructive" } : { variant: "primary" })}
            disabled={busy || confirmDisabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
      {error && <ErrorNotice title={errorTitle} message={error} />}
    </Modal>
  );
}

/** Whether a prompt's value may be submitted: not busy, not blank and with no validation message. */
export function canSubmitPrompt(value: string, busy: boolean, validation: string | undefined) {
  return !busy && value.trim() !== "" && !validation;
}

/**
 * Asks for one line of text. Enter in the field submits, as the primary action does, only while
 * the value is filled in, valid and not busy. Cancel shows only when `cancelLabel` is given, since
 * the header close already dismisses the prompt. Enter is ignored while an input method is still
 * composing text. As with ConfirmDialog, `busy` must turn true in the handler that starts the
 * submit, so a second Enter or click cannot submit twice.
 */
export function TextPromptDialog({
  title,
  label,
  value,
  submitLabel,
  cancelLabel,
  validation,
  maxLength,
  placeholder,
  busy = false,
  error,
  errorTitle,
  size = "sm",
  onChange,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  value: string;
  submitLabel: string;
  cancelLabel?: string | undefined;
  /** Shown under the field as its Carbon validation message; submitting waits until it clears. */
  validation?: string | undefined;
  maxLength?: number | undefined;
  placeholder?: string | undefined;
  busy?: boolean;
  error?: string | null | undefined;
  errorTitle?: string | undefined;
  size?: "sm" | "md" | "lg";
  onChange(value: string): void;
  onSubmit(): void;
  onClose(): void;
}) {
  const ready = canSubmitPrompt(value, busy, validation);
  return (
    <Modal
      title={title}
      size={size}
      busy={busy}
      initialFocus="input"
      onClose={onClose}
      footer={
        <>
          {cancelLabel && (
            <Button variant="secondary" type="button" disabled={busy} onClick={onClose}>
              {cancelLabel}
            </Button>
          )}
          <Button variant="primary" type="button" disabled={!ready} onClick={onSubmit}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <TextInput
        labelText={label}
        value={value}
        {...(maxLength === undefined ? {} : { maxLength })}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(validation ? { invalid: true, invalidText: validation } : {})}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // Safari can clear isComposing before the Enter that confirms an IME candidate.
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === "Enter" && ready) onSubmit();
        }}
      />
      {error && <ErrorNotice title={errorTitle} message={error} />}
    </Modal>
  );
}

/**
 * Shows a read-only record. Clicking outside or the header close dismisses it; there is no footer,
 * as in the existing record and memory detail dialogs.
 */
export function DetailDialog({
  title,
  size = "md",
  className,
  closeLabel,
  onClose,
  children,
}: {
  title: string;
  size?: "sm" | "md" | "lg";
  className?: string | undefined;
  closeLabel?: string | undefined;
  onClose(): void;
  children: ReactNode;
}) {
  return (
    <Modal
      passive
      title={title}
      busy={false}
      size={size}
      {...(className ? { className } : {})}
      {...(closeLabel ? { closeLabel } : {})}
      onClose={onClose}
    >
      {children}
    </Modal>
  );
}
