import type { ReactNode } from "react";
import { Icon } from "./icons.js";

const icons = { info: "information", warning: "warning--alt", error: "error" } as const;

/** The one style for errors, warnings and requirements, read in the transcript. */
export function ChatNotice({
  tone,
  text,
  detail,
  detailLabel = "Details",
  detailOpen,
  eventIndex,
  className = "",
  tabIndex,
  label,
  children,
}: {
  tone: "info" | "warning" | "error";
  text: ReactNode;
  detail?: string | undefined;
  detailLabel?: string;
  /** Opens the detail, such as when a search lands on the notice. */
  detailOpen?: boolean | undefined;
  eventIndex?: number | undefined;
  className?: string;
  tabIndex?: number | undefined;
  /** Names the notice for assistive technology when its text alone does not. */
  label?: string | undefined;
  /** Actions that resolve the notice. */
  children?: ReactNode;
}) {
  return (
    <div
      className={`chat-notice${className ? ` ${className}` : ""}`}
      data-tone={tone}
      data-event-index={eventIndex}
      tabIndex={tabIndex}
      role={tone === "error" ? "alert" : "status"}
    >
      <Icon name={icons[tone]} className="chat-notice-icon" aria-hidden="true" />
      <div className="chat-notice-body">
        {label && <span className="sr-only">{label}: </span>}
        <div className="chat-notice-text">{text}</div>
        {detail && (
          <details className="chat-notice-detail" open={detailOpen || undefined}>
            <summary>{detailLabel}</summary>
            <pre>{detail}</pre>
          </details>
        )}
      </div>
      {children && <div className="chat-notice-actions">{children}</div>}
    </div>
  );
}
