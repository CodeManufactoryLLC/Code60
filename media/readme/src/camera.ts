// Fits a box of the captured window into the on-screen viewport: the scale and offset that
// centre the box, never zoom past the capture's sharpness, and never show past its edges.
import type { Box } from "./timeline";

export type Camera = { scale: number; x: number; y: number };

export type Size = { width: number; height: number };

/** The capture is 2x, so 2.6 is about the most a CSS pixel can be enlarged and stay crisp. */
const MAX_SCALE = 2.6;

export function focus(target: Box, viewport: Size, source: Size): Camera {
  const cover = Math.max(viewport.width / source.width, viewport.height / source.height);
  const fit = Math.min(viewport.width / target.width, viewport.height / target.height);
  const scale = Math.min(MAX_SCALE, Math.max(cover, fit));
  const centreX = target.x + target.width / 2;
  const centreY = target.y + target.height / 2;
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  return {
    scale,
    x: clamp(viewport.width / 2 - centreX * scale, viewport.width - source.width * scale, 0),
    y: clamp(viewport.height / 2 - centreY * scale, viewport.height - source.height * scale, 0),
  };
}

/** The whole window, filling the viewport. */
export function overview(viewport: Size, source: Size): Camera {
  return focus({ x: 0, y: 0, width: source.width, height: source.height }, viewport, source);
}

export function mix(from: Camera, to: Camera, progress: number): Camera {
  // Interpolating the scale geometrically keeps the zoom speed even.
  const scale = from.scale * (to.scale / from.scale) ** progress;
  const blend = (a: number, b: number) => a + (b - a) * progress;
  // Keep the point under the centre moving in a straight line.
  return { scale, x: blend(from.x, to.x), y: blend(from.y, to.y) };
}

/** Where a box of the window lands on screen. */
export function project(b: Box, camera: Camera): Box {
  return {
    x: camera.x + b.x * camera.scale,
    y: camera.y + b.y * camera.scale,
    width: b.width * camera.scale,
    height: b.height * camera.scale,
  };
}
