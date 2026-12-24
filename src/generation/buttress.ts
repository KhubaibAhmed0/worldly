/** Precomputed rotation of a peak's buttresses. */
export interface PeakButtress {
  sin3: number;
  cos3: number;
  sin5: number;
  cos5: number;
}

export function createButtress(phase: number): PeakButtress {
  return {
    sin3: Math.sin(phase),
    cos3: Math.cos(phase),
    sin5: Math.sin(phase * 1.7),
    cos5: Math.cos(phase * 1.7),
  };
}

/**
 * Lower bound of how fast a peak falls off, per unit of squared distance: the smallest buttress
 * factor (0.46) times the falloff used by all massifs. Lets callers skip peaks that cannot win.
 */
export const MIN_PEAK_FALLOFF = 0.62;

/**
 * Distance multiplier that varies around a summit, so peaks grow uneven buttresses instead of
 * reading as cones. Uses multiple-angle identities to avoid trigonometry for every vertex.
 */
export function buttressFactor(b: PeakButtress, x: number, z: number, distSq: number): number {
  if (distSq < 1e-9) return 1;
  const inv = 1 / Math.sqrt(distSq);
  const c = x * inv;
  const s = z * inv;
  const c2 = c * c;
  const s2 = s * s;
  const cos3 = c * (4 * c2 - 3);
  const sin3 = s * (3 - 4 * s2);
  const cos5 = c * (c2 * (16 * c2 - 20) + 5);
  const sin5 = s * (s2 * (16 * s2 - 20) + 5);
  return 1 + 0.34 * (sin3 * b.cos3 + cos3 * b.sin3) + 0.2 * (cos5 * b.cos5 + sin5 * b.sin5);
}
