import { Button } from "@carbon/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AlertRecord, ApplicationClient, Snapshot } from "../bridge/index.js";
import { severityIcon } from "./alert-bell.js";
import { type AlertsState, formatAlertTime } from "./alerts.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import {
  answerWithStatus,
  applyInboxEffect,
  buildInbox,
  INBOX_SHORTCUTS,
  type InboxEffect,
  type InboxItem,
  type InboxSection,
  inboxOrder,
  keyboardEffect,
  ownsInboxKeys,
  reconcileSelection,
} from "./inbox-model.js";
import { PageTitle } from "./page-title.js";
import { approvalText } from "./pending-approvals.js";

const SOURCE_LABELS: { readonly [source: string]: string } = {
  approval: "Approval",
  automation: "Scheduled job",
  health: "Health",
  plan: "Plan",
  provider: "Sign-in",
  workflow: "Workflow",
  workspace: "Workspace",
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source.charAt(0).toUpperCase() + source.slice(1);
}

export type InboxAlerts = Pick<
  AlertsState,
  | "items"
  | "unreadCount"
  | "error"
  | "markRead"
  | "markUnread"
  | "markAllRead"
  | "dismiss"
  | "clearRead"
>;

export interface InboxPageProps {
  api: Pick<ApplicationClient, "action" | "orchestrationChatAction">;
  snapshot: Pick<Snapshot, "chats" | "runs" | "knownProjects"> | undefined;
  alerts: InboxAlerts;
  active: boolean;
  onOpenAlert(alert: AlertRecord): void;
  /** Starts on this alert; the page keeps its own selection afterwards. */
  initialSelected?: string | null;
}

