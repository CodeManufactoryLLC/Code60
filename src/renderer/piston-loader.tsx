import { useId, useLayoutEffect, useRef } from "react";
import {
  BORE,
  CRANK,
  type EngineFrame,
  HEAD_SHAPE,
  HUB_RADIUS,
  PIN_RADIUS,
  playEngine,
  RIM,
  ROOM,
  STRIKE,
  TILTS,
  WALL_WIDTH,
  WALLS,
  WAVES,
} from "./piston-engine.js";

const STILL = "(prefers-reduced-motion: reduce), (forced-colors: active)";
/** Shades along a smooth curve, so no crease shows where the two halves meet. */
const BORE_STOPS = Array.from({ length: 9 }, (_, index) => ({
  offset: index / 8,
  middle: 50 - 50 * Math.cos((Math.PI * index) / 4),
}));
const PIN_STOPS = Array.from({ length: 6 }, (_, index) => ({
  offset: index / 5,
  middle: 50 + 50 * Math.cos((Math.PI * index) / 5),
}));

function shade(middle: number, part: "bore" | "pin") {
  return `color-mix(in srgb, var(--loader-${part}-middle) ${middle.toFixed(1)}%, var(--loader-${part}-edge))`;
}

/** Copies frames into the drawing, whose parts it looks up once. */
function frameDrawer(svg: SVGSVGElement) {
  const all = (name: string) => [...svg.querySelectorAll<SVGElement>(`.piston-loader-${name}`)];
  const cylinders = all("cylinder");
  const rods = all("rod");
  const heads = all("head");
  const holes = all("hole");
  const rodHoles = all("rod-hole");
  const headHoles = all("head-hole");
  const waves = all("wave");
  const crank = all("crank");
  const rim = all("rim");
  const pin = all("pin");
  const pinHole = all("pin-hole");
  const set = (parts: (SVGElement | undefined)[], name: string, value: string) => {
    for (const part of parts) part?.setAttribute(name, value);
  };
  // What a part covers stays hidden until that part has nearly faded away.
  const cover = (opacity: number) => Math.min(1, opacity * 4).toFixed(3);
  return (frame: EngineFrame, still: boolean) => {
    set(crank, "transform", `rotate(${frame.crank.toFixed(3)})`);
    set(rim, "transform", `rotate(${frame.wheel.toFixed(3)})`);
    set([...pin, ...pinHole], "transform", `translate(${frame.pin.x} ${frame.pin.y})`);
    set(pin, "opacity", frame.pin.opacity.toFixed(3));
    set(pinHole, "opacity", cover(frame.pin.opacity));
    frame.pistons.forEach((piston, index) => {
      set([rods[index], rodHoles[index]], "d", piston.rod);
      set([rods[index], rodHoles[index]], "transform", piston.rodTransform);
      set([heads[index], headHoles[index]], "transform", piston.headTransform);
      set([cylinders[index]], "opacity", piston.opacity.toFixed(3));
      set([holes[index]], "opacity", cover(piston.opacity));
      heads[index]?.style.setProperty("--loader-flash", `${(piston.flash * 100).toFixed(1)}%`);
    });
    frame.waves.forEach((wave, index) => {
      if (wave) set([waves[index]], "d", wave.shape);
      set([waves[index]], "opacity", wave && !still ? wave.opacity.toFixed(3) : "0");
    });
  };
}

/**
 * Code60's loading artwork: a radial engine turning in front of a toothed wheel. It is decorative,
 * so the text beside it says what is loading. It takes its size from CSS and holds still for
 * reduced motion and forced colors.
 */
export function PistonLoader() {
  const svg = useRef<SVGSVGElement>(null);
  const id = useId().replace(/\W/g, "");
  useLayoutEffect(() => {
    if (!svg.current) return;
    return playEngine(frameDrawer(svg.current), window.matchMedia(STILL), {
      request: (callback) => requestAnimationFrame(callback),
      cancel: (handle) => cancelAnimationFrame(handle),
    });
  }, []);
  return (
    <svg
      ref={svg}
      className="piston-loader"
      viewBox={`${-ROOM} ${-ROOM} ${ROOM * 2} ${ROOM * 2}`}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${id}-bore`}>
          {BORE_STOPS.map(({ offset, middle }) => (
            <stop key={offset} offset={offset} style={{ stopColor: shade(middle, "bore") }} />
          ))}
        </linearGradient>
        <radialGradient id={`${id}-pin`}>
          {PIN_STOPS.map(({ offset, middle }) => (
            <stop key={offset} offset={offset} style={{ stopColor: shade(middle, "pin") }} />
          ))}
        </radialGradient>
        {/* The crank and the waves pass behind the rods, pistons and pin. */}
        <mask
          id={`${id}-behind`}
          maskUnits="userSpaceOnUse"
          x="-160"
          y="-160"
          width="320"
          height="320"
        >
          <rect x="-160" y="-160" width="320" height="320" fill="#fff" />
          {TILTS.map((tilt) => (
            <g key={tilt} className="piston-loader-hole">
              <path className="piston-loader-rod-hole" />
              <path className="piston-loader-head-hole" d={HEAD_SHAPE} />
            </g>
          ))}
          <circle className="piston-loader-pin-hole" r={PIN_RADIUS} />
        </mask>
      </defs>
      <path className="piston-loader-rim" d={RIM} />
      <circle className="piston-loader-hub" r={HUB_RADIUS} />
      {TILTS.map((tilt) => (
        <g key={tilt} className="piston-loader-cylinder">
          <g transform={`rotate(${tilt})`}>
            <rect {...BORE} fill={`url(#${id}-bore)`} />
            <path className="piston-loader-wall" d={WALLS} strokeWidth={WALL_WIDTH} />
          </g>
          <path className="piston-loader-rod" />
          <path className="piston-loader-head" d={HEAD_SHAPE} />
        </g>
      ))}
      <g mask={`url(#${id}-behind)`}>
        <path className="piston-loader-crank" d={CRANK.shape} strokeWidth={CRANK.width} />
        {TILTS.map((tilt) => (
          <g key={tilt} transform={`rotate(${tilt}) translate(0 ${-2 * STRIKE}) scale(1 -1)`}>
            {Array.from({ length: WAVES }, (_, place) => place).map((place) => (
              <path key={place} className="piston-loader-wave" opacity="0" />
            ))}
          </g>
        ))}
      </g>
      <circle className="piston-loader-pin" r={PIN_RADIUS} fill={`url(#${id}-pin)`} />
    </svg>
  );
}

/** The artwork above what is loading, for a wait inside a page. */
export function PistonLoading({ label }: { label: string }) {
  return (
    <div className="piston-loading" role="status">
      <PistonLoader />
      <span>{label}</span>
    </div>
  );
}
