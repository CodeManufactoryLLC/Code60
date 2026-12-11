import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { ProjectHost } from "./project-host.js";

describe("ProjectHost", () => {
  it("retains independent runtimes across navigation and captures async work", async () => {
    const host = new ProjectHost(() => ({ count: 0 }));
    const a = host.open("/a");
    const b = host.open("/b");
    host.select(a);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = host.run(a, async () => {
      await gate;
      host.current.state.count++;
      return host.current.id;
    });
    host.select(b);
    release();
    expect(await pending).toBe(a.id);
    expect(host.selected).toBe(b);
    expect(a.state.count).toBe(1);
    expect(b.state.count).toBe(0);
    expect(host.open("/a")).toBe(a);
  });

  it("binds emitted callbacks to their owner and ignores disposed callbacks", () => {
    const host = new ProjectHost(() => ({ count: 0 }));
    const a = host.open("/a");
    const b = host.open("/b");
    const emitter = new EventEmitter();
    host.run(a, () =>
      emitter.on(
        "event",
        host.bind(() => {
          host.current.state.count++;
        }),
      ),
    );
    host.select(b);
    emitter.emit("event");
    expect(a.state.count).toBe(1);
    expect(b.state.count).toBe(0);
    host.remove(a);
    emitter.emit("event");
    expect(a.state.count).toBe(1);
    const reopened = host.open("/a");
    expect(reopened.id).not.toBe(a.id);
    expect(() => host.assertCurrent(a)).toThrow("no longer open");
  });

  it("has no ambient project: an unscoped read fails and a command names its target", () => {
    const single = new ProjectHost(() => ({}));
    const a = single.open("/a");
    single.select(a);
    expect(() => single.current).toThrow("No project scope");
    expect(single.scope).toBeUndefined();
    expect(single.scopeOrSelected).toBe(a);
    // Even a single open project is never implied: the project shown is not a target.
    expect(() => single.implied()).toThrow("needs the current project identity");
    expect(() => single.resolve({})).toThrow("needs the current project identity");

    const many = new ProjectHost(() => ({}));
    const b = many.open("/b");
    const c = many.open("/c");
    many.select(c);
    expect(() => many.implied()).toThrow("needs the current project identity");
    expect(() => many.implied("Name a project")).toThrow("Name a project");
    expect(() => many.resolve({})).toThrow("needs the current project identity");
    expect(many.resolve({ projectId: b.id, databaseEpoch: 0 })).toBe(b);
    expect(() => many.resolve({ projectId: b.id, databaseEpoch: 1 })).toThrow("no longer open");
    // Inside a scope the caller's project is the target, whichever project is shown.
    expect(many.run(b, () => many.implied())).toBe(b);
    expect(many.run(b, () => many.current)).toBe(b);
    expect(many.run(b, () => many.scopeOrSelected)).toBe(b);
    expect(many.selected).toBe(c);
  });

  it("finds an open project by its stored ID as well as its instance ID", () => {
    const stored = new Map([
      ["stored-a", "/a"],
      ["stored-b", "/b"],
    ]);
    const host = new ProjectHost(
      () => ({}),
      (id) => stored.get(id),
    );
    const a = host.open("/a");
    expect(host.byId(a.id)).toBe(a);
    expect(host.byId("stored-a")).toBe(a);
    expect(host.resolve({ projectId: "stored-a", databaseEpoch: 0 })).toBe(a);
    // Known but not loaded, and neither known nor open.
    expect(() => host.byId("stored-b")).toThrow("Open this project before using it");
    expect(() => host.byId("unknown")).toThrow("no longer open");
    // A reopened folder has a new instance but keeps its stored ID.
    host.remove(a);
    const again = host.open("/a");
    expect(again.id).not.toBe(a.id);
    expect(host.byId("stored-a")).toBe(again);
  });

  it("revokes database instances even when a path is reopened", () => {
    const host = new ProjectHost(() => ({}));
    const a = host.open("/a");
    const fallback = host.fallback;
    host.replaceDatabase();
    expect(host.databaseEpoch).toBe(1);
    expect(() => host.assertCurrent(a)).toThrow("no longer open");
    expect(() => host.assertCurrent(fallback)).toThrow("no longer open");
    expect(host.open("/a").id).not.toBe(a.id);
    expect(host.all()).toHaveLength(2);
  });
});
