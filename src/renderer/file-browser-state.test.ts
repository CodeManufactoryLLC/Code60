import { expect, it } from "vitest";
import type { FilePreview } from "../bridge/index.js";
import { FileBrowserState } from "./file-browser-state.js";

const preview = (path: string, change: Partial<FilePreview> = {}): FilePreview => ({
  path,
  text: `${path} text`,
  size: 1,
  modifiedAt: null,
  error: null,
  ...change,
});

it("keeps each file's last loaded contents and replaces them when the file loads again", () => {
  const state = new FileBrowserState("scope");
  const first = preview("a.ts");
  const second = preview("a.ts", { text: "changed" });
  state.keepPreview(first);
  state.keepPreview(preview("b.ts"));
  expect(state.keptPreview("a.ts")).toBe(first);
  state.keepPreview(second);
  expect(state.keptPreview("a.ts")).toBe(second);
  expect(state.keptPreview("b.ts")?.text).toBe("b.ts text");
  expect(state.keptPreview("c.ts")).toBeUndefined();
});

it("forgets a file that no longer loads", () => {
  const state = new FileBrowserState("scope");
  for (const failed of [{ text: null }, { error: "File not found." }]) {
    state.keepPreview(preview("a.ts"));
    state.keepPreview(preview("a.ts", failed));
    expect(state.keptPreview("a.ts")).toBeUndefined();
  }
});

it("drops the least recently loaded files past 20", () => {
  const state = new FileBrowserState("scope");
  for (let index = 0; index < 20; index += 1) state.keepPreview(preview(`${index}.ts`));
  state.keepPreview(preview("0.ts"));
  state.keepPreview(preview("new.ts"));
  expect(state.keptPreview("0.ts")).toBeDefined();
  expect(state.keptPreview("1.ts")).toBeUndefined();
  expect(state.keptPreview("2.ts")).toBeDefined();
  expect(state.keptPreview("new.ts")).toBeDefined();
});

it("keeps nothing once its scope is disposed", () => {
  const state = new FileBrowserState("scope");
  state.keepPreview(preview("a.ts"));
  state.dispose();
  expect(state.keptPreview("a.ts")).toBeUndefined();
  state.keepPreview(preview("b.ts"));
  expect(state.keptPreview("b.ts")).toBeUndefined();
});
