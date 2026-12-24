import { createNoise2D } from 'simplex-noise';
import {
  BIOME_INDEX_BY_ID,
  SCATTER_KIND,
  createPrng,
  deriveSeed,
  hashString,
  type ScatterBuffer,
  type WorldSpec,
} from '../core';
import { evaluateRegionWeight, type RegionalClimateMaps } from './terrain';

export interface ScatterInput {
  heights: Float32Array;
  slopes: Float32Array;
  waterDepth: Float32Array;
  moisture: Float32Array;
  temperature: Float32Array;
  biomes: Uint8Array;
  riverMask: Uint8Array;
  roadMask: Uint8Array;
  settlementMask: Uint8Array;
  regionalMaps?: RegionalClimateMaps;
}

const MAX_INSTANCES = 24000;

function cellHash01(seedHash: number, cx: number, cz: number, channel: number): number {
  let h = (seedHash ^ Math.imul(cx, 374761393) ^ Math.imul(cz, 668265263) ^ Math.imul(channel, 2147483647)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function generateScatter(input: ScatterInput, spec: WorldSpec): ScatterBuffer {
  const res = spec.dimensions.resolution;
  const sizeMeters = spec.dimensions.sizeMeters;
  const half = sizeMeters * 0.5;
  const waterEnabled = spec.geography.waterEnabled;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const category = spec.geography.category;

  const seedHash = hashString(deriveSeed(spec.seed, 'vegetation_scatter'));
  const forestClusterNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'forest_clusters')));
  const rockClusterNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'rock_clusters')));

  // Physical spacing grows sublinearly with world size so expanded worlds gain genuinely more
  // vegetation and rock clusters while staying smoothly inside RX 570 4GB instancing budgets.
  const pitchMeters = Math.max(12, Math.min(24, 10 + sizeMeters * 0.0036));
  const maxIndex = Math.floor((half - pitchMeters) / pitchMeters);

  const kindsList: number[] = [];
  const nxList: number[] = [];
  const nzList: number[] = [];
  const yList: number[] = [];
  const scaleList: number[] = [];
  const rotList: number[] = [];

  const push = (kind: number, nx: number, nz: number, y: number, scale: number, rotRoll: number) => {
    kindsList.push(kind);
    nxList.push(nx);
    nzList.push(nz);
    yList.push(y);
    scaleList.push(scale);
    rotList.push(rotRoll * Math.PI * 2);
  };
  // Objects on knife-edge summits seem to float once distant terrain is simplified
  const summitDrop = 4 / spec.dimensions.maxElevationMeters;
  const onSummit = (idx: number): boolean => {
    const x = idx % res;
    const z = (idx - x) / res;
    if (x < 2 || z < 2 || x > res - 3 || z > res - 3) return false;
    const h = input.heights;
    const around = (h[idx - 2]! + h[idx + 2]! + h[idx - 2 * res]! + h[idx + 2 * res]!) * 0.25;
    return h[idx]! - around > summitDrop;
  };
  const blocked = (idx: number): boolean =>
    onSummit(idx) ||
    (waterEnabled && (input.heights[idx]! <= seaLevel + 0.01 || input.waterDepth[idx]! > 0.002)) ||
    input.riverMask[idx] === 1 ||
    input.roadMask[idx] === 1 ||
    input.settlementMask[idx] === 1;

  const vegMultMap = input.regionalMaps?.vegetationMultiplier;
  const rockDensityMap = input.regionalMaps?.rockDensity;

  for (let cz = -maxIndex; cz <= maxIndex && kindsList.length < MAX_INSTANCES; cz++) {
    for (let cx = -maxIndex; cx <= maxIndex && kindsList.length < MAX_INSTANCES; cx++) {
      const jx = (cellHash01(seedHash, cx, cz, 1) - 0.5) * 0.74;
      const jz = (cellHash01(seedHash, cx, cz, 2) - 0.5) * 0.74;
      const wx = (cx + jx) * pitchMeters;
      const wz = (cz + jz) * pitchMeters;

      const nx = wx / sizeMeters + 0.5;
      const nz = wz / sizeMeters + 0.5;
      if (nx <= 0.015 || nx >= 0.985 || nz <= 0.015 || nz >= 0.985) continue;

      const ix = Math.round(nx * (res - 1));
      const iz = Math.round(nz * (res - 1));
      const idx = iz * res + ix;

      const h = input.heights[idx]!;
      if (blocked(idx)) continue;

      const slope = input.slopes[idx]!;
      const biome = input.biomes[idx]!;
      const moisture = input.moisture[idx]!;
      const temperature = input.temperature[idx]!;
      const regVegMult = vegMultMap ? vegMultMap[idx]! : 1.0;
      const regRockMult = rockDensityMap ? rockDensityMap[idx]! : 1.0;

      // Coherent world-space groves & geological rock-outcrop clusters (avoids uniform grid noise)
      const groveField = (forestClusterNoise(wx * 0.0048, wz * 0.0048) + 1) * 0.5;
      const groveDetail = (forestClusterNoise(wx * 0.014 + 7.1, wz * 0.014 - 4.3) + 1) * 0.5;
      const groveMask = groveField * 0.72 + groveDetail * 0.28;
      const rockField = (rockClusterNoise(wx * 0.0062, wz * 0.0062) + 1) * 0.5;

      let regionDensityBoost = 0;
      for (let r = 0; r < spec.regions.length; r++) {
        const reg = spec.regions[r]!;
        if (reg.vegetationDensity === undefined) continue;
        const w = evaluateRegionWeight(reg, nx, nz);
        if (w > 0.1) {
          regionDensityBoost = Math.max(regionDensityBoost, reg.vegetationDensity * w);
        }
      }

      const roll = cellHash01(seedHash, cx, cz, 3);
      const spawnRoll = cellHash01(seedHash, cx, cz, 4);
      const scaleRoll = cellHash01(seedHash, cx, cz, 5);
      const rotRoll = cellHash01(seedHash, cx, cz, 6);

      let spawnChance = 0;
      let chosenKind: number = SCATTER_KIND.OAK;

      if (category === 'desert') {
        if (slope > 0.78 || h > 0.64) continue;
        // Plants gather in patches on gentle ground; loose rock belongs to the debris pass below
        const patch = groveMask > 0.54 ? 1 : groveMask > 0.42 ? 0.35 : 0.06;
        spawnChance = slope < 0.3 ? 0.42 * patch : 0.05 * patch;
        chosenKind =
          roll < 0.3 ? SCATTER_KIND.CACTUS : roll < 0.94 ? SCATTER_KIND.DRY_SHRUB : SCATTER_KIND.ROCK;
      } else if (biome === BIOME_INDEX_BY_ID.forest) {
        if (slope > 0.52 || h > 0.62) continue;
        // Dense coherent forest groves with natural sunny clearings
        const clusterWeight = groveMask < 0.26 ? 0.12 : 0.45 + groveMask * 0.75;
        spawnChance = Math.min(
          0.94,
          ((category === 'tropical' ? 0.74 : 0.62) + regionDensityBoost * 0.24) *
            clusterWeight *
            Math.min(1.45, regVegMult),
        );
        if (roll < 0.15) {
          chosenKind = SCATTER_KIND.BUSH;
        } else if (category === 'alpine') {
          chosenKind = roll < 0.88 ? SCATTER_KIND.PINE : SCATTER_KIND.OAK;
        } else if (category === 'tropical') {
          // Palms rule the warm lowlands and give way to broadleaf canopy uphill
          const palmShare = h < seaLevel + 0.16 ? 0.72 : 0.4;
          chosenKind = roll < 0.15 + 0.85 * palmShare ? SCATTER_KIND.PALM : SCATTER_KIND.OAK;
        } else if (temperature < 0.5 || h > seaLevel + 0.34) {
          chosenKind = roll < 0.68 ? SCATTER_KIND.PINE : SCATTER_KIND.OAK;
        } else {
          chosenKind =
            roll < 0.6 ? SCATTER_KIND.OAK : roll < 0.84 ? SCATTER_KIND.BIRCH : SCATTER_KIND.PINE;
        }
      } else if (biome === BIOME_INDEX_BY_ID.plains) {
        if (slope > 0.48 || h > 0.60) continue;
        // Natural wooded pockets scattered across open meadows (never uniform dots)
        const pocketBoost = groveMask > 0.56 ? 1.55 : groveMask > 0.38 ? 0.55 : 0.14;
        spawnChance =
          ((category === 'temperate' ? 0.26 : 0.16) + moisture * 0.18 + regionDensityBoost * 0.28) *
          pocketBoost *
          Math.min(1.4, regVegMult);
        if (category === 'alpine') {
          chosenKind = roll < 0.65 ? SCATTER_KIND.PINE : roll < 0.85 ? SCATTER_KIND.BUSH : SCATTER_KIND.ROCK;
        } else if (category === 'tropical') {
          chosenKind =
            roll < 0.62 ? SCATTER_KIND.PALM : roll < 0.8 ? SCATTER_KIND.OAK : SCATTER_KIND.FERN;
        } else {
          chosenKind =
            roll < 0.46
              ? SCATTER_KIND.OAK
              : roll < 0.72
                ? SCATTER_KIND.BIRCH
                : roll < 0.92
                  ? SCATTER_KIND.BUSH
                  : SCATTER_KIND.ROCK;
        }
      } else if (biome === BIOME_INDEX_BY_ID.highland || biome === BIOME_INDEX_BY_ID.tundra) {
        if (slope > 0.56 || h > 0.60) continue;
        if (rockField > 0.62 && slope > 0.22) {
          spawnChance = 0.18 * regRockMult;
          chosenKind = SCATTER_KIND.ROCK;
        } else {
          spawnChance = (0.16 + regionDensityBoost * 0.14) * (0.4 + groveMask * 0.9) * Math.min(1.2, regVegMult);
          chosenKind = roll < 0.78 ? SCATTER_KIND.PINE : SCATTER_KIND.ROCK;
        }
      } else if (biome === BIOME_INDEX_BY_ID.mountain || biome === BIOME_INDEX_BY_ID.beach) {
        if (slope > 0.66 || h > 0.58) continue;
        spawnChance = 0.055 * (0.4 + rockField * 1.2) * regRockMult;
        chosenKind = SCATTER_KIND.ROCK;
      } else {
        continue;
      }

      if (spawnRoll > spawnChance) continue;

      const scaleBase =
        chosenKind === SCATTER_KIND.PINE || chosenKind === SCATTER_KIND.PALM
          ? 0.95 + scaleRoll * 0.85
          : chosenKind === SCATTER_KIND.OAK
            ? 0.9 + scaleRoll * 0.75
            : chosenKind === SCATTER_KIND.BUSH
              ? 0.75 + scaleRoll * 0.65
              : 0.75 + scaleRoll * 1.45;

      push(chosenKind, nx, nz, h, scaleBase, rotRoll);
    }
  }

  // Second layer: debris fans below cliffs and undergrowth beneath the tree canopy
  const uphillReach = Math.max(1, Math.round(22 / (sizeMeters / (res - 1))));
  for (let cz = -maxIndex; cz < maxIndex && kindsList.length < MAX_INSTANCES; cz++) {
    for (let cx = -maxIndex; cx < maxIndex && kindsList.length < MAX_INSTANCES; cx++) {
      const wx = (cx + 0.5 + (cellHash01(seedHash, cx, cz, 11) - 0.5) * 0.8) * pitchMeters;
      const wz = (cz + 0.5 + (cellHash01(seedHash, cx, cz, 12) - 0.5) * 0.8) * pitchMeters;
      const ix = Math.round((wx / sizeMeters + 0.5) * (res - 1));
      const iz = Math.round((wz / sizeMeters + 0.5) * (res - 1));
      if (ix < 2 || iz < 2 || ix > res - 3 || iz > res - 3) continue;
      const idx = iz * res + ix;
      const slope = input.slopes[idx]!;
      if (slope > 0.72 || blocked(idx)) continue;

      const gx = input.heights[idx + 1]! - input.heights[idx - 1]!;
      const gz = input.heights[idx + res]! - input.heights[idx - res]!;
      const len = Math.hypot(gx, gz);
      let cliffAbove = 0;
      if (len > 1e-6) {
        for (let k = 1; k <= 2; k++) {
          const ux = Math.round(ix + (gx / len) * uphillReach * k);
          const uz = Math.round(iz + (gz / len) * uphillReach * k);
          if (ux < 0 || uz < 0 || ux >= res || uz >= res) break;
          cliffAbove = Math.max(cliffAbove, (input.slopes[uz * res + ux]! - 0.85) / k);
        }
      }

      const spawnRoll = cellHash01(seedHash, cx, cz, 13);
      const kindRoll = cellHash01(seedHash, cx, cz, 14);
      const scaleRoll = cellHash01(seedHash, cx, cz, 15);
      const rotRoll = cellHash01(seedHash, cx, cz, 16);
      const debrisRock = rockDensityMap ? Math.min(1.4, rockDensityMap[idx]!) : 1;

      if (cliffAbove > 0) {
        if (spawnRoll > Math.min(0.62, 0.24 + cliffAbove * 0.7) * debrisRock) continue;
        // Mostly small stones with the occasional large fallen block
        const scale = 0.45 + scaleRoll ** 3.5 * 2.6;
        push(SCATTER_KIND.ROCK, wx / sizeMeters + 0.5, wz / sizeMeters + 0.5, input.heights[idx]!, scale, rotRoll);
        continue;
      }

      const biome = input.biomes[idx]!;
      const inForest = biome === BIOME_INDEX_BY_ID.forest;
      if (category === 'desert' || slope > 0.45 || (!inForest && biome !== BIOME_INDEX_BY_ID.plains)) continue;
      const grove = (forestClusterNoise(wx * 0.0048, wz * 0.0048) + 1) * 0.5;
      if (spawnRoll > (inForest ? 0.34 : 0.1) * (0.4 + grove)) continue;
      const fernShare = category === 'tropical' ? 0.75 : inForest ? 0.5 : 0.1;
      push(
        kindRoll < fernShare ? SCATTER_KIND.FERN : SCATTER_KIND.BUSH,
        wx / sizeMeters + 0.5,
        wz / sizeMeters + 0.5,
        input.heights[idx]!,
        0.65 + scaleRoll * 0.7,
        rotRoll,
      );
    }
  }

  return {
    count: kindsList.length,
    kinds: Uint8Array.from(kindsList),
    nx: Float32Array.from(nxList),
    nz: Float32Array.from(nzList),
    yNorm: Float32Array.from(yList),
    scale: Float32Array.from(scaleList),
    rotationY: Float32Array.from(rotList),
  };
}
