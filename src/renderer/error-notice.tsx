import { ActionableNotification, Button, InlineNotification } from "@carbon/react";
import type { ReactNode } from "react";

export interface ErrorNoticeAction {
  label: string;
  onClick(): void;
}

/**
 * The one way a page, panel or dialog shows a failure: a red Carbon inline notification with an
 * error icon, announced as an alert, with an optional recovery action. Chat transcripts use
 * `ChatNotice` and transient app-wide failures use error toasts instead.
 */
export function ErrorNotice({
  title,
  message,
  action,
  link,
  className,
  children,
}: {
  /** A short heading such as "Could not load jobs."; omit it when the message says it all. */
  title?: string | null | undefined;
  message?: string | null | undefined;
  action?: ErrorNoticeAction | undefined;
  /** Opens the page where the fix is, such as Services or Providers, beside any retry. */
  link?: ErrorNoticeAction | undefined;
  className?: string | undefined;
  /** Extra detail below the message, such as a list of failures. */
  children?: ReactNode;
}) {
  const text = {
    ...(title ? { title } : {}),
    ...(message ? { subtitle: message } : {}),
  };
  const classes = ["error-notice", className].filter(Boolean).join(" ");
  const detail = (
    <>
      {children}
      {link && (
        <Button kind="ghost" size="sm" className="error-notice-link" onClick={link.onClick}>
          {link.label}
        </Button>
      )}
    </>
  );
  if (action)
    return (
      <ActionableNotification
        className={classes}
        kind="error"
        role="alert"
        inline
        lowContrast
        hideCloseButton
        actionButtonLabel={action.label}
        onActionButtonClick={action.onClick}
        {...text}
      >
        {detail}
      </ActionableNotification>
    );
  return (
    <InlineNotification
      className={classes}
      kind="error"
      role="alert"
      lowContrast
      hideCloseButton
      {...text}
    >
      {detail}
    </InlineNotification>
  );
}
