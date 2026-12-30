import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseAutomationState } from "./dist/contracts/automation.js";
import { campaignFolder } from "./dist/application/plugins/campaigns/files.js";
import { SCHEMA } from "./dist/application/projects.js";
import { PLUGIN_MIGRATIONS } from "./dist/application/plugins/index.js";
import { check, openSource, roots } from "./bundle.mjs";

const state = roots.home + "/.local/state/code60";
const databases = roots.home + "/.local/share/code60/databases";
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
function local(path) {
  check(
    path.startsWith(roots.projects + "/") && realpathSync(path) === path,
    "Missing or external project or worktree. Restore the original mounts at their recorded paths.",
  );
  return path;
}
function gitPointer(path) {
  const fd = openSource(path);
  try {
    const info = fstatSync(fd);
    if (info.isDirectory()) return null;
    check(info.isFile());
    return readFileSync(fd, "utf8").trim();
  } finally {
    closeSync(fd);
  }
}
function repository(path) {
  const git = local(join(path, ".git"));
  const pointer = gitPointer(git);
  if (pointer !== null) {
    check(pointer.startsWith("gitdir: "));
    const target = local(resolve(path, pointer.slice(8)));
    check(resolve(target, readFileSync(join(target, "gitdir"), "utf8").trim()) === git);
    const common = local(resolve(target, readFileSync(join(target, "commondir"), "utf8").trim()));
    check(target.startsWith(common + "/worktrees/"));
  } else {
    check(
      !existsSync(join(git, "objects/info/alternates")),
      "Remove external Git object dependencies before export.",
    );
    if (existsSync(join(git, "worktrees")))
      for (const id of readdirSync(join(git, "worktrees"))) {
        const target = local(join(git, "worktrees", id));
        const link = local(resolve(target, readFileSync(join(target, "gitdir"), "utf8").trim()));
        const backPointer = gitPointer(link);
        check(
          link.endsWith("/.git") && backPointer?.startsWith("gitdir: ") &&
            resolve(dirname(link), backPointer.slice(8)) === target,
          "A linked worktree is missing. Repair its Git links first.",
        );
      }
  }
  execFileSync(
    "/usr/bin/git",
    [
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-C",
      path,
      "fsck",
      "--connectivity-only",
      "--no-dangling",
    ],
    {
      env: {
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_NO_LAZY_FETCH: "1",
        GIT_OPTIONAL_LOCKS: "0",
      },
      stdio: "ignore",
      timeout: 120000,
    },
  );
}

export function inspect(entries, rebind = false) {
  const details = {
    projects: [],
    worktrees: [],
    databases: 0,
    campaigns: 0,
    questions: 0,
    unresolved: [],
    schedules: 0,
  };
  const files = new Set();
  for (const { root, name, type } of entries) {
    const path = join(roots[root], name);
    if (type === "file") files.add(path);
    if (root === "projects" && name.endsWith("/.git")) {
      repository(dirname(path));
      details.worktrees.push(dirname(path));
    }
  }
  const selected = files.has(state + "/desktop.json") && json(state + "/desktop.json").database;
  if (selected)
    check(files.has(selected), "Selected database is missing. Include it on a persistent mount.");
  for (const path of files) {
    const primary =
      path === selected || (path.startsWith(databases + "/") && path.endsWith(".sqlite"));
    if (!primary && !(path.startsWith(state + "/") && path.endsWith(".sqlite"))) continue;
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      check(
        db.prepare("PRAGMA quick_check").get().quick_check === "ok",
        "Damaged database. Recover a known good backup.",
      );
      details.databases++;
      if (!primary) continue;
      const meta = Object.fromEntries(
        db
          .prepare("SELECT key,value FROM code60_meta")
          .all()
          .map((row) => [row.key, row.value]),
      );
      check(
        meta.app === "code60" &&
          meta.schema === String(SCHEMA) &&
          PLUGIN_MIGRATIONS.every(
            ({ plugin, scripts }) =>
              meta["plugin:" + plugin + ":schema"] === String(scripts.length),
          ),
        "Unsupported database format. Use the matching image and pre-upgrade backup.",
      );
      for (const { path: project } of db.prepare("SELECT path FROM code60_projects").all()) {
        check(
          details.worktrees.includes(local(project)),
          "Missing project repository. Repair the mount first.",
        );
        details.projects.push(project);
      }
      for (const { project_path: project, folder } of db
        .prepare("SELECT project_path,folder FROM code60_campaigns")
        .all()) {
        check(details.worktrees.includes(local(project)), "Campaign project missing from storage.");
        const capabilityRoot = join(dirname(path), ".code60_workspace", "Capabilities");
        campaignFolder({ capabilityRoot }, { project, folder });
        details.campaigns++;
      }
      details.questions += db
        .prepare("SELECT count(*) n FROM code60_campaign_questions WHERE answer IS NULL")
        .get().n;
      details.unresolved.push(
        ...db
          .prepare(
            "SELECT id,status FROM code60_campaign_actions WHERE status IN ('started','unknown','waiting')",
          )
          .all(),
      );
    } finally {
      db.close();
    }
  }
  const jobs = state + "/automations/state.json";
  if (files.has(jobs)) {
    const data = parseAutomationState(json(jobs));
    details.schedules = data.automations.length + (data.schedules?.length ?? 0);
    for (const job of data.automations) {
      const pin = job.action.repository;
      check(details.worktrees.includes(local(pin.path)));
      const stat = lstatSync(pin.path, { bigint: true });
      const dev = String(stat.dev),
        ino = String(stat.ino);
      if (rebind) Object.assign(pin, { dev, ino });
      else
        check(
          pin.dev === dev && pin.ino === ino,
          "Scheduled repository changed. Review the schedule before exporting.",
        );
    }
    if (rebind) writeFileSync(jobs, JSON.stringify(data));
  }
  return details;
}
