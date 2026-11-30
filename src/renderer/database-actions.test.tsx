import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DatabaseActions } from "./database-actions.js";
import { SidebarFooterActions } from "./sidebar-footer-actions.js";

type Props = { children?: unknown; onClick?: () => void };
const buttons = (tree: ReactElement<Props>) =>
  (Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children]).filter(
    (child): child is ReactElement<Props> => isValidElement(child),
  );

it("opens or creates a database from its two actions", () => {
  const onConnect = vi.fn();
  const html = renderToStaticMarkup(<DatabaseActions disabled={false} onConnect={onConnect} />);
  expect(html.indexOf("Open database…")).toBeLessThan(html.indexOf("New database…"));
  for (const button of buttons(
    DatabaseActions({ disabled: false, onConnect }) as ReactElement<Props>,
  ))
    button.props.onClick?.();
  expect(onConnect.mock.calls).toEqual([["open"], ["create"]]);
});

it("passes the footer's database actions through with their mode", () => {
  const onDatabase = vi.fn();
  const onReturn = vi.fn();
  const footer = SidebarFooterActions({
    returnDisabled: false,
    databaseDisabled: false,
    onReturn,
    onDatabase,
  }) as ReactElement<Props>;
  for (const button of buttons(footer)) button.props.onClick?.();
  expect(onReturn).toHaveBeenCalledOnce();
  expect(onDatabase.mock.calls).toEqual([["open"], ["create"]]);
});
