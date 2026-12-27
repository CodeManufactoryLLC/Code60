import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type DecisionItem, DecisionStack, decisionMeta } from "./decision-stack.js";

const NOW = Date.parse("2026-12-27T12:00:00.000Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const item = (id: string, changes: Partial<DecisionItem>): DecisionItem => ({
  id,
  kind: "options",
  title: id,
  node: <p>{id}</p>,
  ...changes,
});

describe("the line above a waiting decision", () => {
  it("says what kind it is, who asked and how long it has waited", () => {
    expect(
      decisionMeta(
        { id: "a", kind: "question", title: "", askedAt: at(5), asker: "Work Owner" },
        NOW,
      ),
    ).toBe("Question · asked by Work Owner · 5 min ago");
    expect(decisionMeta({ id: "b", kind: "rule", title: "", askedAt: at(180) }, NOW)).toBe(
      "Rule proposal · 3 h ago",
    );
    // A store that kept no time says nothing about waiting.
    expect(
      decisionMeta({ id: "c", kind: "assistant-change", title: "", asker: "Relay" }, NOW),
    ).toBe("Assistant change · asked by Relay");
  });

  it("says an answered card only waits to be sent", () => {
    expect(
      decisionMeta(
        { id: "a", kind: "options", title: "", askedAt: at(5), asker: "Relay", sending: true },
        NOW,
      ),
    ).toBe("Question · asked by Relay · answered, waiting to send");
  });
});

describe("the list of what waits for the person", () => {
  it("puts every kind in one list, the oldest ask first", () => {
    const html = renderToStaticMarkup(
      <DecisionStack
        now={NOW}
        items={[
          item("rule-late", { kind: "rule", askedAt: at(1) }),
          item("no-time", { kind: "assistant-change" }),
          item("question-early", { kind: "question", askedAt: at(30), asker: "Work Owner" }),
          item("card-middle", { askedAt: at(10) }),
        ]}
      />,
    );
    const order = [...html.matchAll(/<p>([a-z-]+)<\/p>/g)].map((match) => match[1]);
    expect(order).toEqual(["question-early", "card-middle", "rule-late", "no-time"]);
    expect(html).toContain('aria-label="Waiting for you: 4"');
    expect(html).toContain("Question · asked by Work Owner · 30 min ago");
    expect(html).toContain('data-kind="rule"');
  });

  it("renders nothing when nothing waits", () => {
    expect(renderToStaticMarkup(<DecisionStack items={[]} />)).toBe("");
  });
});
