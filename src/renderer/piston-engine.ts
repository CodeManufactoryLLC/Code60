/**
 * The geometry and timing of Code60's loading artwork: an eight-cylinder radial engine seen along
 * its crankshaft, which sits at 0,0, in front of a toothed wheel. Pure, so the drawing
 * (`piston-loader.tsx`) only copies each frame into its SVG.
 */

const TAU = Math.PI * 2;
/** Pistons, evenly spaced. */
const COUNT = 8;
/** The direction each piston faces, in degrees clockwise from straight up. */
export const TILTS = Array.from({ length: COUNT }, (_, index) => ((index + 0.5) * 360) / COUNT);

/** One turn of the crank, and of the wheel behind it. */
export const TURN_MS = 600;
const WHEEL_TURN_MS = 6000;
/** From full strength at the top of a stroke to nothing. The next stroke comes long before that. */
const FADE_MS = 6000;
/** How long a piston head's flash of the impact color lasts. */
const FLASH_MS = 150;
/** The longest step one frame may take, so a page that was hidden carries on where it left off. */
const MAX_STEP_MS = 100;

/** From the center to the pin all the rods share, and from the pin to a piston. */
const THROW = 28;
const ROD = 97;
const ROD_WIDTH = 10;
/** How far a piston reaches past the end of its rod. */
const HEAD = 21;
const HEAD_WIDTH = 45;
const HEAD_LENGTH = 36;
export const PIN_RADIUS = 20.1;
/** How far out a piston's face is at the top of its stroke. */
export const STRIKE = THROW + ROD + HEAD;

/** Each cylinder is two walls, open at both ends, from MOUTH out to STRIKE. */
export const WALL_WIDTH = 3;
const MOUTH = 78;
const SIDE = HEAD_WIDTH / 2 + 3 + WALL_WIDTH / 2;
export const BORE = { x: -SIDE, y: -STRIKE, width: SIDE * 2, height: STRIKE - MOUTH };
export const WALLS = `M${-SIDE} ${-MOUTH}V${-STRIKE}M${SIDE} ${-MOUTH}V${-STRIKE}`;

/** A cap and a body; the gap between them is the ring line. */
export const HEAD_SHAPE = (() => {
  const left = -HEAD_WIDTH / 2;
  const cap = `M${left} ${8 - HEAD}v-3a5 5 0 0 1 5 -5h${HEAD_WIDTH - 10}a5 5 0 0 1 5 5v3z`;
  const body = `M${left} ${12 - HEAD}h${HEAD_WIDTH}V${HEAD_LENGTH - HEAD - 5}a5 5 0 0 1 -5 5h${10 - HEAD_WIDTH}a5 5 0 0 1 -5 -5z`;
  return cap + body;
})();

/** The cross that carries the pin around. */
export const CRANK = { shape: "M0 -56V56M-56 0H56", width: 22 };

const WHEEL_RADIUS = 199;
/**
 * The wheel: a solid hub, a gap, and a rim split into eight teeth. `teeth` is their share of the
 * radius left beside the gap, 0 to 1.
 */
export function wheelShape(teeth: number) {
  const gap = 20.9;
  const notch = 55.8;
  const hub = Number(((WHEEL_RADIUS - gap) * (1 - teeth)).toFixed(1));
  const rimInner = Number((hub + gap).toFixed(1));
  const at = (radius: number, angle: number) =>
    `${(radius * Math.sin(angle)).toFixed(2)} ${(-radius * Math.cos(angle)).toFixed(2)}`;
  const outer = Math.asin(notch / 2 / WHEEL_RADIUS);
  const inner = Math.asin(notch / 2 / rimInner);
  const rim = Array.from({ length: 8 }, (_, index) => {
    const from = (index * TAU) / 8;
    const to = from + TAU / 8;
    return (
      `M${at(WHEEL_RADIUS, from + outer)}A${WHEEL_RADIUS} ${WHEEL_RADIUS} 0 0 1 ${at(WHEEL_RADIUS, to - outer)}` +
      `L${at(rimInner, to - inner)}A${rimInner} ${rimInner} 0 0 0 ${at(rimInner, from + inner)}Z`
    );
  }).join("");
  return { hub, rim };
}
export const WHEEL = wheelShape(0.16);
/** Half the width of the drawing. */
export const ROOM = WHEEL_RADIUS + 1;

