# README media

The Remotion project that turns a real Code60 run into the README's hero video and framed stills.

```bash
npm run readme:media
```

That one command, run from the repository root, does three things:

1. `npm run readme:capture` builds Code60 and drives a real Relay run against a scripted demo agent, writing a sharp 2x recording, full-frame stills and `timeline.json` (where each moment happens, and the on-screen box of each thing worth pointing at) to `test-results/readme-media/capture/`.
2. `npm ci` here installs Remotion, kept out of the root `package.json` so the app never depends on it.
3. `npm run render` here renders `docs/readme/hero.mp4`, the looping `hero.webp` the README shows, `hero-poster.png` and the eight stills named in `src/Stills.tsx`.

Scenes are placed from the capture's marks and boxes, so a fresh capture lines up without edits. To change a scene, edit `src/Hero.tsx` and preview it with `npm run studio` here after one render (which fills `public/`). To re-render only the stills, run `npm run render -- --only stills`.

`hero.webp` needs `ffmpeg` and `img2webp` on `PATH` (`brew install ffmpeg webp` on macOS, `apt install ffmpeg webp` on Debian); without them the render skips it and says so.

Remotion is free for individuals and for companies of up to three people; larger companies need a [Remotion company license](https://www.remotion.dev/license).
