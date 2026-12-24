import { z } from "zod";

export const AGENT_HANDLE_ADJECTIVES = [
  "ardent",
  "astute",
  "balanced",
  "bold",
  "brave",
  "bright",
  "calm",
  "candid",
  "careful",
  "centered",
  "civil",
  "clever",
  "composed",
  "cool",
  "cordial",
  "curious",
  "daring",
  "devoted",
  "diligent",
  "direct",
  "driven",
  "eager",
  "earnest",
  "fair",
  "faithful",
  "fearless",
  "firm",
  "focused",
  "frank",
  "gallant",
  "gentle",
  "graceful",
  "gritty",
  "grounded",
  "hardy",
  "honest",
  "humble",
  "intent",
  "keen",
  "loyal",
  "lucid",
  "mellow",
  "mild",
  "mindful",
  "modest",
  "noble",
  "patient",
  "placid",
  "plucky",
  "poised",
  "precise",
  "resolute",
  "savvy",
  "serene",
  "sincere",
  "spirited",
  "stalwart",
  "sturdy",
  "thorough",
  "tranquil",
  "valiant",
  "watchful",
  "wise",
  "worthy",
] as const;

export const AGENT_HANDLE_ANIMALS = [
  "bird",
  "butterfly",
  "crab",
  "crane",
  "dog",
  "dragonfly",
  "elephant",
  "fox",
  "frog",
  "horse",
  "penguin",
  "pig",
  "polar-bear",
  "rabbit",
  "squirrel",
  "swan",
  "unicorn",
] as const;

/** Distinct 64-adjective pool for custom assistant handles (disjoint from `AGENT_HANDLE_ADJECTIVES`). */
export const ASSISTANT_HANDLE_ADJECTIVES = [
  "agile",
  "airy",
  "alert",
  "alpine",
  "apt",
  "artful",
  "astral",
  "avid",
  "breezy",
  "brisk",
  "buoyant",
  "cheery",
  "clean",
  "clear",
  "cosmic",
  "crafty",
  "crisp",
  "deft",
  "even",
  "exact",
  "fine",
  "fleet",
  "fluent",
  "fond",
  "fresh",
  "friendly",
  "genial",
  "glad",
  "gleeful",
  "grand",
  "hale",
  "handy",
  "happy",
  "hearty",
  "jaunty",
  "jolly",
  "jovial",
  "kind",
  "lively",
  "lucky",
  "lunar",
  "merry",
  "neat",
  "nimble",
  "peppy",
  "perky",
  "pure",
  "quick",
  "radiant",
  "ready",
  "sharp",
  "sleek",
  "smart",
  "smooth",
  "snappy",
  "solar",
  "solid",
  "spry",
  "steady",
  "stellar",
  "sunny",
  "swift",
  "tidy",
  "vivid",
] as const;

export const ASSISTANT_HANDLE_SHAPES = [
  "crown",
  "flower",
  "heart",
  "ninja-star",
  "paper-boat",
  "paper-plane",
  "pinwheel",
  "sun",
] as const;

export const AGENT_HANDLE_COLORS = [
  "red",
  "pink",
  "orange",
  "yellow",
  "brown",
  "green",
  "blue",
  "purple",
  "gray",
] as const;

export type AgentHandleAdjective = (typeof AGENT_HANDLE_ADJECTIVES)[number];
export type AgentHandleAnimal = (typeof AGENT_HANDLE_ANIMALS)[number];
export type AssistantHandleAdjective = (typeof ASSISTANT_HANDLE_ADJECTIVES)[number];
export type AssistantHandleShape = (typeof ASSISTANT_HANDLE_SHAPES)[number];
export type AgentHandleColor = (typeof AGENT_HANDLE_COLORS)[number];

export const agentHandleAnimalSchema = z.enum(AGENT_HANDLE_ANIMALS);
export const assistantHandleShapeSchema = z.enum(ASSISTANT_HANDLE_SHAPES);
export const agentHandleColorSchema = z.enum(AGENT_HANDLE_COLORS);

const HANDLE_NAME_PATTERN = /^[a-z]+-[a-z]+(?:-[a-z]+)?(?:-(?:[2-9]|[1-9]\d+))?$/;

export const agentHandleSchema = z.strictObject({
  name: z.string().regex(HANDLE_NAME_PATTERN, "Invalid agent handle name"),
  animal: agentHandleAnimalSchema,
  color: agentHandleColorSchema,
});

export const assistantHandleSchema = z.strictObject({
  name: z.string().regex(HANDLE_NAME_PATTERN, "Invalid assistant handle name"),
  shape: assistantHandleShapeSchema,
  color: agentHandleColorSchema,
});

export type AgentHandle = z.infer<typeof agentHandleSchema>;
export type AssistantHandle = z.infer<typeof assistantHandleSchema>;

export const AGENT_HANDLE_COMBO_COUNT =
  AGENT_HANDLE_ADJECTIVES.length * AGENT_HANDLE_ANIMALS.length * AGENT_HANDLE_COLORS.length;

export const ASSISTANT_HANDLE_COMBO_COUNT =
  ASSISTANT_HANDLE_ADJECTIVES.length * ASSISTANT_HANDLE_SHAPES.length * AGENT_HANDLE_COLORS.length;

function comboKey(adjective: string, noun: string, color: AgentHandleColor): string {
  return `${adjective}:${noun}:${color}`;
}

