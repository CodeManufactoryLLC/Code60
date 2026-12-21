import { z } from "zod";

z.config({ jitless: true });
const id = z.uuid();
const path = z.string().max(1024);
const text = z.string().max(524288);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const file = { specId: id, path: path.min(1) };
export const capabilityFileActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), specId: id, path }),
  z.strictObject({
    action: z.literal("search"),
    query: z.string().min(1).max(255),
    page: z.int().nonnegative().optional(),
  }),
  z.strictObject({ action: z.literal("read"), ...file, page: z.int().nonnegative().optional() }),
  z.strictObject({ action: z.literal("history"), ...file }),
  z.strictObject({ action: z.literal("folder"), ...file }),
  z.strictObject({ action: z.literal("write"), ...file, text, expected: digest.nullable() }),
  z.strictObject({
    action: z.literal("move"),
    ...file,
    to: path.min(1),
    destination: id,
    expected: digest,
  }),
]);
export type CapabilityFileAction = z.infer<typeof capabilityFileActionSchema>;
export const capabilityFilesResultSchema = z.strictObject({
  label: z.string(),
  incomplete: z.boolean().optional(),
  nextPage: z.int().positive().optional(),
  entries: z.array(
    z.strictObject({
      ...file,
      capability: z.string(),
      ownerRef: z.union([z.string().regex(/^[a-f0-9]{8}$/i), id]).optional(),
      modified: z.string(),
      directory: z.boolean(),
      excerpt: z.string().optional(),
    }),
  ),
  file: z
    .strictObject({
      text: z.string().max(524289),
      digest,
      modified: z.string(),
      nextPage: z.int().positive().optional(),
    })
    .optional(),
  history: z.array(z.strictObject({ author: z.string(), at: z.string(), text })).optional(),
});
export type CapabilityFilesResult = z.infer<typeof capabilityFilesResultSchema>;

type CapabilityOwner = {
  specId: string;
  capability: string;
  ownerRef?: string | undefined;
};

export const capabilityOwnerLabel = ({
  capability,
  ownerRef,
}: Pick<CapabilityOwner, "capability" | "ownerRef">) =>
  ownerRef ? capability + " (" + ownerRef + ")" : capability;

/** Allocate labels project-wide before filtering. A generated label can be a
 * literal title, even repeatedly. A suffix always makes a title longer, so
 * processing shortest titles first resolves every such chain in one pass. */
export function capabilityOwnerRefs(owners: Iterable<CapabilityOwner>) {
  const groups = new Map<string, Set<string>>();
  const refs = new Map<string, string>();
  for (const { specId, capability, ownerRef } of owners) {
    const title = capability.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
    const ids = groups.get(title) ?? new Set<string>();
    ids.add(specId);
    groups.set(title, ids);
    // A page may contain only one of several same-title capabilities.
    if (ownerRef) refs.set(specId, ownerRef);
  }
  const allocated = new Set<string>();
  for (const [title, ids] of [...groups].sort(([a], [b]) => a.length - b.length)) {
    const prefixes = new Set(Array.from(ids, (id) => id.slice(0, 8)));
    for (const id of ids) {
      if (prefixes.size < ids.size) refs.set(id, id);
      else if (!refs.has(id) && (ids.size > 1 || allocated.has(title)))
        refs.set(id, id.slice(0, 8));
      const ownerRef = refs.get(id);
      if (ownerRef) allocated.add(capabilityOwnerLabel({ capability: title, ownerRef }));
    }
  }
  return refs;
}
