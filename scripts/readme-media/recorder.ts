// Records a page as sharp 2x frames, notes when things happen and where they sit on screen,
// and joins the frames into an MP4 clip. Playwright's own video and Chrome's screencast are
// both captured at 1x, which blurs as soon as a README scene zooms in.
import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";

/** Frames per second the recorder aims for; screenshots of a busy page come a little slower. */
const CAPTURE_FPS = 12;
/** Frame rate of the encoded clip, matching the video project. */
export const CLIP_FPS = 30;

/** A rectangle in CSS pixels of the page's viewport. */
export type Box = { x: number; y: number; width: number; height: number };

/** A moment in a clip: seconds from the clip's first frame, and the boxes worth zooming to. */
export type Mark = { name: string; clip: string; t: number; boxes: Record<string, Box> };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The smallest box around all of the given boxes. */
export function union(boxes: Box[]): Box {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The bounding box of every visible match, combined. */
export async function boxOf(locator: Locator): Promise<Box> {
  const boxes: Box[] = [];
  for (const match of await locator.all()) {
    const box = await match.boundingBox();
    if (box && box.width > 0 && box.height > 0) boxes.push(box);
  }
  if (boxes.length === 0) throw new Error(`Nothing visible to measure for ${locator}`);
  return union(boxes);
}

export class Recorder {
  private frames: { file: string; at: number }[] = [];
  private running = false;
  private loop: Promise<void> | undefined;
  private startedAt = 0;
  readonly marks: Mark[] = [];

  constructor(
    readonly page: Page,
    readonly name: string,
    private readonly directory: string,
  ) {}

  private get frameDirectory() {
    return join(this.directory, `${this.name}-frames`);
  }

  async start() {
    await mkdir(this.frameDirectory, { recursive: true });
    this.running = true;
    this.startedAt = Date.now();
    this.loop = (async () => {
      while (this.running) {
        const at = Date.now();
        const file = join(this.frameDirectory, `${String(this.frames.length).padStart(5, "0")}.jpg`);
        try {
          await this.page.screenshot({ path: file, type: "jpeg", quality: 92 });
          this.frames.push({ file, at });
        } catch (error) {
          if (this.running) throw error;
        }
        await sleep(at + 1000 / CAPTURE_FPS - Date.now());
      }
    })();
  }

  /** Seconds since the clip started. */
  now() {
    return (Date.now() - this.startedAt) / 1000;
  }

  /** Notes this moment, with the on-screen box of each named locator. */
  async mark(name: string, targets: Record<string, Locator> = {}) {
    const boxes: Record<string, Box> = {};
    for (const [key, locator] of Object.entries(targets)) boxes[key] = await boxOf(locator);
    this.marks.push({ name, clip: this.name, t: this.now(), boxes });
  }

  async stop() {
    this.running = false;
    await this.loop;
  }

  /**
   * Joins the frames into `<name>.mp4`, holding each frame until the next one was taken so
   * the clip keeps real time. Returns false, keeping the frames, when ffmpeg is missing.
   */
  async encode(keepFrames: boolean) {
    if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
      console.warn(`ffmpeg not found: kept the frames of ${this.name} instead of a clip.`);
      return false;
    }
    const list = this.frames.flatMap((frame, index) => {
      const next = this.frames[index + 1]?.at ?? frame.at + 1000 / CAPTURE_FPS;
      return [`file '${frame.file}'`, `duration ${((next - frame.at) / 1000).toFixed(3)}`];
    });
    const last = this.frames.at(-1);
    if (last) list.push(`file '${last.file}'`);
    const listFile = join(this.directory, `${this.name}-frames.txt`);
    await writeFile(listFile, `${list.join("\n")}\n`);
    // The first frame starts the clip, so marks measured from startedAt line up with it.
    const result = spawnSync(
      "ffmpeg",
      [
        "-loglevel",
        "error",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        "-vf",
        `fps=${CLIP_FPS},format=yuv420p`,
        "-c:v",
        "libx264",
        "-crf",
        "16",
        "-preset",
        "slow",
        "-movflags",
        "+faststart",
        join(this.directory, `${this.name}.mp4`),
      ],
      { encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(`ffmpeg failed for ${this.name}: ${result.stderr}`);
    if (!keepFrames) {
      await rm(this.frameDirectory, { recursive: true, force: true });
      await rm(listFile, { force: true });
    }
    return true;
  }

  /** Clip details for timeline.json. */
  describe(encoded: boolean) {
    const first = this.frames[0]?.at ?? this.startedAt;
    return {
      file: encoded ? `${this.name}.mp4` : `${this.name}-frames/`,
      fps: CLIP_FPS,
      frames: this.frames.length,
      seconds: ((this.frames.at(-1)?.at ?? first) - first) / 1000,
      startOffset: (first - this.startedAt) / 1000,
    };
  }
}
