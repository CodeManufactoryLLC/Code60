import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./carbon/button.js";
import { TextInput } from "./carbon/fields.js";
import {
  ConfirmDialog,
  canSubmitPrompt,
  DANGER_FOCUS,
  DetailDialog,
  TextPromptDialog,
} from "./dialogs.js";
import { ErrorNotice } from "./error-notice.js";
import { Modal } from "./modal.js";

type Props = Record<string, unknown> & { children?: ReactNode };

/** Every element in a tree, including those passed as the footer prop. */
function elements(node: ReactNode): ReactElement<Props>[] {
  const found: ReactElement<Props>[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement<Props>(child)) return;
    found.push(child);
    if (isValidElement(child.props.footer))
      found.push(...elements(child.props.footer as ReactNode));
    found.push(...elements(child.props.children));
  });
  return found;
}
const byType = (node: ReactNode, type: unknown) =>
  elements(node).filter((element) => element.type === type);
const buttons = (node: ReactNode) => byType(node, Button);
const label = (button: ReactElement<Props>) => button.props.children;
/** Calls a handler prop, failing the test when the element or handler is missing. */
const call = (element: ReactElement<Props> | undefined, name: string) => {
  const handler = element?.props[name];
  if (typeof handler !== "function") throw new Error(`Missing ${name}`);
  handler();
};
const click = (button: ReactElement<Props> | undefined) => call(button, "onClick");

function confirm(overrides: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) {
  const props = {
    title: "Archive campaign?",
    confirmLabel: "Archive",
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    children: <p>Its agents stop.</p>,
    ...overrides,
  };
  return { props, tree: ConfirmDialog(props) };
}

