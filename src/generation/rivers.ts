import {
  computeWorldScaleMetrics,
  createPrng,
  deriveSeed,
  type GeneratedRiver,
  type RiverPoint,
  type RiverSpec,
  type WorldSpec,
} from '../core';
import type { GeoRegionField, InternalGeoRegion } from './regions';

export interface RiverGenerationResult {
  rivers: GeneratedRiver[];
  riverMask: Uint8Array;
}

const DX8 = [-1, 0, 1, -1, 1, -1, 0, 1] as const;
const DZ8 = [-1, -1, -1, 0, 0, 1, 1, 1] as const;
const DIST8 = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2] as const;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sampleBilinear(grid: Float32Array, res: number, nx: number, nz: number): number {
  const fx = clamp(nx * (res - 1), 0, res - 1);
  const fz = clamp(nz * (res - 1), 0, res - 1);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(res - 1, x0 + 1);
  const z1 = Math.min(res - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;

  const h00 = grid[z0 * res + x0]!;
  const h10 = grid[z0 * res + x1]!;
  const h01 = grid[z1 * res + x0]!;
  const h11 = grid[z1 * res + x1]!;
  return (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
}

function chaikinSmooth(
  pts: Array<{ nx: number; nz: number }>,
  passes: number,
): Array<{ nx: number; nz: number }> {
  let current = pts;
  for (let p = 0; p < passes; p++) {
    if (current.length < 3) break;
    const next: Array<{ nx: number; nz: number }> = [current[0]!];
    for (let i = 0; i < current.length - 1; i++) {
      const a = current[i]!;
      const b = current[i + 1]!;
      next.push({ nx: a.nx * 0.75 + b.nx * 0.25, nz: a.nz * 0.75 + b.nz * 0.25 });
      next.push({ nx: a.nx * 0.25 + b.nx * 0.75, nz: a.nz * 0.25 + b.nz * 0.75 });
    }
    next.push(current[current.length - 1]!);
    current = next;
  }
  return current;
}

function worldMetersToNorm(wx: number, wz: number, sizeMeters: number): { x: number; z: number } {
  return {
    x: clamp(wx / sizeMeters + 0.5, 0.04, 0.96),
    z: clamp(wz / sizeMeters + 0.5, 0.04, 0.96),
  };
}

function buildSynthesizedRivers(
  heights: Float32Array,
  flowAccumulation: Float32Array | undefined,
  spec: WorldSpec,
  regionField?: GeoRegionField,
): RiverSpec[] {
  const result: RiverSpec[] = [...spec.rivers];
  if (!spec.geography.waterEnabled) return result;

  const sizeMeters = spec.dimensions.sizeMeters;
  const res = spec.dimensions.resolution;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const category = spec.geography.category;

  // 1. World-space anchored core stream for landscape presets that do not hardcode normalized spec rivers
  if (result.length === 0 && category !== 'desert' && category !== 'island') {
    if (category === 'alpine') {
      result.push({
        id: 'riv_core_glacier_falls',
        name: 'Glacier Falls Stream',
        source: worldMetersToNorm(205, -155, sizeMeters),
        target: worldMetersToNorm(-12, 78, sizeMeters),
        widthMeters: 15,
        depthMeters: 4.5,
        locked: false,
      });
    } else if (category === 'temperate') {
      result.push({
        id: 'riv_core_emerald',
        name: 'Emerald River',
        source: worldMetersToNorm(0, -295, sizeMeters),
        target: worldMetersToNorm(12, Math.min(sizeMeters * 0.44, 480), sizeMeters),
        widthMeters: 22,
        depthMeters: 5.5,
        locked: false,
      });
    } else if (category === 'tropical') {
      result.push({
        id: 'riv_core_jade_cascade',
        name: 'Jade Cascade',
        source: worldMetersToNorm(75, -225, sizeMeters),
        target: worldMetersToNorm(-32, Math.min(sizeMeters * 0.42, 340), sizeMeters),
        widthMeters: 18,
        depthMeters: 5.0,
        locked: false,
      });
    }
  }

  // 2. Expanded regional watershed rivers for Medium / Large / Very Large worlds
  if (!regionField || sizeMeters <= 1152) return result;

  const metrics = computeWorldScaleMetrics(sizeMeters);
  const targetTotal = metrics.targetRiverCount;
  if (result.length >= targetTotal) return result;

  const outerRegions = regionField.visibleRegions.filter((r) => !r.isCore);
  if (outerRegions.length === 0) return result;

  const sourceRegions = outerRegions.filter(
    (r) =>
      r.type === 'mountain_range' ||
      r.type === 'snow_highlands' ||
      r.type === 'rocky_highlands' ||
      r.type === 'plateau' ||
      r.type === 'forested_hills',
  );
  const sinkRegions = regionField.visibleRegions.filter(
    (r) =>
      r.type === 'lakeside' ||
      r.type === 'river_basin' ||
      r.type === 'alpine_valley' ||
      r.type === 'coastal',
  );

  const existingSourcesWx: Array<{ wx: number; wz: number }> = result.map((r) => ({
    wx: (r.source.x - 0.5) * sizeMeters,
    wz: (r.source.z - 0.5) * sizeMeters,
  }));

  const minSourceSpacingMeters = 420;
  const candidatePool: InternalGeoRegion[] =
    sourceRegions.length > 0 ? sourceRegions : outerRegions;

  for (const reg of candidatePool) {
    if (result.length >= targetTotal) break;
    const rng = createPrng(deriveSeed(spec.seed, `river_synth:${reg.id}`));

    // Search locally inside this highland region for a high-altitude springhead
    const centerIx = Math.round(clamp(reg.nx, 0.08, 0.92) * (res - 1));
    const centerIz = Math.round(clamp(reg.nz, 0.08, 0.92) * (res - 1));
    const searchCells = Math.max(4, Math.round((reg.radiusMeters * 0.45 / sizeMeters) * (res - 1)));
    let bestH = -1;
    let bestIx = centerIx;
    let bestIz = centerIz;

    for (let dz = -searchCells; dz <= searchCells; dz += 2) {
      const iz = centerIz + dz;
      if (iz < 4 || iz >= res - 4) continue;
      for (let dx = -searchCells; dx <= searchCells; dx += 2) {
        const ix = centerIx + dx;
        if (ix < 4 || ix >= res - 4) continue;
        const idx = iz * res + ix;
        const h = heights[idx]!;
        const flow = flowAccumulation ? flowAccumulation[idx]! : 0;
        const score = h + flow * 0.08;
        if (h > seaLevel + 0.16 && score > bestH) {
          bestH = score;
          bestIx = ix;
          bestIz = iz;
        }
      }
    }

    if (bestH < 0) continue;

    const srcNx = bestIx / (res - 1);
    const srcNz = bestIz / (res - 1);
    const srcWx = (srcNx - 0.5) * sizeMeters;
    const srcWz = (srcNz - 0.5) * sizeMeters;

    const tooClose = existingSourcesWx.some(
      (s) => Math.hypot(s.wx - srcWx, s.wz - srcWz) < minSourceSpacingMeters,
    );
    if (tooClose) continue;

    // Choose nearest downhill sink basin (lakeside / river_basin / alpine_valley / coastal)
    let bestSink: InternalGeoRegion | null = null;
    let bestSinkScore = Infinity;
    for (const sink of sinkRegions) {
      if (sink.id === reg.id) continue;
      const dist = Math.hypot(sink.centerWx - srcWx, sink.centerWz - srcWz);
      if (dist < 260 || dist > 1750) continue;
      const sinkIx = Math.round(clamp(sink.nx, 0.04, 0.96) * (res - 1));
      const sinkIz = Math.round(clamp(sink.nz, 0.04, 0.96) * (res - 1));
      const sinkH = heights[sinkIz * res + sinkIx]!;
      if (sinkH >= heights[bestIz * res + bestIx]! - 0.04) continue;
      const bonus = sink.type === 'lakeside' ? 0.78 : sink.type === 'river_basin' ? 0.86 : 1.0;
      const weighted = dist * bonus;
      if (weighted < bestSinkScore) {
        bestSinkScore = weighted;
        bestSink = sink;
      }
    }

    existingSourcesWx.push({ wx: srcWx, wz: srcWz });
    result.push({
      id: `riv_auto_${reg.cellX}_${reg.cellZ}`,
      name: `${reg.name.split(' ')[0]} Stream`,
      source: { x: clamp(srcNx, 0.05, 0.95), z: clamp(srcNz, 0.05, 0.95) },
      target: bestSink
        ? { x: clamp(bestSink.nx, 0.05, 0.95), z: clamp(bestSink.nz, 0.05, 0.95) }
        : undefined,
      widthMeters: Math.round(13 + rng() * 11),
      depthMeters: Math.round((3.8 + rng() * 2.4) * 10) / 10,
      locked: false,
    });
  }

  return result;
}

export function generateRivers(
  heights: Float32Array,
  waterLevel: Float32Array,
  spec: WorldSpec,
  regionField?: GeoRegionField,
  flowAccumulation?: Float32Array,
): RiverGenerationResult {
  const res = spec.dimensions.resolution;
  const riverMask = new Uint8Array(res * res);
  if (!spec.geography.waterEnabled) {
    return { rivers: [], riverMask };
  }

  const riverSpecs = buildSynthesizedRivers(heights, flowAccumulation, spec, regionField);
  if (riverSpecs.length === 0) {
    return { rivers: [], riverMask };
  }

  const seaLevel = spec.dimensions.seaLevelNormalized;
  const maxElev = spec.dimensions.maxElevationMeters;
  const sizeMeters = spec.dimensions.sizeMeters;
  const rivers: GeneratedRiver[] = [];

  for (const rSpec of riverSpecs) {
    let cx = Math.round(clamp(rSpec.source.x, 0.03, 0.97) * (res - 1));
    let cz = Math.round(clamp(rSpec.source.z, 0.03, 0.97) * (res - 1));

    if (heights[cz * res + cx]! <= seaLevel + 0.01) {
      let bestH = heights[cz * res + cx]!;
      let bestX = cx;
      let bestZ = cz;
      const searchR = Math.round(res * 0.12);
      for (let dz = -searchR; dz <= searchR; dz += 2) {
        for (let dx = -searchR; dx <= searchR; dx += 2) {
          const nx = cx + dx;
          const nz = cz + dz;
          if (nx < 2 || nx >= res - 2 || nz < 2 || nz >= res - 2) continue;
          const h = heights[nz * res + nx]!;
          if (h > bestH) {
            bestH = h;
            bestX = nx;
            bestZ = nz;
          }
        }
      }
      cx = bestX;
      cz = bestZ;
    }

    const visited = new Uint8Array(res * res);
    const rawPts: Array<{ nx: number; nz: number }> = [{ nx: cx / (res - 1), nz: cz / (res - 1) }];
    visited[cz * res + cx] = 1;

    const targetX = rSpec.target ? rSpec.target.x * (res - 1) : null;
    const targetZ = rSpec.target ? rSpec.target.z * (res - 1) : null;
    const maxSteps = res * 3;
    let prevDirX = 0;
    let prevDirZ = 0;

    for (let step = 0; step < maxSteps; step++) {
      const curIdx = cz * res + cx;
      const curH = waterLevel[curIdx]!;
      if (step > 5 && heights[curIdx]! <= seaLevel) break;
      // Merge cleanly as a tributary into an already-carved river channel
      if (step > 8 && riverMask[curIdx] === 1) break;
      if (cx <= 1 || cx >= res - 2 || cz <= 1 || cz >= res - 2) break;

      let bestScore = -Infinity;
      let bestNx = -1;
      let bestNz = -1;

      const toTargetX = targetX !== null ? targetX - cx : 0;
      const toTargetZ = targetZ !== null ? targetZ - cz : 0;
      const toTargetLen = Math.hypot(toTargetX, toTargetZ);
      if (toTargetLen > 0 && toTargetLen < 2.2 && step > 10) break;

      for (let n = 0; n < 8; n++) {
        const nx = cx + DX8[n]!;
        const nz = cz + DZ8[n]!;
        const nIdx = nz * res + nx;
        if (visited[nIdx] === 1) continue;

        const nh = waterLevel[nIdx]!;
        const slopeDrop = (curH - nh) / DIST8[n]!;
        const dirX = DX8[n]! / DIST8[n]!;
        const dirZ = DZ8[n]! / DIST8[n]!;

        const momentum = (dirX * prevDirX + dirZ * prevDirZ) * 0.0025;
        let targetBias = 0;
        if (toTargetLen > 2) {
          targetBias = ((dirX * toTargetX + dirZ * toTargetZ) / toTargetLen) * 0.0065;
        }
        const mergeBonus = step > 8 && riverMask[nIdx] === 1 && nh <= curH ? 0.004 : 0;

        const score = slopeDrop + momentum + targetBias + mergeBonus;
        if (score > bestScore) {
          bestScore = score;
          bestNx = nx;
          bestNz = nz;
        }
      }

      if (bestNx < 0) break;
      const segLen = Math.hypot(bestNx - cx, bestNz - cz);
      prevDirX = (bestNx - cx) / segLen;
      prevDirZ = (bestNz - cz) / segLen;
      cx = bestNx;
      cz = bestNz;
      visited[cz * res + cx] = 1;
      rawPts.push({ nx: cx / (res - 1), nz: cz / (res - 1) });
    }

    if (rawPts.length < 4) continue;

    const decimated: Array<{ nx: number; nz: number }> = [];
    for (let i = 0; i < rawPts.length; i += 2) {
      decimated.push(rawPts[i]!);
    }
    if (decimated[decimated.length - 1] !== rawPts[rawPts.length - 1]) {
      decimated.push(rawPts[rawPts.length - 1]!);
    }
    const smoothed = chaikinSmooth(decimated, 2);

    const profileY = new Float32Array(smoothed.length);
    for (let i = 0; i < smoothed.length; i++) {
      const p = smoothed[i]!;
      const sampled = sampleBilinear(heights, res, p.nx, p.nz);
      if (i === 0) {
        profileY[i] = Math.max(seaLevel, sampled);
      } else {
        profileY[i] = Math.max(seaLevel * 0.99, Math.min(profileY[i - 1]!, sampled));
      }
    }

    const carveTargets = new Float32Array(heights.length).fill(Infinity);
    const cellMeters = sizeMeters / (res - 1);
    const maxDepthNorm = rSpec.depthMeters / maxElev;
    const points: RiverPoint[] = [];

    for (let i = 0; i < smoothed.length; i++) {
      const p = smoothed[i]!;
      const progress = i / Math.max(1, smoothed.length - 1);
      const localWidth = rSpec.widthMeters * (0.48 + 0.72 * progress);
      const halfWidthCells = Math.max(1.2, (localWidth * 0.5) / cellMeters);
      const bankRadiusCells = halfWidthCells * 2.25;
      const surfaceY = profileY[i]!;
      const bedY = Math.max(0.01, surfaceY - maxDepthNorm * (0.65 + 0.35 * progress));

      const gx = p.nx * (res - 1);
      const gz = p.nz * (res - 1);
      const minX = Math.max(1, Math.floor(gx - bankRadiusCells));
      const maxX = Math.min(res - 2, Math.ceil(gx + bankRadiusCells));
      const minZ = Math.max(1, Math.floor(gz - bankRadiusCells));
      const maxZ = Math.min(res - 2, Math.ceil(gz + bankRadiusCells));

      for (let iz = minZ; iz <= maxZ; iz++) {
        for (let ix = minX; ix <= maxX; ix++) {
          const dist = Math.hypot(ix - gx, iz - gz);
          if (dist > bankRadiusCells) continue;
          const idx = iz * res + ix;
          if (dist <= halfWidthCells * 1.15) riverMask[idx] = 1;

          const t = dist / bankRadiusCells;
          const blend = 1 - t * t * (3 - 2 * t);
          const curH = heights[idx]!;
          const desired = dist <= halfWidthCells ? bedY : surfaceY + (curH - surfaceY) * 0.4;
          const candidate = curH * (1 - blend) + desired * blend;
          if (candidate < carveTargets[idx]!) {
            carveTargets[idx] = candidate;
          }
        }
      }

      points.push({
        nx: p.nx,
        nz: p.nz,
        yNorm: Math.max(seaLevel + 0.001, surfaceY - maxDepthNorm * 0.22),
        widthMeters: localWidth,
      });
    }

    for (let i = 0; i < heights.length; i++) {
      if (carveTargets[i]! < heights[i]!) {
        heights[i] = clamp(carveTargets[i]!, 0, 1);
      }
    }

    rivers.push({
      id: rSpec.id,
      name: rSpec.name,
      widthMeters: rSpec.widthMeters,
      depthMeters: rSpec.depthMeters,
      points,
    });
  }

  return { rivers, riverMask };
}
