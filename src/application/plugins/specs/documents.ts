import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  SPEC_LIMITS,
  SPEC_STEPS,
  type Spec,
  type SpecRequirement,
  type SpecStep,
  specStepsApproved,
} from "../../../bridge/index.js";
import {
  capabilityDirectory,
  ensureCapabilityRoot,
  readCapabilityText,
  safeFilePart,
  textDigest,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginStore } from "../store.js";

const secret =
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|(?:^|\s)(?:password|api[_-]?key|access[_-]?token)\s*[:=]\s*\S+/im;
export const readable = (text: string) => {
  if (secret.test(text)) throw new Error("Remove credentials before sharing this file.");
};
const CAPABILITY_FOLDER_FORMAT = 1;
/** The folder is stable across retitles. Only the host creates directory names. */
function label(name: string) {
  return (
    name
      .normalize("NFC")
      .replace(/[^\p{L}\p{N} _.-]/gu, " ")
      .trim()
      .slice(0, 60) || "Untitled"
  );
}
function projectDirectory(store: PluginStore, project: string, create = false) {
  const root = store.capabilityRoot;
  if (!root) throw new Error("Connect a local database to use capability files.");
  const inside = relative(resolve(project), root);
  if (!isAbsolute(inside) && inside !== ".." && !inside.startsWith(".." + sep))
    throw new Error("Choose a database outside the project for capability files.");
  if (create) ensureCapabilityRoot(root);
  return capabilityDirectory(
    root,
    label(basename(project)) + " " + textDigest(project).slice(0, 16),
    create,
  );
}
export function folderFor(store: PluginStore, project: string, id: string) {
  const row = store.get(
    "SELECT folder,layout FROM code60_capabilities WHERE project_path=? AND id=? AND EXISTS(SELECT 1 FROM code60_specs WHERE id=code60_capabilities.id AND project_path=code60_capabilities.project_path)",
    project,
    id,
  );
  if (!row) throw new Error("This capability is unavailable in this project.");
  if (row.layout !== CAPABILITY_FOLDER_FORMAT)
    throw new Error("Unsupported capability folder format.");
  const folder = safeFilePart(String(row.folder));
  if (!folder.endsWith(" " + id)) throw new Error("Invalid capability folder.");
  return capabilityDirectory(projectDirectory(store, project), folder);
}

const documentName = (step: SpecStep) => step + ".md";
function render(spec: Spec, step: SpecStep): string | null {
  if (spec.steps[step].status === "empty") return null;
  switch (step) {
    case "intent":
      return spec.intent;
    case "requirements":
      return spec.requirements
        .map((r) =>
          [
            "## " + r.id + " — " + r.title,
            "Section: " + r.section,
            r.state && r.state !== "active" ? "State: " + r.state : "",
            r.dependsOn?.length ? "Depends on: " + r.dependsOn.join(", ") : "",
            r.text,
          ]
            .filter(Boolean)
            .join("\n\n"),
        )
        .join("\n\n");
    case "design":
      return spec.design
        ? [
            spec.design.summary,
            ...spec.design.sections.map((s) => "## " + s.title + "\n\n" + s.body),
          ].join("\n\n")
        : null;
    case "plan":
      return (
        spec.plan?.stages
          .flatMap((s) => s.tasks.map((t) => "## " + t.title + "\n\n" + t.details))
          .join("\n\n") ?? null
      );
  }
}
type Hashes = Record<SpecStep, string | null>;
function hashes(root: string): Hashes {
  return Object.fromEntries(
    SPEC_STEPS.map((step) => [step, readCapabilityText(root, documentName(step))?.digest ?? null]),
  ) as Hashes;
}

export function createDocuments(store: PluginStore, project: string, spec: Spec) {
  if (!store.capabilityRoot) return;
  const folder = label(spec.title) + " " + spec.id;
  const root = capabilityDirectory(projectDirectory(store, project, true), folder, true);
  for (const step of SPEC_STEPS) {
    const text = render(spec, step);
    if (text !== null) {
      readable(text);
      writeCapabilityText(root, documentName(step), text, null);
    }
  }
  store.run(
    "INSERT INTO code60_capabilities(project_path,id,folder,layout,hashes) VALUES(?,?,?,?,?)",
    project,
    spec.id,
    folder,
    CAPABILITY_FOLDER_FORMAT,
    JSON.stringify(hashes(root)),
  );
}