describe("ConfirmDialog", () => {
  it("focuses Cancel before a danger action and renders a Carbon danger button", () => {
    const { tree } = confirm({ tone: "danger" });
    const modal = byType(tree, Modal)[0];
    expect(modal?.props.initialFocus).toBe(DANGER_FOCUS);
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("cds--btn--danger");
    expect(html).toContain('aria-label="Archive campaign?"');
    expect(buttons(tree).map(label)).toEqual(["Cancel", "Archive"]);
  });

  it("leaves a non-destructive confirm to Modal's order: a body field, else the action", () => {
    const { tree } = confirm({ confirmLabel: "Replace draft" });
    expect(byType(tree, Modal)[0]?.props).not.toHaveProperty("initialFocus");
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("cds--btn--primary");
    expect(html).not.toContain("cds--btn--danger");
  });

  it("is a small dialog by default and takes a size", () => {
    expect(byType(confirm().tree, Modal)[0]?.props.size).toBe("sm");
    expect(byType(confirm({ size: "md" }).tree, Modal)[0]?.props.size).toBe("md");
  });

  it("runs the action, and treats Cancel and closing the dialog alike", () => {
    const { props, tree } = confirm({ cancelLabel: "Keep it" });
    const [cancel, action] = buttons(tree);
    expect(label(cancel as ReactElement<Props>)).toBe("Keep it");
    click(action);
    expect(props.onConfirm).toHaveBeenCalledOnce();
    click(cancel);
    call(byType(tree, Modal)[0], "onClose");
    expect(props.onCancel).toHaveBeenCalledTimes(2);
  });

  it("disables both actions while busy", () => {
    const { tree } = confirm({ busy: true, tone: "danger" });
    expect(byType(tree, Modal)[0]?.props.busy).toBe(true);
    expect(buttons(tree).map((button) => button.props.disabled)).toEqual([true, true]);
    expect(renderToStaticMarkup(tree).match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("holds the action back when the caller refuses it, leaving Cancel available", () => {
    const { tree } = confirm({ confirmDisabled: true, className: "tree-open-run" });
    expect(buttons(tree).map((button) => button.props.disabled)).toEqual([false, true]);
    expect(byType(tree, Modal)[0]?.props.className).toBe("tree-open-run");
    expect(byType(confirm().tree, Modal)[0]?.props).not.toHaveProperty("className");
  });

  it("shows a failure under the body only when there is one", () => {
    expect(byType(confirm().tree, ErrorNotice)).toHaveLength(0);
    const { tree } = confirm({ error: "Network down", errorTitle: "Could not archive." });
    const html = renderToStaticMarkup(tree);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Could not archive.");
    expect(html.indexOf("Its agents stop.")).toBeLessThan(html.indexOf("Network down"));
  });
});

function prompt(overrides: Partial<Parameters<typeof TextPromptDialog>[0]> = {}) {
  const props = {
    title: "Rename Campaign",
    label: "Name",
    value: "Launch",
    submitLabel: "Rename",
    onChange: vi.fn(),
    onSubmit: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  const tree = TextPromptDialog(props);
  const field = byType(tree, TextInput)[0] as ReactElement<Props>;
  type Key = { key: string; nativeEvent: { isComposing: boolean; keyCode: number } };
  const press = (key: string, isComposing = false, keyCode = 0) =>
    (field.props.onKeyDown as (event: Key) => void)({ key, nativeEvent: { isComposing, keyCode } });
  return { props, tree, field, press };
}

describe("canSubmitPrompt", () => {
  it("needs a filled, valid value and an idle dialog", () => {
    expect(canSubmitPrompt("Launch", false, undefined)).toBe(true);
    expect(canSubmitPrompt("   ", false, undefined)).toBe(false);
    expect(canSubmitPrompt("Launch", true, undefined)).toBe(false);
    expect(canSubmitPrompt("Launch", false, "Too long")).toBe(false);
  });
});

describe("TextPromptDialog", () => {
  it("focuses the field, as the rename dialogs do", () => {
    const { tree, field } = prompt({ maxLength: 80, placeholder: "Campaign name" });
    const modal = byType(tree, Modal)[0];
    expect(modal?.props.initialFocus).toBe("input");
    expect(modal?.props.size).toBe("sm");
    expect(field.props).toMatchObject({ labelText: "Name", value: "Launch", maxLength: 80 });
    expect(renderToStaticMarkup(tree)).toContain('placeholder="Campaign name"');
  });

  it("submits on Enter and on the primary action when the value is ready", () => {
    const { props, tree, press } = prompt();
    press("a");
    expect(props.onSubmit).not.toHaveBeenCalled();
    press("Enter");
    click(buttons(tree)[0]);
    expect(props.onSubmit).toHaveBeenCalledTimes(2);
  });

  it("ignores Enter while an input method is composing", () => {
    const { props, press } = prompt();
    press("Enter", true);
    expect(props.onSubmit).not.toHaveBeenCalled();
    press("Enter");
    expect(props.onSubmit).toHaveBeenCalledOnce();
  });

  it("ignores Safari's IME confirmation after isComposing clears, then submits on Enter", () => {
    const { props, press } = prompt();
    press("Enter", false, 229);
    expect(props.onSubmit).not.toHaveBeenCalled();
    press("Enter", false, 13);
    expect(props.onSubmit).toHaveBeenCalledOnce();
  });

  it("reports each edit", () => {
    const { props, field } = prompt();
    (field.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: "Launch v2" },
    });
    expect(props.onChange).toHaveBeenCalledWith("Launch v2");
  });

  it.each([
    ["blank", { value: "  " }],
    ["busy", { busy: true }],
    ["invalid", { validation: "Use 80 characters or fewer." }],
  ])("refuses to submit while %s", (_, overrides) => {
    const { props, tree, press } = prompt(overrides);
    press("Enter");
    expect(props.onSubmit).not.toHaveBeenCalled();
    expect(buttons(tree).at(-1)?.props.disabled).toBe(true);
  });

  it("shows a validation message on the field", () => {
    const { field, tree } = prompt({ validation: "Use 80 characters or fewer." });
    expect(field.props).toMatchObject({
      invalid: true,
      invalidText: "Use 80 characters or fewer.",
    });
    expect(renderToStaticMarkup(tree)).toContain("Use 80 characters or fewer.");
    expect(prompt().field.props).not.toHaveProperty("invalid");
  });

  it("has no Cancel unless one is named, and Cancel closes", () => {
    expect(buttons(prompt().tree).map(label)).toEqual(["Rename"]);
    const { props, tree } = prompt({ cancelLabel: "Cancel", busy: true });
    const [cancel] = buttons(tree);
    expect(buttons(tree).map(label)).toEqual(["Cancel", "Rename"]);
    expect(cancel?.props.disabled).toBe(true);
    click(cancel);
    call(byType(tree, Modal)[0], "onClose");
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  it("shows a failure under the field", () => {
    expect(byType(prompt().tree, ErrorNotice)).toHaveLength(0);
    const html = renderToStaticMarkup(prompt({ error: "Name taken" }).tree);
    expect(html).toContain('role="alert"');
    expect(html.indexOf("<input")).toBeLessThan(html.indexOf("Name taken"));
  });
});

describe("DetailDialog", () => {
  it("is a passive dialog with only the header close", () => {
    const onClose = vi.fn();
    const tree = DetailDialog({
      title: "Log record",
      size: "lg",
      className: "log-dialog",
      closeLabel: "Close record",
      onClose,
      children: <dl>record</dl>,
    });
    const modal = byType(tree, Modal)[0];
    expect(modal?.props).toMatchObject({
      passive: true,
      busy: false,
      size: "lg",
      className: "log-dialog",
      closeLabel: "Close record",
    });
    expect(modal?.props.footer).toBeUndefined();
    const html = renderToStaticMarkup(tree);
    expect(html).toContain('aria-label="Close record"');
    expect(html).not.toContain("cds--modal-footer");
    call(modal, "onClose");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("is medium by default and labels its close after the title", () => {
    const tree = DetailDialog({ title: "Recalled Memory", onClose: vi.fn(), children: "text" });
    expect(byType(tree, Modal)[0]?.props.size).toBe("md");
    expect(renderToStaticMarkup(tree)).toContain('aria-label="Close Recalled Memory"');
  });
});
