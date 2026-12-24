import type { GeneratedWorld } from '../../core';

/** Terrain height at a map position (0 to 1 on both axes), interpolated between grid points. */
export function sampleTerrainHeightNormalized(world: GeneratedWorld, nx: number, nz: number): number {
  const { resolution, heights } = world.terrain;
  const fx = Math.max(0, Math.min(resolution - 1, nx * (resolution - 1)));
  const fz = Math.max(0, Math.min(resolution - 1, nz * (resolution - 1)));
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(resolution - 1, x0 + 1);
  const z1 = Math.min(resolution - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;

  const h00 = heights[z0 * resolution + x0] ?? 0;
  const h10 = heights[z0 * resolution + x1] ?? 0;
  const h01 = heights[z1 * resolution + x0] ?? 0;
  const h11 = heights[z1 * resolution + x1] ?? 0;

  return (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
}
