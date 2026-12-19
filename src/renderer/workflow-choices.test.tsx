import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { choiceAnswer, WorkflowChoices } from "./workflow-choices.js";

const choices = [
  { id: "repair", label: "Repair the findings", detail: "Starts a repair and a review." },
  { id: "leave", label: "Leave it in Needs attention" },
];

/** Every element in a tree the component returned, without rendering it. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}

describe("a stop question's choices", () => {
  it("draws one button per choice, labelled with what it does and its detail on hover", () => {
    const html = renderToStaticMarkup(
      <WorkflowChoices
        questionId="q-1"
        choices={choices}
        note=""
        disabled={false}
        onNote={() => {}}
        onChoose={() => {}}
      />,
    );
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).toContain(">Repair the findings</button>");
    expect(html).toContain('title="Starts a repair and a review."');
    expect(html).toContain(">Leave it in Needs attention</button>");
    // The note is optional and labelled.
    expect(html).toContain("Note (optional)");
    expect(html).toContain('id="q-1-note"');
    expect(html).not.toContain("Send answer");
  });

  it("disables every button while it may not be answered", () => {
    const html = renderToStaticMarkup(
      <WorkflowChoices
        questionId="q-1"
        choices={choices}
        note=""
        disabled
        onNote={() => {}}
        onChoose={() => {}}
      />,
    );
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
  });

  it("sends the choice a button names, and the note as it is typed", () => {
    const onChoose = vi.fn();
    const onNote = vi.fn();
    const tree = WorkflowChoices({
      questionId: "q-1",
      choices,
      note: "",
      disabled: false,
      onNote,
      onChoose,
    });
    const buttons = elements(tree).filter((element) => element.props.type === "button");
    const leave = buttons[1];
    if (!leave) throw new Error("No second button");
    (leave.props.onClick as () => void)();
    expect(onChoose).toHaveBeenCalledWith(choices[1]);
    const note = elements(tree).find((element) => element.props.id === "q-1-note");
    if (!note) throw new Error("No note field");
    (note.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: "Fix the test first." },
    });
    expect(onNote).toHaveBeenCalledWith("Fix the test first.");
  });

  it("answers with the choice, and the note or else the choice's label", () => {
    expect(
      choiceAnswer("w-1", "q-1", { id: "repair", label: "Repair" }, "  Fix the test first. "),
    ).toEqual({
      action: "answer",
      id: "w-1",
      questionId: "q-1",
      answer: "Fix the test first.",
      choice: "repair",
    });
    expect(choiceAnswer("w-1", "q-1", { id: "leave", label: "Leave it" }, "  ")).toEqual({
      action: "answer",
      id: "w-1",
      questionId: "q-1",
      answer: "Leave it",
      choice: "leave",
    });
  });
});
