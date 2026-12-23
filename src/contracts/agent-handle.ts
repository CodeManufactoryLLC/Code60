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
export type AgentHandleColor = (typeof AGENT_HANDLE_COLORS)[number];

export const agentHandleAnimalSchema = z.enum(AGENT_HANDLE_ANIMALS);
export const agentHandleColorSchema = z.enum(AGENT_HANDLE_COLORS);

const HANDLE_NAME_PATTERN = /^[a-z]+-[a-z]+(?:-[a-z]+)?(?:-(?:[2-9]|[1-9]\d+))?$/;

export const agentHandleSchema = z.strictObject({
  name: z.string().regex(HANDLE_NAME_PATTERN, "Invalid agent handle name"),
  animal: agentHandleAnimalSchema,
  color: agentHandleColorSchema,
});

export type AgentHandle = z.infer<typeof agentHandleSchema>;

export const AGENT_HANDLE_COMBO_COUNT =
  AGENT_HANDLE_ADJECTIVES.length * AGENT_HANDLE_ANIMALS.length * AGENT_HANDLE_COLORS.length;

function comboKey(adjective: string, animal: AgentHandleAnimal, color: AgentHandleColor): string {
  return `${adjective}:${animal}:${color}`;
}

function parseHandleParts(handle: AgentHandle): {
  adjective: string;
  suffix: number;
} | null {
  const prefix = `-${handle.animal}`;
  const animalIdx = handle.name.indexOf(prefix);
  if (animalIdx <= 0) return null;
  const adjective = handle.name.slice(0, animalIdx);
  const rest = handle.name.slice(animalIdx + prefix.length);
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

/**
 * Generates a random `(adjective, animal, color)` handle from unused combinations.
 * When every combination is already in use, selects from the least-used combinations
 * and appends a numeric suffix starting at `2` (e.g. `humble-dragonfly-2`).
 */
export function generateAgentHandle(
  used: Iterable<AgentHandle>,
  random: () => number = Math.random,
): AgentHandle {
  const comboCounts = new Map<string, number>();
  const comboMaxSuffix = new Map<string, number>();

  for (const handle of used) {
    const parsed = parseHandleParts(handle);
    if (!parsed) continue;
    const key = comboKey(parsed.adjective, handle.animal, handle.color);
    comboCounts.set(key, (comboCounts.get(key) ?? 0) + 1);
    const prevMax = comboMaxSuffix.get(key) ?? 0;
    if (parsed.suffix > prevMax) comboMaxSuffix.set(key, parsed.suffix);
  }

  // Fast path: sample randomly while unused combinations remain.
  if (comboCounts.size < AGENT_HANDLE_COMBO_COUNT) {
    const maxAttempts = 32;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const adjective = AGENT_HANDLE_ADJECTIVES[pickIndex(AGENT_HANDLE_ADJECTIVES.length, random)];
      const animal = AGENT_HANDLE_ANIMALS[pickIndex(AGENT_HANDLE_ANIMALS.length, random)];
      const color = AGENT_HANDLE_COLORS[pickIndex(AGENT_HANDLE_COLORS.length, random)];
      if (adjective && animal && color && !comboCounts.has(comboKey(adjective, animal, color))) {
        return { name: `${adjective}-${animal}`, animal, color };
      }
    }

    // Dense table fallback: enumerate all remaining unused combinations.
    const unused: Array<{
      adjective: AgentHandleAdjective;
      animal: AgentHandleAnimal;
      color: AgentHandleColor;
    }> = [];
    for (const adjective of AGENT_HANDLE_ADJECTIVES) {
      for (const animal of AGENT_HANDLE_ANIMALS) {
        for (const color of AGENT_HANDLE_COLORS) {
          if (!comboCounts.has(comboKey(adjective, animal, color))) {
            unused.push({ adjective, animal, color });
          }
        }
      }
    }
    const chosen = unused[pickIndex(unused.length, random)];
    if (chosen) {
      return {
        name: `${chosen.adjective}-${chosen.animal}`,
        animal: chosen.animal,
        color: chosen.color,
      };
    }
  }

  // Exhaustion path: every (adjective, animal, color) combination is used at least once.
  let minCount = Number.POSITIVE_INFINITY;
  for (const adjective of AGENT_HANDLE_ADJECTIVES) {
    for (const animal of AGENT_HANDLE_ANIMALS) {
      for (const color of AGENT_HANDLE_COLORS) {
        const count = comboCounts.get(comboKey(adjective, animal, color)) ?? 0;
        if (count < minCount) minCount = count;
      }
    }
  }

  const candidates: Array<{
    adjective: AgentHandleAdjective;
    animal: AgentHandleAnimal;
    color: AgentHandleColor;
    nextSuffix: number;
  }> = [];
  for (const adjective of AGENT_HANDLE_ADJECTIVES) {
    for (const animal of AGENT_HANDLE_ANIMALS) {
      for (const color of AGENT_HANDLE_COLORS) {
        const key = comboKey(adjective, animal, color);
        if ((comboCounts.get(key) ?? 0) === minCount) {
          const nextSuffix = Math.max(2, (comboMaxSuffix.get(key) ?? 1) + 1);
          candidates.push({ adjective, animal, color, nextSuffix });
        }
      }
    }
  }

  const chosen = candidates[pickIndex(candidates.length, random)] ?? {
    adjective: AGENT_HANDLE_ADJECTIVES[0],
    animal: AGENT_HANDLE_ANIMALS[0],
    color: AGENT_HANDLE_COLORS[0],
    nextSuffix: 2,
  };
  return {
    name: `${chosen.adjective}-${chosen.animal}-${chosen.nextSuffix}`,
    animal: chosen.animal,
    color: chosen.color,
  };
}
