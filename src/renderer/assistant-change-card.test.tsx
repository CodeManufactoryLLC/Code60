import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AssistantChangeCard } from "../bridge/index.js";
import { AssistantChangeCardForm } from "./assistant-change-card.js";

// Only useId is a hook here, so the component can be called as a function to reach its handlers.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "card",
}));

const base: AssistantChangeCard = {
  id: "c",
  action: "create",
  title: "Create assistant Docs",
  assistant: "Docs",
  fields: [{ label: "Name", value: "Docs" }],
  warnings: [],
  danger: false,
  confirm: "Create",
};
const html = (card: AssistantChangeCard, busy = false) =>
  renderToStaticMarkup(<AssistantChangeCardForm card={card} busy={busy} onAnswer={vi.fn()} />);

type Props = Record<string, unknown> & { children?: ReactNode };
function find(node: ReactNode, match: (props: Props) => boolean): Props[] {
  if (Array.isArray(node)) return node.flatMap((each) => find(each, match));
  if (!isValidElement(node)) return [];
  const props = (node as ReactElement<Props>).props;
  return [...(match(props) ? [props] : []), ...find(props.children, match)];
}
function tree(card: AssistantChangeCard, busy = false) {
  const onAnswer = vi.fn(async () => undefined);
  const root = AssistantChangeCardForm({ card, busy, onAnswer }) as ReactElement<Props>;
  const button = (label: string) => find(root, (props) => props.children === label)[0] ?? {};
  const click = (label: string) => (button(label).onClick as () => void)();
  const submit = () =>
    (root.props.onSubmit as (event: { preventDefault(): void }) => void)({
      preventDefault: () => undefined,
    });
  return { onAnswer, button, click, submit };
}

it("shows a create card's fields, its warnings and a primary Create", () => {
  const markup = html({
    ...base,
    fields: [
      { label: "Name", value: "Docs" },
      { label: "Schedule", value: "Checks in every 15 minutes" },
    ],
    warnings: ["It checks in every 15 minutes, more often than every 30 minutes."],
  });
  expect(markup).toContain("Create assistant Docs");
  expect(markup).toContain("<dt>Schedule</dt><dd>Checks in every 15 minutes</dd>");
  expect(markup).toContain("more often than every 30 minutes");
  expect(markup).toContain("cds--inline-notification--warning");
  expect(markup).toContain("cds--btn--primary");
  expect(markup).not.toContain("cds--btn--danger");
});

it("shows an edit's old value beside the new one, and a pause's words", () => {
  const edit = html({
    ...base,
    action: "edit",
    fields: [{ label: "Name", value: "Docs Keeper", old: "Docs" }],
    confirm: "Save changes",
  });
  expect(edit).toContain("<del>Docs</del>");
  expect(edit).toContain("<ins>Docs Keeper</ins>");
  const pause = html({
    ...base,
    action: "pause",
    fields: [],
    about: "Docs takes no messages.",
    confirm: "Pause",
  });
  expect(pause).toContain("Docs takes no messages.");
  expect(pause).not.toContain("<dl");
  expect(pause).toContain('aria-describedby="card-about"');
});

it("confirms with the button and with Enter, and Cancel declines", () => {
  const card = tree(base);
  expect(card.button("Create").onClick).toBeUndefined();
  expect(card.button("Create").type).toBe("submit");
  card.submit();
  card.click("Cancel");
  expect(card.onAnswer.mock.calls).toEqual([[true], [false]]);
});

it("makes Cancel the default on a delete, which is a danger card", () => {
  const danger = { ...base, action: "delete" as const, danger: true, confirm: "Delete" };
  expect(html(danger)).toContain("cds--btn--danger");
  const card = tree(danger);
  expect(card.button("Cancel").type).toBe("submit");
  expect(card.button("Delete").type).toBe("button");
  card.submit();
  card.click("Delete");
  expect(card.onAnswer.mock.calls).toEqual([[false], [true]]);
});

it("does nothing while an answer is on its way", () => {
  const card = tree(base, true);
  card.submit();
  card.click("Cancel");
  expect(card.onAnswer).not.toHaveBeenCalled();
  expect(card.button("Create").disabled).toBe(true);
});
