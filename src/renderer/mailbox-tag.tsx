import { Popover, PopoverContent } from "@carbon/react";
import { useEffect, useState } from "react";
import type { ApplicationClient, MailAddress, WaitingMail } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { durationText, messageAgeText } from "./chat-presentation.js";

const waitingLabel = (waiting: number) => `${waiting} waiting`;

const KINDS: Record<WaitingMail["kind"], string> = {
  request: "Request",
  question: "Question",
  notice: "Notice",
  result: "Result",
};

/** When a waiting message is sent next. */
export function nextTryText(mail: Pick<WaitingMail, "inTurn" | "nextTryAt">, now: number): string {
  if (mail.inTurn) return "In this turn";
  const at = mail.nextTryAt === undefined ? Number.NaN : Date.parse(mail.nextTryAt);
  return at > now ? `In ${durationText(at - now)}` : "Next free turn";
}

/** Every mailbox of one conversation, oldest message first. */
export async function readWaitingMail(
  api: Pick<ApplicationClient, "readMailbox">,
  addresses: readonly MailAddress[],
): Promise<WaitingMail[]> {
  const read = api.readMailbox;
  if (!read) return [];
  const lists = await Promise.all(addresses.map((address) => read({ address })));
  return lists.flat().sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt));
}

/** The read-only list behind the tag. */
export function WaitingMailList({ mail, now }: { mail: readonly WaitingMail[]; now: number }) {
  return (
    <table className="chat-mailbox-list">
      <thead>
        <tr>
          <th scope="col">From</th>
          <th scope="col">Kind</th>
          <th scope="col">Age</th>
          <th scope="col">Tries</th>
          <th scope="col">Next try</th>
        </tr>
      </thead>
      {mail.map((item) => (
        <tbody key={item.id}>
          <tr>
            <th scope="row">{item.sender}</th>
            <td>{KINDS[item.kind]}</td>
            <td>{messageAgeText(Date.parse(item.acceptedAt), now)}</td>
            <td>{item.tries}</td>
            <td>{nextTryText(item, now)}</td>
          </tr>
          <tr>
            <td colSpan={5} className="chat-mailbox-text">
              {item.text}
            </td>
          </tr>
        </tbody>
      ))}
    </table>
  );
}

export interface WaitingMailState {
  mail?: readonly WaitingMail[];
  error?: boolean;
  /** When the list was read; ages and next tries are told from it. */
  now: number;
}

/** Presentation only: the tag, and its list while open. Nothing when no message waits. */
export function MailboxTagView({
  waiting,
  open,
  state,
  onToggle,
  onClose,
}: {
  waiting: number;
  open: boolean;
  state: WaitingMailState;
  onToggle(): void;
  onClose(): void;
}) {
  if (!waiting) return null;
  return (
    <div className="chat-mailbox-tag">
      <Popover open={open} align="top-start" caret={false} dropShadow onRequestClose={onClose}>
        <Button
          variant="quiet"
          type="button"
          className="small chat-mailbox-tag-button"
          aria-expanded={open}
          onClick={onToggle}
        >
          {waitingLabel(waiting)}
        </Button>
        <PopoverContent className="chat-mailbox-popover">
          {open &&
            (state.error ? (
              <p role="alert">Waiting messages could not be read.</p>
            ) : state.mail ? (
              <WaitingMailList mail={state.mail} now={state.now} />
            ) : null)}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * Messages from other conversations waiting for this one, beside its status. Selecting the tag
 * lists them; the list is read again whenever the count changes while it is open.
 */
export function MailboxTag({
  api,
  addresses,
  waiting = 0,
}: {
  api: Pick<ApplicationClient, "readMailbox">;
  addresses: readonly MailAddress[];
  waiting?: number | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<WaitingMailState>({ now: 0 });
  const key = addresses.join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the addresses, and a changed count means the list changed.
  useEffect(() => {
    if (!waiting) setOpen(false);
    if (!open || !waiting) return;
    let current = true;
    readWaitingMail(api, addresses).then(
      (mail) => {
        if (current) setState({ mail, now: Date.now() });
      },
      () => {
        if (current) setState({ error: true, now: Date.now() });
      },
    );
    return () => {
      current = false;
    };
  }, [api, key, open, waiting]);
  return (
    <MailboxTagView
      waiting={waiting}
      open={open}
      state={state}
      onToggle={() => setOpen((value) => !value)}
      onClose={() => setOpen(false)}
    />
  );
}
