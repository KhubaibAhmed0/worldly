import {
  createPrng,
  deriveSeed,
  type BuildingPlacement,
  type GeneratedSettlement,
  type SettlementSpec,
  type WorldSpec,
} from '../core';

export interface SettlementGenerationResult {
  settlements: GeneratedSettlement[];
  settlementMask: Uint8Array;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sampleHeight(heights: Float32Array, res: number, nx: number, nz: number): number {
  const ix = Math.round(clamp(nx, 0, 1) * (res - 1));
  const iz = Math.round(clamp(nz, 0, 1) * (res - 1));
  return heights[iz * res + ix]!;
}

function localSlope(
  heights: Float32Array,
  res: number,
  ix: number,
  iz: number,
  elevScale: number,
  cellMeters: number,
): number {
  const x0 = Math.max(0, ix - 1);
  const x1 = Math.min(res - 1, ix + 1);
  const z0 = Math.max(0, iz - 1);
  const z1 = Math.min(res - 1, iz + 1);
  const dhdx = ((heights[iz * res + x1]! - heights[iz * res + x0]!) * elevScale) / ((x1 - x0) * cellMeters);
  const dhdz = ((heights[z1 * res + ix]! - heights[z0 * res + ix]!) * elevScale) / ((z1 - z0) * cellMeters);
  return Math.hypot(dhdx, dhdz);
}

function findSuitableCenter(
  sSpec: SettlementSpec,
  heights: Float32Array,
  riverMask: Uint8Array,
  spec: WorldSpec,
): { nx: number; nz: number } {
  const res = spec.dimensions.resolution;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const elevScale = spec.dimensions.maxElevationMeters;
  const cellMeters = spec.dimensions.sizeMeters / (res - 1);

  const anchorX = Math.round(clamp(sSpec.position.x, 0.06, 0.94) * (res - 1));
  const anchorZ = Math.round(clamp(sSpec.position.z, 0.06, 0.94) * (res - 1));
  const anchorH = heights[anchorZ * res + anchorX]!;
  const anchorSlope = localSlope(heights, res, anchorX, anchorZ, elevScale, cellMeters);
  const maxSlope = sSpec.constraints?.maxSlope ?? 0.42;

  if (
    anchorH > seaLevel + 0.025 &&
    anchorH < 0.72 &&
    anchorSlope <= maxSlope &&
    riverMask[anchorZ * res + anchorX] === 0
  ) {
    return { nx: anchorX / (res - 1), nz: anchorZ / (res - 1) };
  }

  let bestScore = -Infinity;
  let bestX = anchorX;
  let bestZ = anchorZ;
  const searchRadius = Math.round(res * 0.16);

  for (let dz = -searchRadius; dz <= searchRadius; dz += 2) {
    for (let dx = -searchRadius; dx <= searchRadius; dx += 2) {
      const ix = anchorX + dx;
      const iz = anchorZ + dz;
      if (ix < 4 || ix >= res - 4 || iz < 4 || iz >= res - 4) continue;

      const h = heights[iz * res + ix]!;
      if (h <= seaLevel + 0.022 || h > 0.72) continue;
      if (riverMask[iz * res + ix] === 1) continue;

      const slope = localSlope(heights, res, ix, iz, elevScale, cellMeters);
      const distPenalty = Math.hypot(dx, dz) / searchRadius;
      const coastBonus =
        sSpec.constraints?.preferCoast && h < seaLevel + 0.14 ? 0.45 : 0;
      const slopePenalty = Math.max(0, slope - maxSlope) * 3.0 + slope * 0.6;
      const score = 1.0 + coastBonus - distPenalty * 0.9 - slopePenalty;

      if (score > bestScore) {
        bestScore = score;
        bestX = ix;
        bestZ = iz;
      }
    }
  }

  return { nx: bestX / (res - 1), nz: bestZ / (res - 1) };
}

export function generateSettlements(
  heights: Float32Array,
  riverMask: Uint8Array,
  spec: WorldSpec,
): SettlementGenerationResult {
  const res = spec.dimensions.resolution;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const sizeMeters = spec.dimensions.sizeMeters;
  const cellMeters = sizeMeters / (res - 1);
  const settlementMask = new Uint8Array(res * res);
  const settlements: GeneratedSettlement[] = [];

  for (const sSpec of spec.settlements) {
    const rng = createPrng(deriveSeed(spec.seed, `settlement:${sSpec.id}`));
    const center = findSuitableCenter(sSpec, heights, riverMask, spec);
    const gx = center.nx * (res - 1);
    const gz = center.nz * (res - 1);

    const padRadiusCells = Math.max(3, (sSpec.radiusMeters * 0.72) / cellMeters);
    const blendRadiusCells = padRadiusCells * 1.75;

    // Compute average dry terrain height inside core pad for gentle terracing
    let sumH = 0;
    let sumCount = 0;
    const minX = Math.max(2, Math.floor(gx - blendRadiusCells));
    const maxX = Math.min(res - 3, Math.ceil(gx + blendRadiusCells));
    const minZ = Math.max(2, Math.floor(gz - blendRadiusCells));
    const maxZ = Math.min(res - 3, Math.ceil(gz + blendRadiusCells));

    for (let iz = minZ; iz <= maxZ; iz++) {
      for (let ix = minX; ix <= maxX; ix++) {
        const d = Math.hypot(ix - gx, iz - gz);
        if (d <= padRadiusCells * 0.75) {
          sumH += heights[iz * res + ix]!;
          sumCount++;
        }
      }
    }
    const targetPadY = Math.max(
      seaLevel + 0.03,
      sumCount > 0 ? sumH / sumCount : sampleHeight(heights, res, center.nx, center.nz),
    );

    // Flatten terraced plateau without overwriting deep rivers
    for (let iz = minZ; iz <= maxZ; iz++) {
      for (let ix = minX; ix <= maxX; ix++) {
        const idx = iz * res + ix;
        if (riverMask[idx] === 1) continue;
        const d = Math.hypot(ix - gx, iz - gz);
        if (d > blendRadiusCells) continue;

        if (d <= padRadiusCells * 1.2) {
          settlementMask[idx] = 1;
        }

        if (d <= padRadiusCells) {
          heights[idx] = heights[idx]! * 0.12 + targetPadY * 0.88;
        } else {
          const t = (d - padRadiusCells) / Math.max(blendRadiusCells - padRadiusCells, 0.001);
          const blend = 1 - t * t * (3 - 2 * t);
          heights[idx] = heights[idx]! * (1 - blend) + targetPadY * blend;
        }
      }
    }

    const buildings: BuildingPlacement[] = [];
    const radiusNorm = sSpec.radiusMeters / sizeMeters;
    const placed: Array<{ nx: number; nz: number; clearNorm: number }> = [];

    const canPlace = (nx: number, nz: number, clearMeters: number): boolean => {
      if (nx <= 0.03 || nx >= 0.97 || nz <= 0.03 || nz >= 0.97) return false;
      const ix = Math.round(nx * (res - 1));
      const iz = Math.round(nz * (res - 1));
      if (riverMask[iz * res + ix] === 1) return false;
      const h = heights[iz * res + ix]!;
      if (h <= seaLevel + 0.015) return false;
      const clearNorm = clearMeters / sizeMeters;
      for (const other of placed) {
        if (Math.hypot(nx - other.nx, nz - other.nz) < clearNorm + other.clearNorm) {
          return false;
        }
      }
      return true;
    };

    const addBuilding = (
      kind: BuildingPlacement['kind'],
      nx: number,
      nz: number,
      rotationY: number,
      scaleX: number,
      scaleY: number,
      scaleZ: number,
      clearMeters: number,
    ) => {
      const yNorm = sampleHeight(heights, res, nx, nz);
      buildings.push({ kind, nx, nz, yNorm, rotationY, scaleX, scaleY, scaleZ });
      placed.push({ nx, nz, clearNorm: clearMeters / sizeMeters });
    };

    // 1. Focal civic landmark
    if (sSpec.tier === 'capital') {
      addBuilding('keep', center.nx, center.nz, rng() * Math.PI * 2, 16, 26, 16, 14);
      const hallAngle = rng() * Math.PI * 2;
      const hallDist = radiusNorm * 0.34;
      const hx = center.nx + Math.cos(hallAngle) * hallDist;
      const hz = center.nz + Math.sin(hallAngle) * hallDist;
      if (canPlace(hx, hz, 10)) {
        addBuilding('hall', hx, hz, hallAngle + Math.PI * 0.5, 13, 10, 9, 10);
      }
    } else if (sSpec.tier === 'town') {
      addBuilding('hall', center.nx, center.nz, rng() * Math.PI * 2, 12, 10, 8.5, 10);
    } else if (sSpec.tier === 'village') {
      addBuilding('hall', center.nx, center.nz, rng() * Math.PI * 2, 9.5, 8, 7, 8);
    }

    // 2. Residential & agricultural structures
    const targetHouseCount =
      sSpec.tier === 'capital'
        ? 30
        : sSpec.tier === 'town'
          ? 18
          : sSpec.tier === 'village'
            ? 10
            : 5;

    for (let attempt = 0; attempt < targetHouseCount * 6 && buildings.length < targetHouseCount + 2; attempt++) {
      const angle = rng() * Math.PI * 2;
      const distFrac = 0.22 + Math.sqrt(rng()) * (sSpec.fortified ? 0.58 : 0.72);
      const bx = center.nx + Math.cos(angle) * radiusNorm * distFrac;
      const bz = center.nz + Math.sin(angle) * radiusNorm * distFrac;
      const isBarn = distFrac > 0.62 && rng() < 0.32;
      const w = isBarn ? 9 + rng() * 3 : 6 + rng() * 3.5;
      const d = isBarn ? 6.5 + rng() * 2 : 5.5 + rng() * 2.5;
      const h = isBarn ? 6.5 + rng() * 1.5 : 6 + rng() * 3.5;

      if (!canPlace(bx, bz, Math.max(w, d) * 0.85)) continue;
      addBuilding(
        isBarn ? 'barn' : 'house',
        bx,
        bz,
        angle + Math.PI * 0.5 + (rng() - 0.5) * 0.4,
        w,
        h,
        d,
        Math.max(w, d) * 0.75,
      );
    }

    // 3. Fortified stone curtain wall + corner watchtowers (leaving 2 gate openings)
    if (sSpec.fortified) {
      const wallSides = sSpec.tier === 'capital' ? 12 : 8;
      const wallRadiusNorm = radiusNorm * 0.88;
      const gateIndices = new Set([0, Math.floor(wallSides / 2)]);

      for (let i = 0; i < wallSides; i++) {
        const a0 = (i / wallSides) * Math.PI * 2;
        const a1 = ((i + 1) / wallSides) * Math.PI * 2;
        const tx = center.nx + Math.cos(a0) * wallRadiusNorm;
        const tz = center.nz + Math.sin(a0) * wallRadiusNorm;
        const th = sampleHeight(heights, res, tx, tz);
        if (th > seaLevel + 0.01) {
          buildings.push({
            kind: 'tower',
            nx: tx,
            nz: tz,
            yNorm: th,
            rotationY: a0,
            scaleX: 6.5,
            scaleY: 16,
            scaleZ: 6.5,
          });
        }

        if (gateIndices.has(i)) continue;

        const nx1 = center.nx + Math.cos(a1) * wallRadiusNorm;
        const nz1 = center.nz + Math.sin(a1) * wallRadiusNorm;
        const mx = (tx + nx1) * 0.5;
        const mz = (tz + nz1) * 0.5;
        const mh = sampleHeight(heights, res, mx, mz);
        if (mh <= seaLevel + 0.01) continue;

        const segLenMeters = Math.hypot((nx1 - tx) * sizeMeters, (nz1 - tz) * sizeMeters);
        const wallRot = Math.atan2(nx1 - tx, nz1 - tz);
        buildings.push({
          kind: 'wall_segment',
          nx: mx,
          nz: mz,
          yNorm: mh,
          rotationY: wallRot,
          scaleX: 3.4,
          scaleY: 10.5,
          scaleZ: segLenMeters * 0.94,
        });
      }
    }

    settlements.push({
      id: sSpec.id,
      name: sSpec.name,
      tier: sSpec.tier,
      fortified: sSpec.fortified,
      center: {
        nx: center.nx,
        nz: center.nz,
        yNorm: sampleHeight(heights, res, center.nx, center.nz),
      },
      radiusMeters: sSpec.radiusMeters,
      buildings,
    });
  }

  return { settlements, settlementMask };
}
