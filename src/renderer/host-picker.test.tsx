import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Choice, Choices } from "../bridge/index.js";
import HostPicker, {
  isRowDisabled,
  rowIconName,
  rowMetadataLabels,
  targetDisplayPath,
} from "./host-picker.js";

describe("HostPicker presentation helpers", () => {
  it("disables unavailable, out-of-root symlinks, and blocked folders while keeping in-root and warn folders selectable", () => {
    const unavailable: Choice = {
      id: "1",
      name: "/Volumes/Offline",
      directory: true,
      unavailable: true,
      unavailableReason: "Path not found or inaccessible",
    };
    const outSymlink: Choice = {
      id: "2",
      name: "ext-link",
      directory: true,
      kind: "symlink-outside-root",
      symlinkHint: "Points outside configured roots. Run: code60 roots add /ext",
    };
    const blocked: Choice = {
      id: "3",
      name: ".git",
      directory: true,
      restriction: "blocked",
    };
    const warn: Choice = {
      id: "4",
      name: ".ssh",
      directory: true,
      restriction: "warn",
    };
    const inSymlink: Choice = {
      id: "5",
      name: "dev",
      directory: true,
      kind: "symlink-in-root",
      isGitRepo: true,
      alreadyOpen: true,
    };

    expect(isRowDisabled(unavailable)).toBe(true);
    expect(isRowDisabled(outSymlink)).toBe(true);
    expect(isRowDisabled(blocked)).toBe(true);
    expect(isRowDisabled(warn)).toBe(false);
    expect(isRowDisabled(inSymlink)).toBe(false);

    expect(rowIconName(unavailable)).toBe("locked");
    expect(rowIconName(outSymlink)).toBe("link");
    expect(rowIconName(inSymlink)).toBe("link");
    expect(rowIconName(blocked)).toBe("locked");
    expect(rowIconName(warn)).toBe("folder");

    expect(rowMetadataLabels(inSymlink)).toEqual(["Symlink", "Git", "Open"]);
    expect(rowMetadataLabels(outSymlink)).toEqual(["Outside roots"]);
    expect(rowMetadataLabels(unavailable)).toEqual(["Unavailable"]);
    expect(rowMetadataLabels(warn)).toEqual(["Restricted"]);
  });

  it("computes unambiguous target preview paths for current folder vs selected child vs roots view", () => {
    const dirChoices: Choices = {
      directory: "/Users/alice/work",
      isRootsView: false,
      entries: [],
      truncated: false,
    };
    const child: Choice = { id: "c1", name: "api", directory: true };
    expect(targetDisplayPath(dirChoices, undefined)).toBe("/Users/alice/work");
    expect(targetDisplayPath(dirChoices, child)).toBe("/Users/alice/work/api");

    const rootsChoices: Choices = {
      directory: "Workspace roots",
      isRootsView: true,
      entries: [],
      truncated: false,
    };
    const rootItem: Choice = { id: "r1", name: "/srv/repos", directory: true };
    expect(targetDisplayPath(rootsChoices, undefined)).toBeNull();
    expect(targetDisplayPath(rootsChoices, rootItem)).toBe("/srv/repos");
  });

  it("renders initial modal chrome with Workspace roots and Choose folder controls", () => {
    const html = renderToStaticMarkup(
      <HostPicker
        session={{ token: "t", generation: 1, controlling: true, version: 1 }}
        interaction={{
          id: "00000000-0000-0000-0000-000000000001",
          kind: "pick",
          picker: "folder",
          title: "Choose folder",
          detail: "Choose a location.",
        }}
        busy={false}
        error=""
        answer={async () => {}}
      />,
    );
    expect(html).toContain("Choose folder");
    expect(html).toContain("Workspace roots");
    expect(html).toContain("New folder");
    // One way to go inside a folder is the row itself (double-click or Enter); the toolbar has no
    // second, similarly named command, and the filter does not repeat its label as a placeholder.
    expect(html).not.toContain("Open folder");
    expect(html).not.toContain("Manage roots");
    expect(html).not.toContain("Filter folders in this location");
  });
});
