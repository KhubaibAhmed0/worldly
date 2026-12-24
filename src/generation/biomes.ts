import { BIOME_INDEX_BY_ID, type WorldSpec } from '../core';
import { evaluateRegionWeight, type RegionalClimateMaps } from './terrain';

export interface BiomeInput {
  heights: Float32Array;
  slopes: Float32Array;
  waterDepth: Float32Array;
  moisture: Float32Array;
  temperature: Float32Array;
  regionalMaps?: RegionalClimateMaps;
}

export function classifyBiomes(input: BiomeInput, spec: WorldSpec): Uint8Array {
  const res = spec.dimensions.resolution;
  const count = res * res;
  const waterEnabled = spec.geography.waterEnabled;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const category = spec.geography.category;
  const snowCov = spec.geography.snowCoverage;
  const baseSnowLine = 1.0 - snowCov * 0.55;
  const biomes = new Uint8Array(count);

  const overrideRegions = spec.regions.filter((r) => r.biomeOverride !== undefined);
  const snowBiasMap = input.regionalMaps?.snowBias;

  for (let iz = 0; iz < res; iz++) {
    const nz = iz / (res - 1);
    for (let ix = 0; ix < res; ix++) {
      const nx = ix / (res - 1);
      const idx = iz * res + ix;

      const h = input.heights[idx]!;
      const slope = input.slopes[idx]!;
      const depth = input.waterDepth[idx]!;
      const moisture = input.moisture[idx]!;
      const temperature = input.temperature[idx]!;
      const regionalSnowBias = snowBiasMap ? snowBiasMap[idx]! : 0;
      const snowLine = Math.max(0.28, Math.min(0.95, baseSnowLine - regionalSnowBias * 0.35));

      let biomeIdx: number;
      if (waterEnabled && h < seaLevel - 0.06) {
        biomeIdx = BIOME_INDEX_BY_ID.deep_water;
      } else if (waterEnabled && (h < seaLevel || depth > 0.006)) {
        biomeIdx = depth > 0.06 ? BIOME_INDEX_BY_ID.deep_water : BIOME_INDEX_BY_ID.shallow_water;
      } else {
        const aboveSea = Math.max(0, (h - seaLevel) / Math.max(1 - seaLevel, 0.01));

        if (category === 'desert') {
          biomeIdx = slope > 0.65 ? BIOME_INDEX_BY_ID.mountain : BIOME_INDEX_BY_ID.desert;
        } else if (waterEnabled && aboveSea < 0.038 && slope < 0.4) {
          biomeIdx = BIOME_INDEX_BY_ID.beach;
        } else if (snowCov > 0.05 && aboveSea > snowLine && slope < 0.92) {
          biomeIdx = BIOME_INDEX_BY_ID.snow;
        } else if (slope > 0.78 || (category !== 'tropical' && aboveSea > 0.72)) {
          biomeIdx = BIOME_INDEX_BY_ID.mountain;
        } else if (category === 'tropical') {
          biomeIdx = moisture > 0.35 ? BIOME_INDEX_BY_ID.forest : BIOME_INDEX_BY_ID.plains;
        } else if (aboveSea > 0.54) {
          biomeIdx = temperature < 0.32 ? BIOME_INDEX_BY_ID.tundra : BIOME_INDEX_BY_ID.highland;
        } else if (moisture < 0.25 && temperature > 0.56) {
          biomeIdx = BIOME_INDEX_BY_ID.desert;
        } else if (moisture > 0.45) {
          biomeIdx = BIOME_INDEX_BY_ID.forest;
        } else {
          biomeIdx = BIOME_INDEX_BY_ID.plains;
        }

        let strongestWeight = 0.28;
        for (let r = 0; r < overrideRegions.length; r++) {
          const region = overrideRegions[r]!;
          const w = evaluateRegionWeight(region, nx, nz);
          if (w > strongestWeight) {
            strongestWeight = w;
            biomeIdx = BIOME_INDEX_BY_ID[region.biomeOverride!];
          }
        }
      }

      biomes[idx] = biomeIdx;
    }
  }

  return biomes;
}
