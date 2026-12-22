import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import {
  projectRequirements,
  renderRequirements,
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

// Scan keys independently. Consuming an entire assignment here would skip
// subsequent credentials in compact objects or on the same line.
const field =
  /(?:^|(?<=[\s{,;.]))["']?(?:password|api[_-]?key|access[_-]?token)["']?\s*([:=])(?!=|>)[ \t]*/gim;
const initializer = /^[a-zA-Z_$][\w$.[\]<>|?]*[ \t]*=(?!=|>)[ \t]*(?=\S)/;
const identifier = /^[a-zA-Z_$][\w$]*(?:\??\.[a-zA-Z_$][\w$]*)*$/;

/** Names of types, which follow a field in schemas, interfaces and table definitions. */
const typeName =
  /^(?:string|str|text|varchar|nvarchar|char|citext|bytes|blob|int|integer|number|bool|boolean|uuid|any|unknown|secretstr)$/i;
/** Words that say a field is unset or how a form treats it, never its value. */
const keyword = /^(?:required|optional|true|false|null|none|nil|undefined)$/i;

/**
 * Text that stands where a value will go: a mask, a `<placeholder>`, "your-key", or a reference
 * the shell or a template fills in (`$NAME`, `${NAME}`, `$(command)`, `%NAME%`, `{{name}}`).
 */
function standIn(value: string) {
  return (
    /^([*x\u2022.\u00b7_-])\1+$/i.test(value) ||
    /^<[^<>]*>/.test(value) ||
    /^your[-_ a-z]/i.test(value) ||
    /^(?:\$\{[^}]*\}|\$\([^)]*\)|\$[A-Z_][A-Z0-9_]*\b|%[A-Z_][A-Z0-9_]*%|\{\{[^}]*\}\})/.test(value)
  );
}

