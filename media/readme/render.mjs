#!/usr/bin/env node
// Renders the README media from the raw capture (`npm run readme:capture`) into docs/readme/:
// hero.mp4, hero.gif, hero-poster.png and the framed stills. Run from the repository root with
// `npm run readme:media`, or here with `npm run render -- --only stills` to skip the video.
import { spawnSync } from "node:child_process";
import { cp, mkdir, rm, stat } from "node:fs/promises";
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
  const hero = await selectComposition({ serveUrl, id: "Hero" });
  let shown = 0;
  console.log(`Rendering hero.mp4 (${(hero.durationInFrames / hero.fps).toFixed(1)} s)…`);
  await renderMedia({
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
  // The plan scene, cursor on Accept: the frame GitHub shows before the video plays.
  await renderStill({
    serveUrl,
    composition: hero,
    frame: Math.round(hero.fps * 6.2),
    output: join(output, "hero-poster.png"),
  });
  writeGif(join(output, "hero.mp4"), join(output, "hero.gif"));
}

// The same list as STILL_NAMES in src/Stills.tsx.
const STILLS = ["factory", "providers", "workflow", "workers", "specs", "code-mode", "search", "mission-control"];
for (const name of STILLS) {
  const composition = await selectComposition({ serveUrl, id: `still-${name}` });
  await renderStill({ serveUrl, composition, output: join(output, `${name}.png`) });
  console.log(`Rendered ${name}.png`);
}

/** A smaller looping GIF for the README itself, with a palette built from the whole video. */
function writeGif(input, gif) {
  const filters = "fps=10,scale=800:-1:flags=lanczos";
  const result = spawnSync(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-y",
      "-i",
      input,
      "-vf",
      `${filters},split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
      "-loop",
      "0",
      gif,
    ],
    { encoding: "utf8" },
  );
  if (result.error || result.status !== 0)
    console.warn(`Skipped hero.gif: ffmpeg ${result.error ? "not found" : `failed: ${result.stderr}`}`);
  else console.log("Wrote hero.gif");
}
