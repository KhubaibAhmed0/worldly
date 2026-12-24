import type { GeneratedRiver, GeneratedWaterfall, WorldSpec } from '../core';

/**
 * Scans generated river paths for steep vertical cliff drops and emits
 * waterfall cascade descriptors for animated water curtains & splash foam.
 */
export function detectWaterfalls(
  rivers: readonly GeneratedRiver[],
  spec: WorldSpec,
): GeneratedWaterfall[] {
  if (!spec.geography.waterEnabled || rivers.length === 0) return [];

  const sizeMeters = spec.dimensions.sizeMeters;
  const maxElev = spec.dimensions.maxElevationMeters;
  const waterfalls: GeneratedWaterfall[] = [];

  for (const river of rivers) {
    const pts = river.points;
    if (pts.length < 4) continue;

    let i = 0;
    while (i < pts.length - 2) {
      const p0 = pts[i]!;
      const p1 = pts[i + 1]!;
      const horiz = Math.hypot((p1.nx - p0.nx) * sizeMeters, (p1.nz - p0.nz) * sizeMeters);
      const drop = (p0.yNorm - p1.yNorm) * maxElev;
      const slope = horiz > 0.1 ? drop / horiz : 0;

      if (slope > 0.42 && drop > 2.6) {
        let j = i + 1;
        while (j < pts.length - 1) {
          const a = pts[j]!;
          const b = pts[j + 1]!;
          const hStep = Math.hypot((b.nx - a.nx) * sizeMeters, (b.nz - a.nz) * sizeMeters);
          const dStep = (a.yNorm - b.yNorm) * maxElev;
          if (hStep > 0.1 && dStep / hStep > 0.32) {
            j++;
          } else {
            break;
          }
        }

        const top = pts[i]!;
        const bottom = pts[j]!;
        const totalDrop = (top.yNorm - bottom.yNorm) * maxElev;
        if (totalDrop >= 10.5) {
          waterfalls.push({
            id: `wf_${river.id}_${waterfalls.length + 1}`,
            riverId: river.id,
            topNx: top.nx,
            topNz: top.nz,
            topYNorm: top.yNorm,
            bottomNx: bottom.nx,
            bottomNz: bottom.nz,
            bottomYNorm: bottom.yNorm,
            widthMeters: Math.max(6, (top.widthMeters + bottom.widthMeters) * 0.45),
            dropMeters: totalDrop,
          });
        }
        i = j + 2;
      } else {
        i++;
      }
    }
  }

  return waterfalls;
}