// A field name alone is no evidence: it also introduces types, labels, prose and code. Look for
// evidence of a secret in the value itself rather than trying to enumerate safe documents.
function credentialValue(rest: string, equals: boolean, prefix: string) {
  // A type annotation or destructuring alias may precede a default value.
  const typed = !equals && initializer.exec(rest);
  const value = (typed ? rest.slice(typed[0].length) : rest).trimStart();
  const quote = value[0];
  if (quote === '"' || quote === "'" || quote === "`") {
    // A quoted literal is a value unless it is empty, a type name or a stand-in for one.
    const line = value.slice(1, /[\r\n]/.exec(value)?.index ?? value.length);
    const end = line.indexOf(quote);
    const inner = end < 0 ? line : line.slice(0, end);
    return !(inner === "" || typeName.test(inner) || keyword.test(inner) || standIn(inner));
  }
  const token = /^[^\s,;}\]]+/.exec(value)?.[0];
  if (!token || token.startsWith("{") || token.startsWith("[")) return false;
  if (keyword.test(token) || standIn(value)) return false;

  // In code, bare names, member references and calls are expressions. Don't
  // interpret opaque dotted tokens in configuration as source references.
  const declaration = /\b(?:const|let|var|val|final|return)[ \t]+$/.test(prefix);
  const property = /\{(?:[^{}]*,)?\s*$/.test(prefix);
  const member = /[\w$]\.[ \t]*$/.test(prefix);
  const source = declaration || (property && /^\s*[,;}]/.test(value.slice(token.length)));
  if (
    identifier.test(token) &&
    (source ||
      token.startsWith("process.env.") ||
      ((property || member) && token.includes(".")) ||
      (member && /^[a-zA-Z]+$/.test(token) && value[token.length] === ";"))
  )
    return false;
  // A lookup such as request.form["password"] or os.environ["API_KEY"] reads the value elsewhere.
  if (/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*\[/.test(token)) return false;
  const call = token.indexOf("(");
  if (call > 0 && identifier.test(token.slice(0, call))) {
    const name = token.slice(0, call);
    const close = value.indexOf(")", call);
    const args = value.slice(call + 1, close < 0 ? value.length : close);
    // A call with no argument, or with names or text as arguments, is code. One with only
    // digits, such as MyPass(2026), may be a value, unless it is a sized type like varchar(255).
    if (
      args.trim() === "" ||
      /[a-zA-Z"'`]/.test(args) ||
      typeName.test(name) ||
      property ||
      declaration ||
      name.includes(".")
    )
      return false;
  }

  // As in the original settings-file policy, an unquoted '=' assignment
  // supplies a value even when it contains only letters.
  if (equals || typed) return true;
  if (/^\d+(?:[-–]\d+)?[ \t]+\p{L}/u.test(value)) return false;
  // After a colon, plain words are a label, a type or prose ("password: bcrypt", "Password:
  // minimum twelve characters"). Only a token shaped like a secret counts.
  return /\d|[@#$%^&*+=/\\|~]|\w[_.-]\w|\w![\w!]|^[a-zA-Z]{20,}$/.test(token);
}

export function readable(text: string) {
  const message = "Remove credentials before sharing this file.";
  if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i.test(text)) throw new Error(message);
  for (const match of text.matchAll(field)) {
    const prefix = text.slice(Math.max(0, match.index - 80), match.index);
    const rest = text.slice(match.index + match[0].length);
    if (credentialValue(rest, match[1] === "=", prefix)) throw new Error(message);
  }
}

const CAPABILITY_FOLDER_FORMAT = 2;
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
    store.onRollback,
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
      return renderRequirements(spec.requirements);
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
// Keep structured boundaries with the digest they describe. The body itself
// lives only in requirements.md until an approval captures the outcome.
type Hashes = Record<SpecStep, string | null> & {
  structure?: (Omit<SpecRequirement, "text"> & { start: number; end: number })[];
};

function rememberStructure(hashes: Hashes, spec: Spec) {
  const markdown = renderRequirements(spec.requirements);
  if (hashes.requirements === textDigest(markdown)) {
    let offset = 0;
    hashes.structure = spec.requirements.map((item) => {
      const { text, ...fields } = item;
      const end = offset + renderRequirements([item]).length;
      offset = end + "\n\n".length;
      return { ...fields, start: end - text.length, end };
    });
  } else delete hashes.structure;
}

function loadRequirements(text: string, structure: Hashes["structure"]) {
  if (!structure) return projectRequirements(text);
  const items = structure.map(({ start, end, ...fields }) => ({
    ...fields,
    text: text.slice(start, end),
  }));
  if (renderRequirements(items) !== text)
    throw new Error("The saved requirement boundaries do not match requirements.md.");
  return items;
}

function hashes(root: string): Hashes {
  return Object.fromEntries(
    SPEC_STEPS.map((step) => [step, readCapabilityText(root, documentName(step))?.digest ?? null]),
  ) as Record<SpecStep, string | null>;
}

export function createDocuments(
  store: PluginStore,
  project: string,
  spec: Spec,
  attachmentsOnly = false,
) {
  if (!store.capabilityRoot) return;
  const folder = label(spec.title) + " " + spec.id;
  const root = capabilityDirectory(
    projectDirectory(store, project, true),
    folder,
    true,
    store.onRollback,
  );
  // Pre-folder specs retain their structured documents in SQLite. Only create their attachment directory.
  if (!attachmentsOnly)
    for (const step of SPEC_STEPS) {
      const text = render(spec, step);
      if (text !== null) {
        readable(text);
        writeCapabilityText(root, documentName(step), text, null, store.onRollback);
      }
    }
  const digests = attachmentsOnly ? undefined : hashes(root);
  if (digests) rememberStructure(digests, spec);
  store.run(
    "INSERT INTO code60_capabilities(project_path,id,folder,layout,hashes) VALUES(?,?,?,?,?)",
    project,
    spec.id,
    folder,
    CAPABILITY_FOLDER_FORMAT,
    JSON.stringify(digests ?? {}),
  );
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
        if (edited) delete previous.structure;
        spec.requirements = loadRequirements(text, previous.structure);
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
    writeCapabilityText(root, documentName(step), text, previous[step], store.onRollback);
    current[step] = textDigest(text);
    if (step === "requirements") rememberStructure(current, spec);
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
