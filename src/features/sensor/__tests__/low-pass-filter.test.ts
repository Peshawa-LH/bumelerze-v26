import {
  GRAVITY_CORNER_HZ,
  GravityFilter,
  removeGravityFromSeries,
} from "../low-pass-filter";
import { computeResponseSpectrum } from "../response-spectrum";
import type { SensorSample } from "../types";

const STILL = { x: 0, y: 0, z: 1 };

/** Largest output of a steady sine of `hz` after the filter has settled. */
function keptAmplitude(hz: number, sampleRate: number): number {
  const filter = new GravityFilter();
  const seconds = 60;
  let peak = 0;
  for (let i = 0; i < seconds * sampleRate; i += 1) {
    const t = i / sampleRate;
    const out = filter.apply(
      { x: 0.1 * Math.sin(2 * Math.PI * hz * t), y: 0, z: 1 },
      t * 1000,
    );
    if (t > seconds / 2) peak = Math.max(peak, Math.abs(out.x));
  }
  return peak / 0.1;
}

/** Ten seconds of made-up shaking on x, gravity on z. */
function shaking(sampleRate: number): SensorSample[] {
  const partsHz = [0.4, 0.7, 1, 1.5, 2.5, 4, 6];
  return Array.from({ length: sampleRate * 10 }, (_, i) => {
    const t = i / sampleRate;
    const envelope = Math.exp(-((t - 4) ** 2) / 6);
    const sum = partsHz.reduce(
      (total, hz, k) => total + Math.sin(2 * Math.PI * hz * t + k * 1.3),
      0,
    );
    return { t: 1_000_000 + t * 1000, x: 0.05 * envelope * sum, y: 0, z: 1 };
  });
}

describe("GravityFilter", () => {
  it("starts from the first sample, so a phone at rest shows no fake jump", () => {
    const filter = new GravityFilter();
    expect(filter.apply({ x: 0.02, y: -0.01, z: 0.98 }, 0)).toEqual({ x: 0, y: 0, z: 0 });
  });

  it("reads zero for a phone held perfectly still", () => {
    const filter = new GravityFilter();
    let last = filter.apply(STILL, 0);
    for (let i = 1; i < 500; i += 1) last = filter.apply(STILL, i * 20);
    expect(last.x).toBeCloseTo(0, 5);
    expect(last.y).toBeCloseTo(0, 5);
    expect(last.z).toBeCloseTo(0, 5);
  });

  // Sensor review, 2026-12-27: the old filter (0.8 per sample) kept 44 % of
  // 1 Hz shaking and 24 % of 0.5 Hz, and more or less of it on every phone.
  it.each([20, 50, 60, 100])(
    "keeps slow shaking whole on a phone with %i samples a second",
    (sampleRate) => {
      expect(keptAmplitude(1, sampleRate)).toBeGreaterThan(0.97);
      expect(keptAmplitude(0.5, sampleRate)).toBeGreaterThan(0.95);
      // First order: the corner itself passes at 1/sqrt(2).
      expect(keptAmplitude(GRAVITY_CORNER_HZ, sampleRate)).toBeCloseTo(Math.SQRT1_2, 1);
    },
  );

  it("follows the phone's new position within about five seconds of turning it", () => {
    const filter = new GravityFilter();
    for (let i = 0; i < 1000; i += 1) filter.apply(STILL, i * 20);
    let last = { x: 0, y: 0, z: 0 };
    for (let i = 1000; i < 1250; i += 1) {
      last = filter.apply({ x: 1, y: 0, z: 0 }, i * 20);
    }
    expect(Math.abs(last.x)).toBeLessThan(0.05);
    expect(Math.abs(last.z)).toBeLessThan(0.05);
  });

  it("is not misled by samples that arrive in bursts with one and the same time", () => {
    const steady = new GravityFilter();
    const bursts = new GravityFilter();
    let a = steady.apply(STILL, 0);
    let b = bursts.apply(STILL, 0);
    for (let i = 1; i <= 200; i += 1) {
      a = steady.apply({ x: 1, y: 0, z: 0 }, i * 20);
      b = bursts.apply({ x: 1, y: 0, z: 0 }, Math.ceil(i / 5) * 100);
    }
    expect(Math.abs(b.x - a.x)).toBeLessThan(0.02);
  });

  it("recovers quickly when the very first sample was taken in the middle of a shake", () => {
    const filter = new GravityFilter();
    filter.apply({ x: 0.3, y: 0, z: 1 }, 0);
    let last = { x: 0, y: 0, z: 0 };
    for (let i = 1; i <= 100; i += 1) last = filter.apply(STILL, i * 20);
    // Two seconds later nearly nothing is left of the 0.3 g.
    expect(Math.abs(last.x)).toBeLessThan(0.02);
  });

  it("starts again after reset()", () => {
    const filter = new GravityFilter();
    filter.apply({ x: 1, y: 1, z: 1 }, 0);
    filter.reset();
    expect(filter.apply({ x: 0.5, y: 0.5, z: 0.5 }, 20)).toEqual({ x: 0, y: 0, z: 0 });
  });
});

describe("removeGravityFromSeries", () => {
  it("keeps the length and every sample's time", () => {
    const series = [0, 20, 40].map((t) => ({ t, x: t / 100, y: 0, z: 1 }));
    expect(removeGravityFromSeries(series).map((s) => s.t)).toEqual([0, 20, 40]);
  });

  it.each([20, 60])(
    "leaves the response spectrum right within 10 %% from 0.1 to 4 s (%i samples a second)",
    (sampleRate) => {
      const periods = [0.1, 0.3, 0.5, 1, 2, 3, 4];
      const raw = shaking(sampleRate);
      const truth = computeResponseSpectrum(raw, periods).sa.x;
      const shown = computeResponseSpectrum(removeGravityFromSeries(raw), periods).sa.x;
      periods.forEach((_, i) => {
        const ratio = (shown[i] ?? 0) / (truth[i] ?? 1);
        expect(ratio).toBeGreaterThan(0.9);
        expect(ratio).toBeLessThan(1.1);
      });
    },
  );
});