/** Waves each stroke sends in over its cylinder, one after another. */
export const WAVES = 7;
const WAVE_REACH = 32.4;
/** How long each wave lasts and how far it trails the one before, in crank turns. */
const WAVE_LIFE = 0.3465;
const WAVE_DELAY = 0.1375;

/**
 * A crescent as wide as the piston head when it sets off, spreading as it travels. It is drawn
 * facing outward; the drawing flips it about STRIKE to face the center.
 */
function waveShape(crest: number, wanted: number) {
  const half = ((HEAD_WIDTH / 2) * crest) / STRIKE;
  const outer = half * 1.3;
  const depth = outer - Math.sqrt(outer ** 2 - half ** 2);
  const y = (depth - crest).toFixed(2);
  const rise = depth - Math.min(wanted, depth * 0.9);
  const inner = ((half * half + rise * rise) / (2 * rise)).toFixed(2);
  const x = half.toFixed(2);
  return `M-${x} ${y}A${outer.toFixed(2)} ${outer.toFixed(2)} 0 0 1 ${x} ${y}A${inner} ${inner} 0 0 0 -${x} ${y}Z`;
}

/**
 * A rod, cut halfway to each neighbor (`left` and `right` from its own center line) so faded rods
 * never overlap, and stopping just inside the pin so it does not show through a faded pin.
 */
function rodShape(left: number, right: number) {
  const half = ROD_WIDTH / 2;
  const start = PIN_RADIUS - 0.5;
  const edge = (angle: number) =>
    start < half / Math.sin(angle)
      ? { x: start * Math.sin(angle), y: start * Math.cos(angle) }
      : { x: half, y: Math.sqrt(start ** 2 - half ** 2) };
  const cut = (angle: number) => Math.max(edge(angle).y, half / Math.tan(angle)).toFixed(2);
  const from = edge(left);
  const to = edge(right);
  return (
    `M-${from.x.toFixed(2)} -${from.y.toFixed(2)}L-${half} -${cut(left)}V-${ROD}H${half}V-${cut(right)}` +
    `L${to.x.toFixed(2)} -${to.y.toFixed(2)}A${start} ${start} 0 0 0 -${from.x.toFixed(2)} -${from.y.toFixed(2)}Z`
  );
}

export interface EngineFrame {
  /** Degrees clockwise. */
  crank: number;
  wheel: number;
  pin: { x: number; y: number; opacity: number };
  pistons: {
    rod: string;
    rodTransform: string;
    headTransform: string;
    opacity: number;
    /** How much of the impact color the head still shows, 0 to 1. */
    flash: number;
  }[];
  /** WAVES for every piston, in piston order. A spent wave is undefined. */
  waves: ({ shape: string; opacity: number } | undefined)[];
}

/** A moment of the engine: the angles in radians and each piston's strength and flash. */
export interface EngineState {
  turn: number;
  wheel: number;
  levels: number[];
  flashes: number[];
}

/** The state after the engine has already been running for a while, so it never fades in. */
export function runningEngine(): EngineState {
  const since = (tilt: number) => (1 - tilt / 360) * TURN_MS;
  return {
    turn: 0,
    wheel: 0,
    levels: TILTS.map((tilt) => 1 - since(tilt) / FADE_MS),
    flashes: TILTS.map((tilt) => Math.max(0, 1 - since(tilt) / FLASH_MS)),
  };
}

/** A still engine, every piston at full strength, for reduced motion and forced colors. */
export const RESTING_ENGINE: EngineState = {
  turn: 0.6,
  wheel: 0.6,
  levels: TILTS.map(() => 1),
  flashes: TILTS.map(() => 0),
};