function requirementText(text: string): SpecRequirement[] {
  // External editors can use arbitrary Markdown. Generated headings are optional.
  const parts = text.split(/(?=^## [a-zA-Z][a-zA-Z0-9.-]* — .+$)/m);
  const items: SpecRequirement[] = [];
  for (const part of parts) {
    const match = /^## ([a-zA-Z][a-zA-Z0-9.-]*) — ([^\r\n]+)\r?\n/.exec(part);
    let body = match ? part.slice(match[0].length).trim() : part.trim();
    const section = match ? /^Section: ([^\r\n]+)\r?\n\r?\n/.exec(body) : null;
    if (section) body = body.slice(section[0].length);
    const state = match ? /^State: (draft|retired)\r?\n\r?\n/.exec(body) : null;
    if (state) body = body.slice(state[0].length);
    const deps = match ? /^Depends on: ([a-zA-Z0-9., -]+)\r?\n\r?\n/.exec(body) : null;
    if (deps) body = body.slice(deps[0].length);
    if (!body) body = part.trim();
    while (body) {
      const index = items.length + 1;
      if (index > SPEC_LIMITS.requirements)
        throw new Error("Requirements exceed the supported size. Edit requirements.md.");
      const count = SPEC_LIMITS.requirementText;
      const id = match?.[1];
      const chunk = body.slice(0, count);
      items.push({
        id:
          id &&
          /^[A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*$/.test(id) &&
          id.length <= 32 &&
          !items.some((i) => i.id === id)
            ? id
            : "Requirement-" + index,
        title: (match?.[2]?.trim() || "Requirement " + index)
          .slice(0, SPEC_LIMITS.requirementTitle)
          .trim(),
        section: section?.[1]?.trim().slice(0, SPEC_LIMITS.section) || "Requirements",
        text: chunk,
        ...(state ? { state: state[1] as "draft" | "retired" } : {}),
        ...(deps?.[1]
          ? {
              dependsOn: deps[1]
                .split(", ")
                .filter(
                  (id) =>
                    /^[A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*$/.test(id) &&
                    id.length <= SPEC_LIMITS.id,
                )
                .slice(0, SPEC_LIMITS.dependsOn),
            }
          : {}),
      });
      body = body.slice(count).trimStart();
    }
  }
  return items;
}

/** Read actual files on every detail read. Only changed digests can reopen a draft. */
export function readDocuments(store: PluginStore, project: string, spec: Spec) {
  const row = store.get(
    "SELECT hashes FROM code60_capabilities WHERE project_path=? AND id=?",
    project,
    spec.id,
  );
  if (!row) return;
  const previous = JSON.parse(String(row.hashes)) as Hashes;
  const root = folderFor(store, project, spec.id);
  let changed = false;
  for (const step of SPEC_STEPS) {
    const file = readCapabilityText(root, documentName(step));
    const digest = file?.digest ?? null;
    const edited = digest !== previous[step];
    const text = file?.text ?? "";
    readable(text);
    if (edited) {
      changed = true;
      previous[step] = digest;
      spec.steps[step] = { status: text.trim() ? "draft" : "empty" };
    }
    switch (step) {
      case "intent":
        spec.intent = text;
        break;
      case "requirements":
        spec.requirementsMarkdown = file?.text;
        spec.requirements = requirementText(text);
        break;
      case "design":
        spec.designMarkdown = file?.text;
        spec.design = text.trim()
          ? { summary: text.trim().slice(0, SPEC_LIMITS.designSummary), sections: [] }
          : null;
        break;
      case "plan":
        spec.plan = null;
        spec.planMarkdown = file?.text;
        break;
    }
  }
  return changed ? previous : undefined;
}

export function saveDocuments(store: PluginStore, project: string, before: Spec, spec: Spec) {
  const row = store.get(
    "SELECT hashes FROM code60_capabilities WHERE project_path=? AND id=?",
    project,
    spec.id,
  );
  if (!row) return;
  const previous = JSON.parse(String(row.hashes)) as Hashes;
  const root = folderFor(store, project, spec.id);
  if (readDocuments(store, project, before))
    throw new Error("The files changed. Review the current spec before saving.");
  const current = { ...previous };
  for (const step of SPEC_STEPS) {
    if (JSON.stringify(before[step]) === JSON.stringify(spec[step])) continue;
    const text = render(spec, step);
    if (text === null) continue;
    readable(text);
    if (step === "requirements") spec.requirementsMarkdown = text;
    if (step === "design") spec.designMarkdown = text;
    writeCapabilityText(root, documentName(step), text, previous[step]);
    current[step] = textDigest(text);
  }
  return current;
}
export function recordDocuments(
  store: PluginStore,
  project: string,
  spec: Spec,
  digests: Hashes | undefined,
) {
  if (digests)
    store.run(
      "UPDATE code60_capabilities SET hashes=? WHERE project_path=? AND id=?",
      JSON.stringify(digests),
      project,
      spec.id,
    );
  if (specStepsApproved(spec.steps) && spec.steps.requirements.approvedRevision === spec.revision) {
    store.run(
      "INSERT INTO code60_approved_outcomes(project_path,id,revision,body) VALUES(?,?,?,?)",
      project,
      spec.id,
      spec.revision,
      JSON.stringify(spec),
    );
  }
}
