import { describe, expect, it } from "vitest";
import type { CampaignSummary, OrchestrationChat } from "../../bridge/index.js";
import { fileTreeItems } from "../files.js";
import { type CampaignView, workspaceCampaign } from "./campaign-model.js";
import {
  sameItems,
  shownFolders,
  workspaceDirectory,
  workspacePreview,
} from "./workspace-browser.js";

const entry = (path: string, directory = false) => ({ path, directory, modified: "" });

describe("a campaign workspace in a chat's Workspace tab", () => {
  it("lists folders as the File Explorer lists a project, without the tasks Tasks shows", () => {
    const root = workspaceDirectory("", [
      entry("inbox", true),
      entry("notes", true),
      entry("tasks", true),
      entry(".hidden.md"),
      entry("campaign.md"),
    ]);
    expect(root).toEqual({
      path: "",
      entries: [
        { path: "inbox", name: "inbox", kind: "directory" },
        { path: "notes", name: "notes", kind: "directory" },
        { path: ".hidden.md", name: ".hidden.md", kind: "file" },
        { path: "campaign.md", name: "campaign.md", kind: "file" },
      ],
      error: null,
      truncated: false,
    });
    const notes = workspaceDirectory("notes", [entry("notes/plan.md"), entry("notes/tasks", true)]);
    expect(notes.entries.map(({ name }) => name)).toEqual(["plan.md", "tasks"]);
    // Show hidden files works as it does in the File Explorer.
    const items = (hidden: boolean) =>
      fileTreeItems([root, notes], new Set(["notes"]), hidden).map(({ label }) => label);
    expect(items(false)).toEqual(["inbox", "notes", "campaign.md"]);
    expect(items(true)).toEqual(["inbox", "notes", ".hidden.md", "campaign.md"]);
  });

  it("previews a file with its size in bytes and when it changed", () => {
    expect(
      workspacePreview({ path: "notes/é.md", text: "é", digest: "d", modified: "2026-12-26" }),
    ).toEqual({
      path: "notes/é.md",
      text: "é",
      size: 2,
      modifiedAt: "2026-12-26",
      error: null,
    });
  });

  it("tells a list with the same items in the same order from one that differs", () => {
    expect(sameItems(["", "notes"], ["", "notes"])).toBe(true);
    expect(sameItems([], [])).toBe(true);
    // No separator can make two different lists look the same.
    expect(sameItems([], [""])).toBe(false);
    expect(sameItems(["a,b"], ["a", "b"])).toBe(false);
    expect(sameItems(["notes", ""], ["", "notes"])).toBe(false);
  });

  it("lists the root and each expanded folder whose parents are expanded", () => {
    expect(shownFolders([])).toEqual([""]);
    expect(shownFolders(["notes", "notes/old", "inbox/2026"])).toEqual(["", "notes", "notes/old"]);
  });

  it("belongs to the campaign's Work Owner and assistants, never its workers or other chats", () => {
    const summary = { id: "campaign" } as CampaignSummary;
    const other = { id: "other" } as CampaignSummary;
    const views = [
      { summary: other, assistants: [] },
      { summary, assistants: [{ agent: { id: "helper" } }] },
    ] as unknown as Pick<CampaignView, "summary" | "assistants">[];
    const chat = (fields: Partial<OrchestrationChat>) => fields as OrchestrationChat;
    const owner = chat({ kind: "project", campaign: { id: "campaign" } });
    const assistant = chat({ kind: "relay", customAgentId: "helper" });
    expect(workspaceCampaign(views, owner, undefined)).toBe(summary);
    expect(workspaceCampaign(views, assistant, undefined)).toBe(summary);
    // A worker the Work Owner or an assistant dispatched has none.
    expect(workspaceCampaign(views, owner, "worker")).toBeUndefined();
    expect(workspaceCampaign(views, assistant, "worker")).toBeUndefined();
    // Nor has a project chat, Relay, or an assistant of no campaign.
    expect(workspaceCampaign(views, chat({ kind: "project" }), undefined)).toBeUndefined();
    expect(workspaceCampaign(views, chat({ kind: "relay" }), undefined)).toBeUndefined();
    expect(
      workspaceCampaign(views, chat({ kind: "relay", customAgentId: "writer" }), undefined),
    ).toBeUndefined();
    expect(workspaceCampaign(views, undefined, undefined)).toBeUndefined();
    // A campaign not listed here yet has no workspace to show.
    expect(
      workspaceCampaign(views, chat({ kind: "project", campaign: { id: "gone" } }), undefined),
    ).toBeUndefined();
  });
});
