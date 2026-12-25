import { describe, expect, it } from "vitest";
import {
  APP_LIMIT,
  darwinOpenPath,
  darwinOpenWith,
  displayName,
  linuxOpenPath,
  parseAppLists,
  win32OpenPath,
  win32OpenWith,
} from "./open-with.js";

/** A runner that records each call and answers from a queue. */
function recorder(...answers: (string | Error)[]) {
  const calls: { file: string; args: readonly string[]; timeoutMs: number }[] = [];
  const run = async (file: string, args: readonly string[], timeoutMs: number) => {
    calls.push({ file, args, timeoutMs });
    const answer = answers.shift() ?? "";
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { calls, run };
}

const app = (id: string, name = id) => ({ id, name });

describe("app lists", () => {
  it("parses one list per path, the default added when the system left it out", () => {
    const output = JSON.stringify([
      {
        apps: [app("/A.app", "A"), app("/A.app", "A again"), app("/B.app", "B")],
        defaultApp: "/A.app",
      },
      { apps: [app("/B.app", "B")], defaultApp: "/C.app" },
      { apps: [], defaultApp: null },
    ]);
    expect(parseAppLists(output, 3)).toEqual([
      { apps: [app("/A.app", "A"), app("/B.app", "B")], defaultApp: "/A.app" },
      { apps: [app("/C.app", "C"), app("/B.app", "B")], defaultApp: "/C.app" },
      { apps: [], defaultApp: null },
    ]);
  });

  it("cuts a long list and treats names as one line of display text", () => {
    const many = Array.from({ length: APP_LIMIT + 5 }, (_, n) => app(`/App${n}.app`, `App ${n}`));
    expect(
      parseAppLists(JSON.stringify([{ apps: many, defaultApp: null }]), 1)[0]?.apps,
    ).toHaveLength(APP_LIMIT);
    const [list] = parseAppLists(
      JSON.stringify([
        { apps: [app("/X.app", "Evil\nName\u202e"), app("/Y.app", " ")], defaultApp: null },
      ]),
      1,
    );
    expect(list?.apps.map((entry) => entry.name)).toEqual(["Evil Name", "Y"]);
    expect(displayName("", "C:\\Program Files\\Tool\\tool.exe")).toBe("tool");
    expect(displayName("x".repeat(500), "/x")).toHaveLength(120);
  });

  it("refuses any other shape", () => {
    for (const output of [
      "not json",
      "{}",
      "[]",
      JSON.stringify([null]),
      JSON.stringify([{ apps: {}, defaultApp: null }]),
      JSON.stringify([{ apps: [], defaultApp: 3 }]),
      JSON.stringify([{ apps: [{ id: 1, name: "x" }], defaultApp: null }]),
      JSON.stringify([{ apps: [{ id: "a\u0000b", name: "x" }], defaultApp: null }]),
      JSON.stringify([{ apps: [], defaultApp: "" }]),
    ])
      expect(() => parseAppLists(output, 1), output).toThrow("unreadable list of apps");
  });
});

describe("macOS", () => {
  it("asks LaunchServices with a fixed script and each path as its own argument", async () => {
    const { calls, run } = recorder(
      JSON.stringify([
        { apps: [app("/TextEdit.app", "TextEdit")], defaultApp: "/TextEdit.app" },
        { apps: [], defaultApp: null },
      ]),
    );
    const paths = ["/tmp/a $(id).txt", "/tmp/b;rm -rf ~"];
    expect(await darwinOpenWith(run).apps(paths)).toEqual([
      { apps: [app("/TextEdit.app", "TextEdit")], defaultApp: "/TextEdit.app" },
      { apps: [], defaultApp: null },
    ]);
    const [call] = calls;
    expect(call?.file).toBe("/usr/bin/osascript");
    expect(call?.args.slice(0, 3)).toEqual(["-l", "JavaScript", "-e"]);
    expect(call?.args[3]).toContain("URLsForApplicationsToOpenURL");
    expect(call?.args.slice(4)).toEqual(paths);
    expect(await darwinOpenWith(run).apps([])).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("opens with open -a, and in the default app with open", async () => {
    const { calls, run } = recorder();
    await darwinOpenWith(run).open("/tmp/a.txt", "/Applications/Zed.app");
    await darwinOpenPath(run)("/tmp/a.txt");
    expect(calls.map(({ file, args }) => [file, ...args])).toEqual([
      ["/usr/bin/open", "-a", "/Applications/Zed.app", "/tmp/a.txt"],
      ["/usr/bin/open", "/tmp/a.txt"],
    ]);
  });

  it("lets the person choose any app, or cancel", async () => {
    const { calls, run } = recorder(
      "/Applications/Zed.app/\n",
      "\n",
      "relative",
      new Error("boom"),
    );
    const openWith = darwinOpenWith(run);
    expect(await openWith.other("/tmp/notes.md")).toEqual({
      kind: "app",
      app: { id: "/Applications/Zed.app", name: "Zed" },
    });
    expect(calls[0]?.args.at(-1)).toBe("Choose an app to open “notes.md”.");
    expect(calls[0]?.args[3]).toContain("chooseApplication");
    expect(await openWith.other("/tmp/notes.md")).toEqual({ kind: "cancelled" });
    await expect(openWith.other("/tmp/notes.md")).rejects.toThrow("unreadable");
    await expect(openWith.other("/tmp/notes.md")).rejects.toThrow("boom");
  });
});

describe("Linux", () => {
  it("opens through the desktop's opener", async () => {
    const { calls, run } = recorder();
    await linuxOpenPath(run)("/tmp/a.txt");
    expect(calls.map(({ file, args }) => [file, ...args])).toEqual([["xdg-open", "/tmp/a.txt"]]);
  });
});

describe("Windows", () => {
  function helper(...answers: (string | Error)[]) {
    const calls: (readonly string[])[] = [];
    const run = async (args: readonly string[]) => {
      calls.push(args);
      const answer = answers.shift() ?? "";
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return { calls, run };
  }

  it("asks the helper once per item and opens through it", async () => {
    const { calls, run } = helper(
      JSON.stringify({ apps: [app("C:\\N.exe", "Notepad")], defaultApp: "C:\\N.exe" }),
      JSON.stringify({ apps: [], defaultApp: null }),
    );
    const openWith = win32OpenWith(run);
    expect(await openWith.apps(["C:\\a.txt", "C:\\b"])).toEqual([
      { apps: [app("C:\\N.exe", "Notepad")], defaultApp: "C:\\N.exe" },
      { apps: [], defaultApp: null },
    ]);
    await openWith.open("C:\\a.txt", "C:\\N.exe");
    await win32OpenPath(run)("C:\\a.txt");
    expect(calls).toEqual([
      ["open-with-apps", "C:\\a.txt"],
      ["open-with-apps", "C:\\b"],
      ["open-with", "C:\\a.txt", "C:\\N.exe"],
      ["open-default", "C:\\a.txt"],
    ]);
  });

  it("reports what the system's Open With dialog did", async () => {
    const { run } = helper('"opened"\n', '"cancelled"\n', "{}");
    const openWith = win32OpenWith(run);
    expect(openWith.otherOpensFolders).toBe(false);
    expect(darwinOpenWith().otherOpensFolders).toBe(true);
    expect(await openWith.other("C:\\a.txt")).toEqual({ kind: "opened" });
    expect(await openWith.other("C:\\a.txt")).toEqual({ kind: "cancelled" });
    await expect(openWith.other("C:\\a.txt")).rejects.toThrow("unreadable");
  });
});
