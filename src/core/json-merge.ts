/**
 * Three-way merge of JSON documents by structure rather than by line. Git's line merge refuses
 * changes on neighbouring lines, so two edits to different entries of one generated JSON file
 * (an index with a size and date per entry) collide although they touch different values. This
 * merges key by key, and array entries by a shared `id` or `path`, and still refuses whenever
 * both sides changed the same value differently.
 */
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const MISSING = Symbol("missing");
type Value = Json | typeof MISSING;

const IDENTITY_KEYS = ["id", "path"] as const;
/** Larger documents are left to the line merge's answer. */
const MAX_TEXT = 8 * 1024 * 1024;

const isObject = (value: Value): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function equal(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, index) => equal(item, b[index] as Json));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && equal(a[key] as Json, b[key] as Json))
    );
  }
  return false;
}

const field = (value: { [key: string]: Json }, key: string): Value =>
  Object.hasOwn(value, key) ? (value[key] as Json) : MISSING;

/** The key every entry of every array is uniquely identified by, if there is one. */
function identity(arrays: Json[][]): string | undefined {
  return IDENTITY_KEYS.find((key) =>
    arrays.every((items) => {
      const seen = new Set<string>();
      return items.every((item) => {
        const id = isObject(item) ? item[key] : undefined;
        if (typeof id !== "string" || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    }),
  );
}

function mergeObjects(
  base: { [key: string]: Json },
  current: { [key: string]: Json },
  proposed: { [key: string]: Json },
): Value | undefined {
  const keys = [...Object.keys(current)];
  for (const key of Object.keys(proposed)) if (!Object.hasOwn(current, key)) keys.push(key);
  const entries: [string, Json][] = [];
  for (const key of keys) {
    const merged = merge(field(base, key), field(current, key), field(proposed, key));
    if (merged === undefined) return undefined;
    if (merged !== MISSING) entries.push([key, merged]);
  }
  // fromEntries defines own properties, so a "__proto__" key stays data.
  return Object.fromEntries(entries);
}

function mergeArrays(base: Json[], current: Json[], proposed: Json[]): Value | undefined {
  const key = identity([base, current, proposed]);
  if (!key) return undefined;
  const byId = (items: Json[]) =>
    new Map(items.map((item) => [(item as { [key: string]: string })[key] as string, item]));
  const [before, now, next] = [byId(base), byId(current), byId(proposed)];
  // Current order first; an entry only the proposal added follows its predecessor there.
  const order = [...now.keys()];
  let after: string | undefined;
  for (const id of next.keys()) {
    if (!now.has(id)) order.splice(after === undefined ? 0 : order.indexOf(after) + 1, 0, id);
    after = id;
  }
  // Entries the current side removed still merge, so a removal against an edit conflicts.
  for (const id of before.keys()) if (!order.includes(id)) order.push(id);
  const merged: Json[] = [];
  for (const id of order) {
    const value = merge(before.get(id) ?? MISSING, now.get(id) ?? MISSING, next.get(id) ?? MISSING);
    if (value === undefined) return undefined;
    if (value !== MISSING) merged.push(value);
  }
  return merged;
}

/** `undefined` means a conflict; `MISSING` means the merged result removes the value. */
function merge(base: Value, current: Value, proposed: Value): Value | undefined {
  if (equal(current, proposed)) return current;
  if (equal(base, current)) return proposed;
  if (equal(base, proposed)) return current;
  if (isObject(current) && isObject(proposed) && (base === MISSING || isObject(base)))
    return mergeObjects(base === MISSING ? {} : base, current, proposed);
  if (Array.isArray(current) && Array.isArray(proposed) && Array.isArray(base))
    return mergeArrays(base, current, proposed);
  return undefined;
}

/** How a document is written: indentation and final newline, if `JSON.stringify` reproduces it. */
function layout(text: string): { indent: string; newline: string } | undefined {
  const indent = /^[[{]\r?\n([ \t]+)/.exec(text)?.[1] ?? "";
  const newline = text.endsWith("\n") ? "\n" : "";
  try {
    return JSON.stringify(JSON.parse(text), null, indent) + newline === text
      ? { indent, newline }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Merges three versions of one JSON document, or returns `undefined` when they conflict, do not
 * parse, or are not all written the way `JSON.stringify` writes them (so merging never reformats).
 */
export function mergeJsonText(base: string, current: string, proposed: string): string | undefined {
  if ([base, current, proposed].some((text) => text.length > MAX_TEXT)) return undefined;
  const format = layout(current);
  const proposedFormat = layout(proposed);
  if (
    !format ||
    !proposedFormat ||
    format.indent !== proposedFormat.indent ||
    format.newline !== proposedFormat.newline
  )
    return undefined;
  let original: Json;
  try {
    original = JSON.parse(base) as Json;
  } catch {
    return undefined;
  }
  const merged = merge(original, JSON.parse(current) as Json, JSON.parse(proposed) as Json);
  if (merged === undefined || merged === MISSING) return undefined;
  return JSON.stringify(merged, null, format.indent) + format.newline;
}