export function InboxPage({
  api,
  snapshot,
  alerts,
  active,
  onOpenAlert,
  initialSelected = null,
}: InboxPageProps) {
  const sections = useMemo(() => buildInbox(alerts.items, snapshot), [alerts.items, snapshot]);
  const order = useMemo(() => inboxOrder(sections), [sections]);
  const [selected, setSelected] = useState<string | null>(initialSelected);
  const [answering, setAnswering] = useState<ReadonlySet<string>>(new Set());
  const [answerError, setAnswerError] = useState("");
  const previousOrder = useRef(order);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelected((current) => reconcileSelection(previousOrder.current, order, current));
    previousOrder.current = order;
  }, [order]);

  const answer = useCallback(
    (item: InboxItem, choice: "allow" | "deny") =>
      answerWithStatus(api, item, choice, {
        start: (id) => {
          setAnswering((current) => new Set(current).add(id));
          setAnswerError("");
        },
        finish: (id) =>
          setAnswering((current) => {
            const next = new Set(current);
            next.delete(id);
            return next;
          }),
        fail: setAnswerError,
      }),
    [api],
  );

  const apply = useCallback(
    (effect: InboxEffect) =>
      applyInboxEffect(
        effect,
        {
          select: setSelected,
          open: onOpenAlert,
          answer: (item, choice) => void answer(item, choice),
          dismiss: (id) => void alerts.dismiss(id),
          markRead: (id) => void alerts.markRead(id),
          markUnread: (id) => void alerts.markUnread(id),
        },
        answering,
      ),
    [alerts, answer, answering, onOpenAlert],
  );

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      const effect = keyboardEffect(
        {
          key: event.key,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          editable: ownsInboxKeys(target, event.key),
        },
        sections,
        selected,
      );
      if (!effect) return;
      event.preventDefault();
      apply(effect);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, apply, sections, selected]);

  useEffect(() => {
    if (!active || !selected) return;
    listRef.current
      ?.querySelector(`[data-inbox-id="${CSS.escape(selected)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, selected]);

  const hasRead = alerts.items.some((item) => item.read);
  return (
    <main className="inbox-page" aria-label="Inbox">
      <PageTitle
        page="inbox"
        className="table-title"
        actions={[
          {
            id: "inbox-mark-all-read",
            label: "Mark all read",
            disabled: alerts.unreadCount === 0,
            run: () => void alerts.markAllRead(),
          },
          {
            id: "inbox-clear-read",
            label: "Clear read",
            disabled: !hasRead,
            run: () => void alerts.clearRead(),
          },
        ]}
      />
      <p className="inbox-shortcuts">
        {INBOX_SHORTCUTS.map((shortcut) => (
          <span key={shortcut.keys} className="inbox-shortcut">
            <kbd>{shortcut.keys}</kbd> {shortcut.label}
          </span>
        ))}
      </p>
      {alerts.error && <ErrorNotice message={alerts.error} />}
      {answerError && <ErrorNotice title="Approval not answered" message={answerError} />}
      <div ref={listRef}>
        {sections.length === 0 ? (
          <p className="inbox-empty">Nothing needs you right now.</p>
        ) : (
          sections.map((section) => (
            <InboxSectionView
              key={section.bucket}
              section={section}
              selected={selected}
              answering={answering}
              onSelect={setSelected}
              onEffect={apply}
            />
          ))
        )}
      </div>
    </main>
  );
}

function InboxSectionView({
  section,
  selected,
  answering,
  onSelect,
  onEffect,
}: {
  section: InboxSection;
  selected: string | null;
  answering: ReadonlySet<string>;
  onSelect(id: string): void;
  onEffect(effect: InboxEffect): void;
}) {
  const headingId = `inbox-section-${section.bucket}`;
  const showGroups = section.groups.length > 1 || section.groups[0]?.key !== "other";
  return (
    <section className="inbox-section" aria-labelledby={headingId}>
      <h2 id={headingId} className="inbox-section-title">
        {section.label} <span className="inbox-count">{section.count}</span>
      </h2>
      {section.groups.map((group) => (
        <div key={group.key} className="inbox-group">
          {showGroups && <h3 className="inbox-group-title">{group.label}</h3>}
          <ul className="inbox-list">
            {group.items.map((item) => (
              <InboxRow
                key={item.alert.id}
                item={item}
                selected={selected === item.alert.id}
                busy={answering.has(item.alert.id)}
                onSelect={onSelect}
                onEffect={onEffect}
              />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

export function InboxRow({
  item,
  selected,
  busy,
  onSelect,
  onEffect,
}: {
  item: InboxItem;
  selected: boolean;
  busy: boolean;
  onSelect(id: string): void;
  onEffect(effect: InboxEffect): void;
}) {
  const { alert, approval } = item;
  return (
    // The row is a pointer target for selection only; every action is a real button inside it.
    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard selection is the page's j/k shortcuts.
    <li
      className="inbox-item"
      data-inbox-id={alert.id}
      data-read={alert.read}
      data-selected={selected || undefined}
      data-severity={alert.severity}
      aria-current={selected || undefined}
      onClick={() => onSelect(alert.id)}
    >
      <span className="inbox-item-leading" aria-hidden="true">
        <Icon
          name={severityIcon(alert.severity)}
          className={`alert-item-severity alert-item-severity--${alert.severity}`}
        />
      </span>
      <div className="inbox-item-body">
        <button
          type="button"
          className="inbox-item-title"
          onClick={(event) => {
            event.stopPropagation();
            onSelect(alert.id);
            onEffect({ type: "open", item });
          }}
        >
          {alert.title}
        </button>
        {approval ? (
          <div className="inbox-approval">
            <span className="inbox-approval-kind">{approvalText(approval.permission).heading}</span>
            <pre className="inbox-approval-request">{approvalText(approval.permission).body}</pre>
          </div>
        ) : (
          alert.detail && <span className="inbox-item-detail">{alert.detail}</span>
        )}
        <span className="inbox-item-meta">
          {sourceLabel(alert.source)}, {formatAlertTime(alert.updatedAt)}
          {alert.read ? "" : ", Unread"}
        </span>
      </div>
      <div className="inbox-item-actions">
        {approval ? (
          <>
            <Button
              size="sm"
              kind="secondary"
              disabled={busy}
              onClick={() => onEffect({ type: "answer", item, approval, answer: "deny" })}
            >
              Deny
            </Button>
            <Button
              size="sm"
              kind="primary"
              disabled={busy}
              onClick={() => onEffect({ type: "answer", item, approval, answer: "allow" })}
            >
              Allow once
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              kind="ghost"
              onClick={() => onEffect({ type: alert.read ? "mark-unread" : "mark-read", item })}
            >
              {alert.read ? "Mark unread" : "Mark read"}
            </Button>
            <Button
              size="sm"
              kind="ghost"
              className="carbon-link-button"
              onClick={() => onEffect({ type: "dismiss", item })}
            >
              Done
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
