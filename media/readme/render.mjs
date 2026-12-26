#!/usr/bin/env node
// Renders the README media from the raw capture (`npm run readme:capture`) into docs/readme/:
// hero.mp4, hero.webp, hero-poster.png and the framed stills. Run from the repository root with
// `npm run readme:media`, or here with `npm run render -- --only stills` to skip the video.
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const capture = join(repo, "test-results/readme-media/capture");
const output = join(repo, "docs/readme");
const publicDir = join(here, "public");
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : "";
// Remotion downloads its own headless Chrome. Where that one will not start, CODE60_RENDER_BROWSER
// names another Chrome or Chromium binary (for example Playwright's headless shell) to use instead.
const browser = process.env.CODE60_RENDER_BROWSER
  ? { browserExecutable: process.env.CODE60_RENDER_BROWSER }
  : {};

try {
  await stat(join(capture, "timeline.json"));
} catch {
  console.error("No capture found. Run `npm run readme:capture` first.");
  process.exit(1);
}

await rm(publicDir, { recursive: true, force: true });
await mkdir(join(publicDir, "fonts"), { recursive: true });
await cp(join(capture, "timeline.json"), join(publicDir, "capture/timeline.json"));
await cp(join(capture, "app.mp4"), join(publicDir, "capture/app.mp4"));
await cp(join(capture, "stills"), join(publicDir, "capture/stills"), { recursive: true });
for (const weight of ["Regular", "Medium", "SemiBold"])
  await cp(
    join(repo, `node_modules/@ibm/plex-sans/fonts/complete/woff2/IBMPlexSans-${weight}.woff2`),
    join(publicDir, `fonts/IBMPlexSans-${weight}.woff2`),
  );
await cp(join(repo, "packaging/icon.png"), join(publicDir, "icon.png"));
await mkdir(output, { recursive: true });

console.log("Bundling…");
const serveUrl = await bundle({ entryPoint: join(here, "src/index.ts"), publicDir });

if (only !== "stills") {
  const hero = await selectComposition({ ...browser, serveUrl, id: "Hero" });
  let shown = 0;
  console.log(`Rendering hero.mp4 (${(hero.durationInFrames / hero.fps).toFixed(1)} s)…`);
  await renderMedia({
    ...browser,
    serveUrl,
    composition: hero,
    codec: "h264",
    crf: 22,
    pixelFormat: "yuv420p",
    outputLocation: join(output, "hero.mp4"),
    onProgress: ({ progress }) => {
      const tenth = Math.floor(progress * 10);
      if (tenth > shown) console.log(`  ${(shown = tenth) * 10}%`);
    },
  });
  // The providers scene with its second callout showing: the frame to show before the video plays.
  await renderStill({
    ...browser,
    serveUrl,
    composition: hero,
    frame: Math.round(hero.fps * 11.6),
    output: join(output, "hero-poster.png"),
  });
  await rm(join(output, "hero.gif"), { force: true });
  await writeWebp(join(output, "hero.mp4"), join(output, "hero.webp"));
}

// The same list as STILL_NAMES in src/Stills.tsx.
const STILLS = ["providers", "workers", "code-mode", "search", "mission-control"];
for (const name of STILLS) {
  const composition = await selectComposition({ ...browser, serveUrl, id: `still-${name}` });
  await renderStill({ ...browser, serveUrl, composition, output: join(output, `${name}.png`) });
  console.log(`Rendered ${name}.png`);
}

/**
 * The README hero: a looping animated WebP at 15 fps, 960 px wide. GitHub does not play repository
 * MP4 files inline, and a GIF small enough for a README is too choppy. Frames come from ffmpeg and are
 * joined by img2webp (Homebrew `webp`, Debian `webp`), since ffmpeg builds often lack a WebP encoder.
 * Every frame is a whole key frame (`-kmax 1`): lossy frames that store only the changed area drift
 * from the true picture, and the error builds up into blocks of stale pixels.
 */
async function writeWebp(input, webp) {
  const fps = 15;
  const frames = await mkdtemp(join(tmpdir(), "code60-hero-"));
  try {
    const extract = spawnSync(
      "ffmpeg",
      ["-loglevel", "error", "-y", "-i", input, "-vf", `fps=${fps},scale=960:-2:flags=lanczos`, join(frames, "%05d.png")],
      { encoding: "utf8" },
    );
    if (extract.error || extract.status !== 0)
      return console.warn(`Skipped hero.webp: ffmpeg ${extract.error ? "not found" : `failed: ${extract.stderr}`}`);
    const names = (await readdir(frames)).filter((name) => name.endsWith(".png")).sort();
    const joined = spawnSync(
      "img2webp",
      ["-loop", "0", "-kmin", "0", "-kmax", "1", "-lossy", "-q", "55", "-m", "6", "-d", String(Math.round(1000 / fps))]
        .concat(names.map((name) => join(frames, name)), ["-o", webp]),
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    if (joined.error || joined.status !== 0)
      return console.warn(`Skipped hero.webp: img2webp ${joined.error ? "not found" : `failed: ${joined.stderr}`}`);
    console.log("Wrote hero.webp");
  } finally {
    await rm(frames, { recursive: true, force: true });
  }
}
