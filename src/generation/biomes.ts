import { BIOME_INDEX_BY_ID, type WorldSpec } from '../core';
import { evaluateRegionWeight } from './terrain';

export interface BiomeInput {
  heights: Float32Array;
  slopes: Float32Array;
  waterDepth: Float32Array;
  moisture: Float32Array;
  temperature: Float32Array;
}

export function classifyBiomes(input: BiomeInput, spec: WorldSpec): Uint8Array {
  const res = spec.dimensions.resolution;
  const count = res * res;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const biomes = new Uint8Array(count);

  const overrideRegions = spec.regions.filter((r) => r.biomeOverride !== undefined);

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

      let biomeIdx: number;
      if (h < seaLevel - 0.06) {
        biomeIdx = BIOME_INDEX_BY_ID.deep_water;
      } else if (h < seaLevel || depth > 0.0025) {
        biomeIdx = depth > 0.06 ? BIOME_INDEX_BY_ID.deep_water : BIOME_INDEX_BY_ID.shallow_water;
      } else {
        const aboveSea = (h - seaLevel) / Math.max(1 - seaLevel, 0.01);

        if (aboveSea < 0.042 && slope < 0.42) {
          biomeIdx = BIOME_INDEX_BY_ID.beach;
        } else if ((aboveSea > 0.72 || (aboveSea > 0.54 && temperature < 0.28)) && slope < 0.92) {
          biomeIdx = BIOME_INDEX_BY_ID.snow;
        } else if (aboveSea > 0.52 || slope > 0.72) {
          biomeIdx = BIOME_INDEX_BY_ID.mountain;
        } else if (aboveSea > 0.35) {
          biomeIdx = temperature < 0.36 ? BIOME_INDEX_BY_ID.tundra : BIOME_INDEX_BY_ID.highland;
        } else if (moisture < 0.28 && temperature > 0.52) {
          biomeIdx = BIOME_INDEX_BY_ID.desert;
        } else if (temperature < 0.28) {
          biomeIdx = BIOME_INDEX_BY_ID.tundra;
        } else if (moisture > 0.50) {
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
