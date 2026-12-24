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

const MAX_INSTANCES = 16000;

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
      if (waterEnabled && h <= seaLevel + 0.01) continue;
      if (waterEnabled && input.waterDepth[idx]! > 0.002) continue;
      if (input.riverMask[idx] === 1 || input.roadMask[idx] === 1 || input.settlementMask[idx] === 1) {
        continue;
      }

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
        const talusBand = slope > 0.22 && slope < 0.66;
        spawnChance = (talusBand ? 0.16 : 0.02) * (0.45 + rockField * 1.1) * regRockMult;
        chosenKind = SCATTER_KIND.ROCK;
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
          chosenKind = roll < 0.84 ? SCATTER_KIND.OAK : SCATTER_KIND.BUSH;
        } else if (temperature < 0.5 || h > seaLevel + 0.34) {
          chosenKind = roll < 0.68 ? SCATTER_KIND.PINE : SCATTER_KIND.OAK;
        } else {
          chosenKind = roll < 0.68 ? SCATTER_KIND.OAK : SCATTER_KIND.PINE;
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
        } else {
          chosenKind =
            roll < 0.52
              ? SCATTER_KIND.OAK
              : roll < 0.76
                ? SCATTER_KIND.PINE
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
        chosenKind === SCATTER_KIND.PINE
          ? 0.95 + scaleRoll * 0.85
          : chosenKind === SCATTER_KIND.OAK
            ? 0.9 + scaleRoll * 0.75
            : chosenKind === SCATTER_KIND.BUSH
              ? 0.75 + scaleRoll * 0.65
              : 0.75 + scaleRoll * 1.45;

      kindsList.push(chosenKind);
      nxList.push(nx);
      nzList.push(nz);
      yList.push(h);
      scaleList.push(scaleBase);
      rotList.push(rotRoll * Math.PI * 2);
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
