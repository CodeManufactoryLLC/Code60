import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  sharedHomeSkillsDirectory,
  withoutSharedHomeSkills,
} from "../../src/commuter/shared-skills.js";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function skill(folder: string, name: string): Promise<void> {
  await mkdir(join(folder, name), { recursive: true });
  await writeFile(
    join(folder, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: Test skill ${name}.\n---\n\nBody.\n`,
  );
}

describe("shared home skills", () => {
  it("names the cross-tool folder under the home pi resolves", () => {
    expect(sharedHomeSkillsDirectory({ HOME: join("/", "home", "someone") })).toBe(
      join("/", "home", "someone", ".agents", "skills"),
    );
  });

  it("drops skills and diagnostics under the folder and keeps everything else", () => {
    const shared = join("/", "home", "someone", ".agents", "skills");
    const at = (filePath: string) => ({ name: filePath, filePath }) as never;
    const kept = [
      join("/", "home", "someone", ".pi", "agent", "skills", "own", "SKILL.md"),
      join("/", "work", "project", ".agents", "skills", "local", "SKILL.md"),
      join("/", "home", "someone", ".agents", "skills-other", "x", "SKILL.md"),
    ];
    const result = withoutSharedHomeSkills(
      {
        skills: [
          at(join(shared, "aws-cdk", "SKILL.md")),
          at(join(shared, "synced", "bucket", "docx", "SKILL.md")),
          ...kept.map(at),
        ],
        diagnostics: [
          { type: "warning", message: "bad", path: join(shared, "broken", "SKILL.md") },
          { type: "warning", message: "kept", path: kept[0] as string },
          { type: "error", message: "no path" },
        ],
      },
      shared,
    );
    expect(result.skills.map((item) => item.filePath)).toEqual(kept);
    expect(result.diagnostics.map((item) => item.message)).toEqual(["kept", "no path"]);
  });

  it("filters what pi's own loader finds in a home folder", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "code60-shared-skills-")));
    directories.push(root);
    const home = join(root, "home");
    const agentDir = join(home, ".pi", "agent");
    const cwd = join(root, "project");
    await mkdir(cwd, { recursive: true });
    await skill(join(home, ".agents", "skills"), "shared-one");
    await skill(join(agentDir, "skills"), "own-one");
    vi.stubEnv("HOME", home);
    const load = async (filtered: boolean) => {
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager: SettingsManager.inMemory({} as never),
        noExtensions: true,
        ...(filtered ? { skillsOverride: (loaded) => withoutSharedHomeSkills(loaded) } : {}),
      });
      await loader.reload();
      return loader
        .getSkills()
        .skills.map((item) => item.name)
        .sort();
    };
    // Without the filter pi loads both, which is what makes the filtered result meaningful.
    expect(await load(false)).toEqual(["own-one", "shared-one"]);
    expect(await load(true)).toEqual(["own-one"]);
  });
});
