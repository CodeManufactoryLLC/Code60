import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { WaitingMail } from "../bridge/index.js";
import {
  MailboxTag,
  MailboxTagView,
  nextTryText,
  readWaitingMail,
  WaitingMailList,
} from "./mailbox-tag.js";

const NOW = Date.parse("2026-12-18T12:00:00.000Z");

const mail = (extra: Partial<WaitingMail> = {}): WaitingMail => ({
  id: "m1",
  sender: "Relay",
  kind: "question",
  acceptedAt: "2026-12-18T11:57:00.000Z",
  tries: 2,
  nextTryAt: "2026-12-18T12:00:20.000Z",
  inTurn: false,
  text: "Which branch should the build use?",
  ...extra,
});

const view = (waiting: number, open = false, list?: WaitingMail[]) =>
  renderToStaticMarkup(
    <MailboxTagView
      waiting={waiting}
      open={open}
      state={{ ...(list ? { mail: list } : {}), now: NOW }}
      onToggle={() => {}}
      onClose={() => {}}
    />,
  );

it("shows the tag with the number waiting", () => {
  const html = view(3);
  expect(html).toContain('class="chat-mailbox-tag"');
  expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>3 waiting<\/button>/);
  expect(html).not.toContain("chat-mailbox-list");
});

it("hides the tag when nothing waits", () => {
  expect(view(0)).toBe("");
  expect(view(0, true, [mail()])).toBe("");
  const api = { readMailbox: vi.fn() };
  expect(renderToStaticMarkup(<MailboxTag api={api} addresses={["relay"]} />)).toBe("");
  expect(renderToStaticMarkup(<MailboxTag api={api} addresses={["relay"]} waiting={0} />)).toBe("");
  expect(
    renderToStaticMarkup(<MailboxTag api={api} addresses={["relay"]} waiting={1} />),
  ).toContain(">1 waiting</button>");
  expect(api.readMailbox).not.toHaveBeenCalled();
});

it("lists each message's sender, kind, age, tries and next try, with its text", () => {
  const html = renderToStaticMarkup(
    <WaitingMailList
      mail={[mail(), mail({ id: "m2", sender: "Build worker", kind: "result", tries: 0 })]}
      now={NOW}
    />,
  );
  for (const heading of ["From", "Kind", "Age", "Tries", "Next try"])
    expect(html).toContain(`<th scope="col">${heading}</th>`);
  expect(html).toContain(
    '<tr><th scope="row">Relay</th><td>Question</td><td>3m ago</td><td>2</td><td>In 20s</td></tr>',
  );
  expect(html).toContain('<td colSpan="5" class="chat-mailbox-text">Which branch');
  expect(html).toContain('<th scope="row">Build worker</th><td>Result</td>');
  // Read-only: the list offers nothing to press.
  expect(html).not.toMatch(/<button|<a |<input/);
});

it("opens the list under the tag, or says it could not be read", () => {
  const open = view(1, true, [mail()]);
  expect(open).toContain('aria-expanded="true"');
  expect(open).toContain("chat-mailbox-list");
  const failed = renderToStaticMarkup(
    <MailboxTagView
      waiting={1}
      open
      state={{ error: true, now: NOW }}
      onToggle={() => {}}
      onClose={() => {}}
    />,
  );
  expect(failed).toContain('<p role="alert">Waiting messages could not be read.</p>');
});

it("tells the next try from the turn, the backoff time, or the next free turn", () => {
  expect(nextTryText(mail({ inTurn: true }), NOW)).toBe("In this turn");
  expect(nextTryText(mail(), NOW)).toBe("In 20s");
  expect(nextTryText(mail({ nextTryAt: "2026-12-18T11:59:00.000Z" }), NOW)).toBe("Next free turn");
  const { nextTryAt: _, ...unscheduled } = mail();
  expect(nextTryText(unscheduled, NOW)).toBe("Next free turn");
});

it("reads every mailbox of the conversation, oldest message first", async () => {
  const newer = mail({ id: "chat", acceptedAt: "2026-12-18T11:59:00.000Z" });
  const older = mail({ id: "spec", acceptedAt: "2026-12-18T11:50:00.000Z" });
  const readMailbox = vi.fn(async ({ address }: { address: string }) =>
    address === "chat:run-1" ? [newer] : [older],
  );
  const spec = "spec:0b9f3a52-6f0e-4f0a-9d5e-2f6f3c1f7a10" as const;
  const list = await readWaitingMail({ readMailbox }, ["chat:run-1", spec]);
  expect(list.map((item) => item.id)).toEqual(["spec", "chat"]);
  expect(readMailbox.mock.calls).toEqual([[{ address: "chat:run-1" }], [{ address: spec }]]);
  expect(await readWaitingMail({}, ["relay"])).toEqual([]);
});
