import { describe, expect, it, vi } from "vitest";
import {
  advanceEngine,
  type EngineFrame,
  type EngineState,
  engineFrame,
  playEngine,
  RESTING_ENGINE,
  runningEngine,
  TILTS,
  TURN_MS,
  WAVES,
} from "./piston-engine.js";

const degrees = (radians: number) => (radians * 180) / Math.PI;

function run(state: EngineState, ms: number, step = 10) {
  let next = state;
  for (let elapsed = 0; elapsed < ms; elapsed += step) next = advanceEngine(next, step);
  return next;
}

describe("the loading engine", () => {
  it("turns the crank ten times for each turn of the wheel", () => {
    const quarter = run(runningEngine(), TURN_MS / 4);
    expect(degrees(quarter.turn)).toBeCloseTo(90);
    expect(degrees(quarter.wheel)).toBeCloseTo(9);
    expect(degrees(run(quarter, TURN_MS).turn)).toBeCloseTo(90);
  });

  it("strikes each piston once a turn, at the top of its stroke", () => {
    let state = runningEngine();
    const strikes = TILTS.map(() => [] as number[]);
    for (let elapsed = 0; elapsed < TURN_MS; elapsed += 10) {
      const next = advanceEngine(state, 10);
      next.levels.forEach((level, index) => {
        if (level > (state.levels[index] ?? 0)) strikes[index]?.push(degrees(next.turn));
      });
      state = next;
    }
    strikes.forEach((angles, index) => {
      expect(angles).toHaveLength(1);
      expect((angles[0] ?? 0) - (TILTS[index] ?? 0)).toBeGreaterThanOrEqual(0);
      expect((angles[0] ?? 0) - (TILTS[index] ?? 0)).toBeLessThan(6);
    });
  });

  it("starts as if it had been running, and keeps the same strength from turn to turn", () => {
    const start = runningEngine();
    const later = run(start, TURN_MS);
    later.levels.forEach((level, index) => {
      expect(level).toBeCloseTo(start.levels[index] ?? 0);
    });
    expect(Math.min(...later.levels)).toBeGreaterThan(0.89);
    // The impact color is a short flash, gone well before the next stroke.
    expect(later.flashes.filter((flash) => flash > 0)).toHaveLength(2);
  });

  it("carries on from where it was after the page was hidden", () => {
    const state = runningEngine();
    const resumed = advanceEngine(state, 60_000);
    expect(degrees(resumed.turn)).toBeCloseTo(60);
    expect(Math.min(...resumed.levels)).toBeGreaterThan(0.85);
    expect(advanceEngine(state, -5).turn).toBe(state.turn);
  });

  it("draws finite geometry at every angle, with every wave over its own cylinder", () => {
    let state = runningEngine();
    let most = 0;
    for (let elapsed = 0; elapsed < TURN_MS; elapsed += 10) {
      state = advanceEngine(state, 10);
      const frame = engineFrame(state);
      const drawn = { ...frame, waves: frame.waves.filter(Boolean) };
      expect(JSON.stringify(drawn)).not.toMatch(/NaN|null|Infinity|--/);
      expect(frame.pistons).toHaveLength(TILTS.length);
      expect(frame.waves).toHaveLength(TILTS.length * WAVES);
      expect(Math.hypot(frame.pin.x, frame.pin.y)).toBeCloseTo(28);
      most = Math.max(most, frame.waves.filter(Boolean).length);
    }
    expect(most).toBeGreaterThan(TILTS.length);
  });
});

describe("playing the engine", () => {
  function setup(matches: boolean) {
    let change: (() => void) | undefined;
    const still = {
      matches,
      addEventListener: (_: "change", listener: () => void) => {
        change = listener;
      },
      removeEventListener: (_: "change", listener: () => void) => {
        if (change === listener) change = undefined;
      },
    };
    const pending = new Map<number, (now: number) => void>();
    let handle = 0;
    const frames = {
      request: (callback: (now: number) => void) => {
        pending.set(++handle, callback);
        return handle;
      },
      cancel: (id: number) => void pending.delete(id),
    };
    const draw = vi.fn<(frame: EngineFrame, still: boolean) => void>();
    const stop = playEngine(draw, still, frames);
    return {
      still,
      pending,
      draw,
      stop,
      listening: () => change !== undefined,
      change: () => change?.(),
      step(now: number) {
        const callbacks = [...pending.values()];
        pending.clear();
        for (const callback of callbacks) callback(now);
      },
    };
  }

  it("draws at once, then every frame until it is stopped", () => {
    const engine = setup(false);
    expect(engine.draw).toHaveBeenCalledTimes(1);
    engine.step(1000);
    engine.step(1050);
    expect(engine.draw).toHaveBeenCalledTimes(3);
    expect(engine.draw.mock.lastCall?.[0].crank).toBeCloseTo(30);
    expect(engine.pending.size).toBe(1);
    engine.stop();
    expect(engine.pending.size).toBe(0);
    expect(engine.listening()).toBe(false);
  });

  it("holds one still frame for reduced motion, and follows the preference as it changes", () => {
    const engine = setup(true);
    expect(engine.draw).toHaveBeenCalledExactlyOnceWith(engineFrame(RESTING_ENGINE), true);
    expect(engine.pending.size).toBe(0);
    engine.still.matches = false;
    engine.change();
    expect(engine.draw.mock.lastCall?.[1]).toBe(false);
    expect(engine.pending.size).toBe(1);
    engine.still.matches = true;
    engine.change();
    expect(engine.draw.mock.lastCall?.[1]).toBe(true);
    expect(engine.pending.size).toBe(0);
    engine.stop();
  });
});
