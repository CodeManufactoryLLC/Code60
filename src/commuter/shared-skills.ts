import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { ResourceDiagnostic, Skill } from "@earendil-works/pi-coding-agent";

interface LoadedSkills {
  skills: Skill[];
  diagnostics: ResourceDiagnostic[];
}

/**
 * The folder several coding agents share for user-installed skills. pi loads it by default, so
 * whatever another tool installs there would enter every Code60 Agent prompt unseen.
 */
export function sharedHomeSkillsDirectory(env: NodeJS.ProcessEnv = process.env): string {
  // The same home pi resolves, so the folder named here is the one pi loaded from.
  return join(env.HOME || homedir(), ".agents", "skills");
}

const inside = (directory: string, path: string): boolean => {
  const rest = relative(resolve(directory), resolve(path));
  return rest !== "" && !rest.startsWith("..") && !isAbsolute(rest);
};

/**
 * Drops the skills pi loaded from the shared home folder, and the diagnostics about them. Skills
 * from pi's own agent folder and from a trusted project's `.pi` or `.agents` folder are kept.
 */
export function withoutSharedHomeSkills(
  loaded: LoadedSkills,
  directory: string = sharedHomeSkillsDirectory(),
): LoadedSkills {
  return {
    skills: loaded.skills.filter((skill) => !inside(directory, skill.filePath)),
    diagnostics: loaded.diagnostics.filter(
      (diagnostic) => !diagnostic.path || !inside(directory, diagnostic.path),
    ),
  };
}
