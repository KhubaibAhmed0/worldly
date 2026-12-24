import { SCATTER_KIND, type GeneratedWorld } from '../../core';

export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
}

const YAWS = 24;
const RADII = [0.06, 0.16, 0.27, 0.36, 0.45] as const;
const LIFTS = [34, 62] as const;
const FAN = [-0.5, -0.4, -0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3, 0.4, 0.5] as const;
const STEP_METERS = 13;
const TALL_KINDS: ReadonlySet<number> = new Set([
  SCATTER_KIND.PINE,
  SCATTER_KIND.OAK,
  SCATTER_KIND.PALM,
  SCATTER_KIND.BIRCH,
]);

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Picks an opening viewpoint by scoring candidate cameras around the world's center. Good views
 * have a clear foreground, a raised skyline, plenty of visible ground and water, and sunlit slopes.
 */
export function findVista(world: GeneratedWorld, sunAzimuthDeg: number): CameraPose {
  const { resolution: res, sizeMeters: size, maxElevationMeters: maxElev, heights, waterLevel, waterDepth } =
    world.terrain;
  const span = Math.min(size, 1520);
  const half = size * 0.5;
  const cell = size / (res - 1);
  const sunX = Math.sin((sunAzimuthDeg * Math.PI) / 180);
  const sunZ = Math.cos((sunAzimuthDeg * Math.PI) / 180);

  const indexAt = (x: number, z: number): number => {
    const ix = Math.round(((x + half) / size) * (res - 1));
    const iz = Math.round(((z + half) / size) * (res - 1));
    if (ix < 1 || iz < 1 || ix > res - 2 || iz > res - 2) return -1;
    return iz * res + ix;
  };
  const surfaceAt = (idx: number): number => Math.max(heights[idx]!, waterLevel[idx]!) * maxElev;

  const trees: Array<{ x: number; z: number; top: number }> = [];
  const { scatter } = world;
  for (let i = 0; i < scatter.count; i++) {
    if (!TALL_KINDS.has(scatter.kinds[i]!)) continue;
    trees.push({
      x: (scatter.nx[i]! - 0.5) * size,
      z: (scatter.nz[i]! - 0.5) * size,
      top: scatter.yNorm[i]! * maxElev + scatter.scale[i]! * 15,
    });
  }

  let bestScore = -Infinity;
  let best: CameraPose = {
    position: [span * 0.3, maxElev, span * 0.4],
    target: [0, maxElev * 0.3, 0],
  };

  for (let yaw = 0; yaw < YAWS; yaw++) {
    const angle = (yaw / YAWS) * Math.PI * 2;
    const outX = Math.sin(angle);
    const outZ = Math.cos(angle);
    for (const radius of RADII) {
      const cx = outX * radius * span;
      const cz = outZ * radius * span;
      const camIdx = indexAt(cx, cz);
      if (camIdx < 0) continue;
      const overWater = waterDepth[camIdx]! > 0.002;

      const nearby = trees.filter((t) => (t.x - cx) ** 2 + (t.z - cz) ** 2 < 95 * 95);
      for (const lift of LIFTS) {
        const cy = surfaceAt(camIdx) + lift;
        let blocked = 0;
        let skyline = 0;
        let skylinePeak = -1;
        let visible = 0;
        let water = 0;
        // Closer ground fills more of the screen, so it counts for more
        let lit = 0;
        let land = 0;
        let steepNear = 0;
        let samples = 0;
        let foreground = 0;
        let nearVisible = 0;
        let nearWater = 0;

        for (const offset of FAN) {
          const dirAngle = angle + Math.PI + offset;
          const dx = Math.sin(dirAngle);
          const dz = Math.cos(dirAngle);
          let horizon = -Infinity;
          for (let d = STEP_METERS * 2; d < span * 1.25; d += STEP_METERS) {
            const idx = indexAt(cx + dx * d, cz + dz * d);
            if (idx < 0) break;
            const tangent = (surfaceAt(idx) - cy) / d;
            samples++;
            if (tangent <= horizon) continue;
            horizon = tangent;
            if (d < 260 && tangent > -0.06) {
              blocked++;
              break;
            }
            visible++;
            if (d < 170 && waterDepth[idx]! <= 0.002) foreground++;
            if (d < 400) nearVisible++;
            if (waterDepth[idx]! > 0.002) {
              if (d < 400) nearWater++;
              water++;
              continue;
            }
            const gradX = ((heights[idx + 1]! - heights[idx - 1]!) * maxElev) / (2 * cell);
            const gradZ = ((heights[idx + res]! - heights[idx - res]!) * maxElev) / (2 * cell);
            const weight = 1 / (d + 90);
            // Positive when the slope faces the sun's compass direction
            const facing = -(gradX * sunX + gradZ * sunZ);
            land += weight;
            lit += weight * (facing > 0 ? 1 : facing > -0.25 ? 0.7 : 0);
            if (d < 330 && Math.hypot(gradX, gradZ) > 0.75) steepNear++;
          }
          const clamped = Math.max(-0.3, horizon);
          skyline += clamped;
          skylinePeak = Math.max(skylinePeak, clamped);
        }

        let treeBlock = 0;
        for (const t of nearby) {
          const tx = t.x - cx;
          const tz = t.z - cz;
          const forward = -(tx * outX + tz * outZ);
          const side = Math.abs(tx * outZ - tz * outX);
          if (Math.hypot(tx, tz) < 14) treeBlock += 3;
          else if (forward > 0 && side < forward * 0.6 + 6 && t.top > cy - forward * 0.12) treeBlock++;
        }

        const visibleShare = visible / Math.max(1, samples);
        const waterShare = water / Math.max(1, visible);
        const meanSkyline = skyline / FAN.length;
        const score =
          visibleShare * 1.9 +
          smoothstep(0, 0.45, foreground / (FAN.length * 11)) * 1.9 +
          smoothstep(-0.03, 0.14, meanSkyline) * 0.8 +
          smoothstep(0, 0.16, waterShare) * 0.55 -
          smoothstep(0.15, 0.65, nearWater / Math.max(1, nearVisible)) * 2.6 -
          (overWater ? 1.6 : 0) +
          (land > 0 ? lit / land : 0) * 2.4 -
          (steepNear / Math.max(1, nearVisible)) * 2.2 +
          smoothstep(-0.02, 0.26, skylinePeak) * 1.5 +
          smoothstep(0.02, 0.12, skylinePeak - meanSkyline) * 0.45 -
          smoothstep(0.3, 0.5, skylinePeak) * 0.8 -
          (blocked / FAN.length) * 8 -
          Math.min(treeBlock, 6) * 0.35;

        if (score > bestScore) {
          bestScore = score;
          // Aim slightly below the horizon, tilting up for tall skylines
          const pitch = Math.max(-0.2, Math.min(-0.04, -0.15 + skylinePeak * 0.42));
          // Orbit around the ground in view, so zooming in never dives beneath the terrain
          let reach = 60;
          while (reach < span * 0.45) {
            const idx = indexAt(cx - outX * reach, cz - outZ * reach);
            if (idx < 0 || surfaceAt(idx) >= cy + pitch * reach) break;
            reach += STEP_METERS;
          }
          best = {
            position: [cx, cy, cz],
            target: [cx - outX * reach, cy + pitch * reach, cz - outZ * reach],
          };
        }
      }
    }
  }
  return best;
}
