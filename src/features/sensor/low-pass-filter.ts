import type { AccelerometerVector, SensorSample } from "./types";

/**
 * Takes gravity out of the phone's readings: a slow average of each axis is
 * the gravity estimate, and what is left after subtracting it is the motion.
 *
 *   gravity = gravity + weight * (raw - gravity)
 *   motion  = raw - gravity
 *
 * As a filter this is a first-order high-pass. Its corner is 0.1 Hz (owner,
 * 2026-12-27): shaking with periods up to several seconds passes nearly
 * whole, so the response spectrum is right up to 4 s. The price is that the
 * lines need about five seconds to settle after the phone is turned.
 *
 * Until then it was a fixed 0.8 per sample (the starting value in Android's
 * sensor guide), which cut from about 2 Hz on a 50/s phone: only 44 % of
 * 1 Hz shaking was left, and a different share on every phone. The weight
 * therefore follows the time between two samples, not their number.
 */
export const GRAVITY_CORNER_HZ = 0.1;
const TIME_CONSTANT_S = 1 / (2 * Math.PI * GRAVITY_CORNER_HZ);

export class GravityFilter {
  private gravity: AccelerometerVector | null = null;
  private lastMs = 0;
  /** Seconds the estimate rests on so far, up to the time constant. */
  private heardS = 0;

  /**
   * Feeds one raw sample taken at `atMs`, returns the motion. The first
   * sample is the first gravity estimate (motion 0): a phone at rest already
   * reads about 1 g. While the estimate rests on less than one time constant
   * it is the plain average of what was heard, so a first sample taken in
   * the middle of a shake is soon outweighed. Samples with the same time (a
   * burst) add nothing until the clock moves on.
   */
  apply(raw: AccelerometerVector, atMs: number): AccelerometerVector {
    if (!this.gravity) {
      this.gravity = { x: raw.x, y: raw.y, z: raw.z };
      this.lastMs = atMs;
      return { x: 0, y: 0, z: 0 };
    }
    const stepS = Math.max(0, (atMs - this.lastMs) / 1000);
    this.lastMs = atMs;
    this.heardS += stepS;
    const settled = 1 - Math.exp(-stepS / TIME_CONSTANT_S);
    const average = this.heardS > 0 ? stepS / (this.heardS + stepS) : 0;
    const weight = this.heardS < TIME_CONSTANT_S ? Math.max(settled, average) : settled;

    const { gravity } = this;
    gravity.x += weight * (raw.x - gravity.x);
    gravity.y += weight * (raw.y - gravity.y);
    gravity.z += weight * (raw.z - gravity.z);
    return { x: raw.x - gravity.x, y: raw.y - gravity.y, z: raw.z - gravity.z };
  }

  reset(): void {
    this.gravity = null;
    this.heardS = 0;
  }
}

/** The same filter over a finished series, each sample at its own time. */
export function removeGravityFromSeries(
  samples: readonly SensorSample[],
): SensorSample[] {
  const filter = new GravityFilter();
  return samples.map((sample) => ({ ...filter.apply(sample, sample.t), t: sample.t }));
}
