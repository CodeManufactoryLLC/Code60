import { SPEC_LIMITS, type SpecRequirement } from "./plugins/specs.js";

// Budgets count UTF-16 units, but each fragment travels independently as UTF-8.
export function safeEnd(text: string, limit: number): number {
  const previous = text.charCodeAt(limit - 1);
  const next = text.charCodeAt(limit);
  const splitsPair = previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return splitsPair || (previous === 13 && next === 10) ? limit - 1 : limit;
}

// Heading examples inside Markdown code fences are literal requirement text.
function* sourceParts(text: string) {
  let start = 0;
  let fence = "";
  for (const line of text.matchAll(
    /^([ ]{0,3}(?:`{3,}|~{3,}))([^\r\n]*)|^## [a-zA-Z][a-zA-Z0-9.-]* — .+$/gm,
  )) {
    if (line[1]) {
      const marker = line[1].trim();
      if (fence) {
        if (marker.startsWith(fence) && !line[2]?.trim()) fence = "";
      } else if (!marker.startsWith("`") || !line[2]?.includes("`")) fence = marker;
    } else if (!fence) {
      if (line.index > start) yield text.slice(start, line.index);
      start = line.index;
    }
  }
  yield text.slice(start);
}

// Parse metadata once per section. Keep source spans independent of the size
// limits used to project Markdown into structured editor records.
function* sections(text: string) {
  // External editors can use arbitrary Markdown. Generated headings are optional.
  for (const part of sourceParts(text)) {
    const match = /^## ([a-zA-Z][a-zA-Z0-9.-]*) — ([^\r\n]+)(?:\r\n?|\n)/.exec(part);
    // Skip blank lines only. Indentation on a nonblank line belongs to the
    // author's Markdown and must never turn code into a state declaration.
    let body = match ? part.slice(match[0].length).replace(/^(?:[ \t]*(?:\r\n?|\n))+/, "") : part;
    function metadata(pattern: RegExp) {
      if (!match) return undefined;
      const line = /^([^\r\n]+)(?:\r\n?|\n)/.exec(body);
      if (!line?.[1]) return undefined;
      const value = pattern.exec(line[1]);
      if (!value) return undefined;
      const rest = body.slice(line[0].length);
      const blank = /^[ \t]*(?:\r\n?|\n)/.exec(rest);
      if (!blank) return undefined;
      body = rest.slice(blank[0].length);
      return value;
    }
    const section = metadata(/^Section: (.+)$/);
    const state = metadata(/^State: (active|draft|retired)$/);
    const deps = metadata(/^Depends on:(?: ([a-zA-Z0-9., -]+))?$/);
    body = body.trimEnd() || part.trim();
    yield {
      part,
      match,
      section,
      state: state?.[1] as SpecRequirement["state"],
      deps,
      body,
    };
  }
}

function requirementPrefix(r: SpecRequirement) {
  return (
    [
      "## " + r.id + " — " + r.title,
      "Section: " + r.section,
      // Fill an optional metadata slot if the body could otherwise occupy it.
      r.state || r.text.startsWith("State:") ? "State: " + (r.state ?? "active") : "",
      r.dependsOn?.length
        ? "Depends on: " + r.dependsOn.join(", ")
        : r.text.startsWith("Depends on:")
          ? "Depends on:"
          : "",
    ]
      .filter(Boolean)
      .join("\n\n") + "\n\n"
  );
}

export function renderRequirements(items: readonly SpecRequirement[]) {
  return items.map((item) => requirementPrefix(item) + item.text).join("\n\n");
}

export function activeRequirementsMarkdown(
  text: string,
  items: readonly SpecRequirement[],
): string {
  // A structured body can itself contain headings, metadata or an open fence.
  // Only use its approved boundaries when they reproduce the entire document.
  if (renderRequirements(items) === text)
    return items
      .map((item, index) =>
        item.state === "retired"
          ? ""
          : requirementPrefix(item) + item.text + (index + 1 < items.length ? "\n\n" : ""),
      )
      .join("");

  return Array.from(sections(text), ({ part, state }) => (state === "retired" ? "" : part)).join(
    "",
  );
}

function label(value: string | undefined, limit: number) {
  const text = value?.trim() ?? "";
  return text.slice(0, safeEnd(text, limit)).trimEnd();
}

export function projectRequirements(text: string): SpecRequirement[] {
  const items: SpecRequirement[] = [];
  for (const { match, section, state, deps, body: source } of sections(text)) {
    let body = source;
    while (body) {
      const index = items.length + 1;
      if (index > SPEC_LIMITS.requirements)
        throw new Error("Requirements exceed the supported size. Edit requirements.md.");
      const count = safeEnd(body, SPEC_LIMITS.requirementText);
      const id = match?.[1];
      const chunk = body.slice(0, count);
      if (!chunk.trim()) {
        body = body.trimStart();
        continue;
      }
      items.push({
        id:
          id &&
          /^[A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*$/.test(id) &&
          id.length <= 32 &&
          !items.some((i) => i.id === id)
            ? id
            : "Requirement-" + index,
        title: label(match?.[2], SPEC_LIMITS.requirementTitle) || "Requirement " + index,
        section: label(section?.[1], SPEC_LIMITS.section) || "Requirements",
        text: chunk,
        ...(state ? { state } : {}),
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
      body = body.slice(count);
    }
  }
  return items;
}
