// The capture's timeline.json: when each moment happens in app.mp4 and where its elements sit,
// in CSS pixels of the 1280x800 window the capture used.

export type Box = { x: number; y: number; width: number; height: number };

export type Mark = { name: string; clip: string; t: number; boxes: Record<string, Box> };

export type Timeline = {
  viewport: { width: number; height: number };
  scale: number;
  clips: Record<string, { file: string; fps: number; frames: number; seconds: number }>;
  marks: Mark[];
  stills: Record<string, { frame: string; crop: string; box: Box }>;
};

export function mark(timeline: Timeline, name: string): Mark {
  const found = timeline.marks.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`timeline.json has no mark named ${name}; re-run the capture.`);
  return found;
}

export function box(timeline: Timeline, name: string, key: string): Box {
  const found = mark(timeline, name).boxes[key];
  if (!found) throw new Error(`Mark ${name} has no box named ${key}.`);
  return found;
}

export function union(...boxes: Box[]): Box {
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function pad(b: Box, amount: number): Box {
  return { x: b.x - amount, y: b.y - amount, width: b.width + amount * 2, height: b.height + amount * 2 };
}

/** A box with some edges replaced, for focusing on part of a tall element. */
export function crop(b: Box, change: Partial<Box>): Box {
  return { ...b, ...change };
}