function parseHandleParts(
  name: string,
  noun: string,
): {
  adjective: string;
  suffix: number;
} | null {
  const prefix = `-${noun}`;
  const nounIdx = name.indexOf(prefix);
  if (nounIdx <= 0) return null;
  const adjective = name.slice(0, nounIdx);
  const rest = name.slice(nounIdx + prefix.length);
  if (rest === "") return { adjective, suffix: 1 };
  const match = /^-([2-9]|[1-9]\d+)$/.exec(rest);
  if (!match) return null;
  return { adjective, suffix: Number(match[1]) };
}

function pickIndex(length: number, random: () => number): number {
  const raw = random();
  const clamped = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.999999999999) : 0;
  return Math.floor(clamped * length);
}

function generateHandleFromPool<A extends string, N extends string>(
  adjectives: readonly A[],
  nouns: readonly N[],
  used: Iterable<{ name: string; noun: N; color: AgentHandleColor }>,
  random: () => number,
): { name: string; noun: N; color: AgentHandleColor } {
  const totalCombos = adjectives.length * nouns.length * AGENT_HANDLE_COLORS.length;
  const comboCounts = new Map<string, number>();
  const comboMaxSuffix = new Map<string, number>();

  for (const handle of used) {
    const parsed = parseHandleParts(handle.name, handle.noun);
    if (!parsed) continue;
    const key = comboKey(parsed.adjective, handle.noun, handle.color);
    comboCounts.set(key, (comboCounts.get(key) ?? 0) + 1);
    const prevMax = comboMaxSuffix.get(key) ?? 0;
    if (parsed.suffix > prevMax) comboMaxSuffix.set(key, parsed.suffix);
  }

  // Fast path: sample randomly while unused combinations remain.
  if (comboCounts.size < totalCombos) {
    const maxAttempts = 32;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const adjective = adjectives[pickIndex(adjectives.length, random)];
      const noun = nouns[pickIndex(nouns.length, random)];
      const color = AGENT_HANDLE_COLORS[pickIndex(AGENT_HANDLE_COLORS.length, random)];
      if (adjective && noun && color && !comboCounts.has(comboKey(adjective, noun, color))) {
        return { name: `${adjective}-${noun}`, noun, color };
      }
    }

    // Dense table fallback: enumerate all remaining unused combinations.
    const unused: Array<{ adjective: A; noun: N; color: AgentHandleColor }> = [];
    for (const adjective of adjectives) {
      for (const noun of nouns) {
        for (const color of AGENT_HANDLE_COLORS) {
          if (!comboCounts.has(comboKey(adjective, noun, color))) {
            unused.push({ adjective, noun, color });
          }
        }
      }
    }
    const chosen = unused[pickIndex(unused.length, random)];
    if (chosen) {
      return {
        name: `${chosen.adjective}-${chosen.noun}`,
        noun: chosen.noun,
        color: chosen.color,
      };
    }
  }

  // Exhaustion path: every (adjective, noun, color) combination is used at least once.
  let minCount = Number.POSITIVE_INFINITY;
  for (const adjective of adjectives) {
    for (const noun of nouns) {
      for (const color of AGENT_HANDLE_COLORS) {
        const count = comboCounts.get(comboKey(adjective, noun, color)) ?? 0;
        if (count < minCount) minCount = count;
      }
    }
  }

  const candidates: Array<{
    adjective: A;
    noun: N;
    color: AgentHandleColor;
    nextSuffix: number;
  }> = [];
  for (const adjective of adjectives) {
    for (const noun of nouns) {
      for (const color of AGENT_HANDLE_COLORS) {
        const key = comboKey(adjective, noun, color);
        if ((comboCounts.get(key) ?? 0) === minCount) {
          const nextSuffix = Math.max(2, (comboMaxSuffix.get(key) ?? 1) + 1);
          candidates.push({ adjective, noun, color, nextSuffix });
        }
      }
    }
  }

  const chosen = candidates[pickIndex(candidates.length, random)] ?? {
    adjective: adjectives[0] as A,
    noun: nouns[0] as N,
    color: AGENT_HANDLE_COLORS[0],
    nextSuffix: 2,
  };
  return {
    name: `${chosen.adjective}-${chosen.noun}-${chosen.nextSuffix}`,
    noun: chosen.noun,
    color: chosen.color,
  };
}

/**
 * Generates a random `(adjective, animal, color)` handle from unused combinations.
 * When every combination is already in use, selects from the least-used combinations
 * and appends a numeric suffix starting at `2` (e.g. `humble-dragonfly-2`).
 */
export function generateAgentHandle(
  used: Iterable<AgentHandle>,
  random: () => number = Math.random,
): AgentHandle {
  const mapped = Array.from(used, (entry) => ({
    name: entry.name,
    noun: entry.animal,
    color: entry.color,
  }));
  const generated = generateHandleFromPool(
    AGENT_HANDLE_ADJECTIVES,
    AGENT_HANDLE_ANIMALS,
    mapped,
    random,
  );
  return { name: generated.name, animal: generated.noun, color: generated.color };
}

/**
 * Generates a random `(adjective, shape, color)` handle for custom assistants from unused
 * non-animal origami shape combinations, appending `-2`, `-3`, etc. upon exhaustion.
 */
export function generateAssistantHandle(
  used: Iterable<AssistantHandle>,
  random: () => number = Math.random,
): AssistantHandle {
  const mapped = Array.from(used, (entry) => ({
    name: entry.name,
    noun: entry.shape,
    color: entry.color,
  }));
  const generated = generateHandleFromPool(
    ASSISTANT_HANDLE_ADJECTIVES,
    ASSISTANT_HANDLE_SHAPES,
    mapped,
    random,
  );
  return { name: generated.name, shape: generated.noun, color: generated.color };
}
