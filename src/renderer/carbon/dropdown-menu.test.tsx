import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DropdownMenu, menuContent, opensMenu } from "./dropdown-menu.js";

const action = (id: string) => ({ id, label: id, run() {} });
const menu = (props: Partial<Parameters<typeof DropdownMenu>[0]> = {}) =>
  renderToStaticMarkup(
    <DropdownMenu label="More actions for Docs" iconOnly active disabled={false} {...props} />,
  );

describe("DropdownMenu", () => {
  it("opens from ArrowDown and ArrowUp, but leaves Alt+Arrow keys to the surrounding control", () => {
    expect(opensMenu({ key: "ArrowDown", altKey: false })).toBe(true);
    expect(opensMenu({ key: "ArrowUp", altKey: false })).toBe(true);
    expect(opensMenu({ key: "ArrowDown", altKey: true })).toBe(false);
    expect(opensMenu({ key: "ArrowUp", altKey: true })).toBe(false);
    expect(opensMenu({ key: "Enter", altKey: false })).toBe(false);
    expect(opensMenu({ key: "ArrowLeft", altKey: true })).toBe(false);
  });

  it("passes flat items as before, and groups instead when they are given", () => {
    const items = [action("Edit"), action("Delete")];
    const groups = [[action("Edit")], [action("Move up")], [action("Delete")]];
    expect(menuContent(items, undefined)).toEqual({ items });
    expect(menuContent(undefined, undefined)).toEqual({ items: [] });
    expect(menuContent(items, groups)).toEqual({ groups });
    expect(menuContent(undefined, groups)).toEqual({ groups });
  });

  it("renders the same closed trigger for items and groups", () => {
    const items = menu({ items: [action("Edit")] });
    expect(items).toContain('aria-label="More actions for Docs"');
    expect(items).toContain('aria-haspopup="menu"');
    expect(items).toContain('aria-expanded="false"');
    expect(items).toContain('data-tooltip="Actions"');
    expect(items).not.toContain('role="menu"');
    expect(menu({ groups: [[action("Edit")], [action("Delete")]] })).toBe(items);
    const labelled = menu({ iconOnly: false, items: [action("Edit")] });
    expect(labelled).toContain("More actions for Docs");
    expect(labelled).not.toContain("data-tooltip");
    expect(menu({ disabled: true, items: [] })).toContain('disabled=""');
  });
});