export function advanceEngine(state: EngineState, elapsed: number): EngineState {
  const time = Math.min(MAX_STEP_MS, Math.max(0, elapsed));
  const step = (time / TURN_MS) * TAU;
  const turn = (state.turn + step) % TAU;
  // How long ago the crank passed the top of each piston's stroke, if that was in this step.
  const struck = TILTS.map((tilt) => {
    const past = (turn - (tilt * TAU) / 360 + TAU) % TAU;
    return past < step ? (past / TAU) * TURN_MS : undefined;
  });
  const decay = (values: number[], life: number) =>
    values.map((value, index) => {
      const ago = struck[index];
      return Math.max(0, ago === undefined ? value - time / life : 1 - ago / life);
    });
  return {
    turn,
    wheel: (state.wheel + (time / WHEEL_TURN_MS) * TAU) % TAU,
    levels: decay(state.levels, FADE_MS),
    flashes: decay(state.flashes, FLASH_MS),
  };
}

export function engineFrame({ turn, wheel, levels, flashes }: EngineState): EngineFrame {
  const x = THROW * Math.sin(turn);
  const y = -THROW * Math.cos(turn);
  const angles = TILTS.map((tilt) => turn - (tilt * TAU) / 360);
  // How far each rod tips over, and from one rod halfway to the next one clockwise.
  const leans = angles.map((angle) => Math.asin((THROW * Math.sin(angle)) / ROD));
  const lean = (index: number) => leans[(index + COUNT) % COUNT] ?? 0;
  const halfGap = (index: number) => (TAU / COUNT + lean(index) - lean(index + 1)) / 2;
  return {
    crank: (turn * 360) / TAU,
    wheel: (wheel * 360) / TAU,
    pin: { x, y, opacity: levels.reduce((sum, level) => sum + level, 0) / COUNT },
    pistons: TILTS.map((tilt, index) => {
      const out = THROW * Math.cos(angles[index] ?? 0) + ROD * Math.cos(lean(index));
      return {
        rod: rodShape(halfGap(index - 1), halfGap(index)),
        rodTransform: `translate(${x.toFixed(3)} ${y.toFixed(3)}) rotate(${(tilt - (lean(index) * 360) / TAU).toFixed(3)})`,
        headTransform: `rotate(${tilt}) translate(0 ${(-out).toFixed(3)})`,
        opacity: levels[index] ?? 0,
        flash: flashes[index] ?? 0,
      };
    }),
    waves: TILTS.flatMap((tilt) =>
      Array.from({ length: WAVES }, (_, place) => {
        const since = (turn / TAU - tilt / 360 - place * WAVE_DELAY + 2) % 1;
        const progress = since / WAVE_LIFE;
        if (progress >= 1) return undefined;
        const travelled = WAVE_REACH * (1 - (1 - progress) ** 2);
        const thickness = Math.min(travelled + 0.5, 28 * (1 - progress) + 6);
        return {
          shape: waveShape(STRIKE + travelled, thickness),
          opacity: (1 - progress ** 3) * 0.85 ** place,
        };
      }),
    ),
  };
}

/** What `playEngine` needs of a media query. */
export interface StillQuery {
  readonly matches: boolean;
  addEventListener(type: "change", listener: () => void): void;
  removeEventListener(type: "change", listener: () => void): void;
}

/** Draws the engine every frame, or once while `still` matches. Returns how to stop it. */
export function playEngine(
  draw: (frame: EngineFrame, still: boolean) => void,
  still: StillQuery,
  frames: { request(callback: (now: number) => void): number; cancel(handle: number): void },
): () => void {
  let state = runningEngine();
  let last: number | undefined;
  let handle: number | undefined;
  const tick = (now: number) => {
    state = advanceEngine(state, now - (last ?? now));
    last = now;
    draw(engineFrame(state), false);
    handle = frames.request(tick);
  };
  const start = () => {
    if (handle !== undefined) frames.cancel(handle);
    handle = undefined;
    last = undefined;
    draw(engineFrame(still.matches ? RESTING_ENGINE : state), still.matches);
    if (!still.matches) handle = frames.request(tick);
  };
  start();
  still.addEventListener("change", start);
  return () => {
    still.removeEventListener("change", start);
    if (handle !== undefined) frames.cancel(handle);
  };
}
