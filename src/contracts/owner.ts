import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * Owner addresses: the one way Code60 names who owns a spec, workflow or worker (REQ-1.1).
 *
 * - `relay`: Relay.
 * - `assistant:<id>`: a Custom Assistant.
 * - `chat:<runId>`: the chat run that started the work.
 * - `spec:<specId>`: that spec's Work Owner.
 *
 * The person is never an address. A `null` holder means the person, so nothing can be recorded as
 * owned by the person and then sent somewhere else by mistake.
 */
/** The id after `assistant:` or `chat:`, as pattern source; the mailbox addresses share it. */
export const OWNER_ID_PATTERN = "[A-Za-z0-9][A-Za-z0-9._-]{0,127}";
/** The spec id after `spec:`, as pattern source. */
export const OWNER_UUID_PATTERN =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const ID = OWNER_ID_PATTERN;
const UUID = OWNER_UUID_PATTERN;
const OWNER_PATTERN = new RegExp(`^(?:relay|assistant:${ID}|chat:${ID}|spec:${UUID})$`);

export type OwnerAddress = "relay" | `assistant:${string}` | `chat:${string}` | `spec:${string}`;

export const ownerAddressSchema = z.custom<OwnerAddress>(
  (value) => typeof value === "string" && value.length <= 140 && OWNER_PATTERN.test(value),
  { message: "Owner must be relay, assistant:<id>, chat:<runId> or spec:<specId>" },
);

/** Whether a text is an owner address. */
export function isOwnerAddress(value: string): value is OwnerAddress {
  return ownerAddressSchema.safeParse(value, { jitless: true }).success;
}

export type ParsedOwner =
  | { kind: "relay" }
  | { kind: "assistant"; id: string }
  | { kind: "chat"; runId: string }
  | { kind: "spec"; specId: string };

export type OwnerKind = ParsedOwner["kind"];

/** Splits an address into its kind and id. Throws on anything that is not an owner address. */
export function parseOwner(address: string): ParsedOwner {
  const valid = ownerAddressSchema.safeParse(address, { jitless: true });
  if (!valid.success) throw new Error(valid.error.issues[0]?.message ?? "Invalid owner address");
  if (address === "relay") return { kind: "relay" };
  const colon = address.indexOf(":");
  const kind = address.slice(0, colon);
  const id = address.slice(colon + 1);
  if (kind === "assistant") return { kind, id };
  if (kind === "chat") return { kind, runId: id };
  return { kind: "spec", specId: id };
}

/** Builds the address for a parsed owner. Throws when the id does not fit the address form. */
export function formatOwner(owner: ParsedOwner): OwnerAddress {
  const text =
    owner.kind === "relay"
      ? "relay"
      : owner.kind === "assistant"
        ? `assistant:${owner.id}`
        : owner.kind === "chat"
          ? `chat:${owner.runId}`
          : `spec:${owner.specId}`;
  const valid = ownerAddressSchema.safeParse(text, { jitless: true });
  if (!valid.success) throw new Error(valid.error.issues[0]?.message ?? "Invalid owner address");
  return valid.data;
}

/**
 * The owner's owner (REQ-4.2): Relay owns every spec's Work Owner; the person comes after Relay,
 * a Custom Assistant and a chat. `null` means the person.
 */
export function nextStep(address: OwnerAddress): OwnerAddress | null {
  return parseOwner(address).kind === "spec" ? formatOwner({ kind: "relay" }) : null;
}
