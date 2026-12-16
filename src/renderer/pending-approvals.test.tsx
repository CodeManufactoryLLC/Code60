import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { PendingPermission } from "../core/index.js";
import { approvalActions, approvalText, PendingApprovals } from "./pending-approvals.js";

const command: PendingPermission = {
  id: "run#1",
  runId: "run",
  toolCallId: "t1",
  title: "npm test -- --run",
  kind: "execute",
};
const script: PendingPermission = {
  id: "run#2",
  runId: "run",
  toolCallId: "t2",
  title: "mcp__code60_script__code60_execute",
  kind: "other",
  script: 'const page = await tools.docs__query({ q: "<b>refunds</b>" });\nreturn page;',
};

it("names the kind and title of an ordinary request", () => {
  expect(approvalText(command)).toEqual({
    heading: "Approval needed / execute",
    body: "npm test -- --run",
  });
});

it("shows a script in full and says the answer covers its tool calls", () => {
  expect(approvalText(script)).toEqual({
    heading: "Approval needed / script",
    body: script.script,
  });
  const html = renderToStaticMarkup(
    <PendingApprovals requests={[command, script]} onAnswer={async () => {}} />,
  );
  expect(html).toContain("Approval needed / execute");
  expect(html).toContain("<pre>npm test -- --run</pre>");
  expect(html).toContain("Approval needed / script");
  // The script is text: markup in it is shown, never rendered, and its lines are kept.
  expect(html).toContain("&lt;b&gt;refunds&lt;/b&gt;");
  expect(html).toContain("\nreturn page;</pre>");
  // The tool's name is not what the person is asked to read.
  expect(html).not.toContain("mcp__code60_script__code60_execute");
  // Code60 only ever offers a once-only yes (`SEC-2.2.1`).
  expect(html.match(/>Allow once<\/button>/g)).toHaveLength(2);
  expect(html.match(/>Deny<\/button>/g)).toHaveLength(2);
  expect(html).not.toContain("Always");
});

it("shows nothing when no request is pending", () => {
  expect(renderToStaticMarkup(<PendingApprovals requests={[]} onAnswer={async () => {}} />)).toBe(
    "",
  );
});

it("offers Allow for this session only on a request the backend marked for it", () => {
  expect(approvalActions(command).map((action) => action.label)).toEqual(["Deny", "Allow once"]);
  const eligible = { ...command, allowForSession: true as const };
  expect(approvalActions(eligible)).toEqual([
    { answer: "deny", label: "Deny", emphasis: "low" },
    { answer: "allow-session", label: "Allow for this session", emphasis: "medium" },
    { answer: "allow", label: "Allow once", emphasis: "high" },
  ]);
  const html = renderToStaticMarkup(
    <PendingApprovals requests={[eligible, script]} onAnswer={async () => {}} />,
  );
  expect(html.match(/>Allow for this session<\/button>/g)).toHaveLength(1);
  expect(html.match(/>Allow once<\/button>/g)).toHaveLength(2);
  // No answer ever names a provider's always option (`SEC-2.2.1`).
  expect(html).not.toContain("Always");
});

it("lists the requests allowed for this session, each with Stop allowing", () => {
  const html = renderToStaticMarkup(
    <PendingApprovals
      requests={[]}
      sessionApprovals={[{ id: "run#3", title: "npm test", kind: "execute" }]}
      onAnswer={async () => {}}
    />,
  );
  expect(html).toContain("Allowed for this session / execute");
  expect(html).toContain("<pre>npm test</pre>");
  expect(html.match(/>Stop allowing<\/button>/g)).toHaveLength(1);
  expect(html).not.toContain("Allow once");
});
