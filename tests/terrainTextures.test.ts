import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  TERRAIN_LAYER,
  TERRAIN_LAYER_COUNT,
  buildTerrainTextureBuffers,
  createTerrainTextureSet,
} from '../src/editor/viewport/terrainTextures';

function layerStats(buf: Uint8Array, channel: number): { mean: number; stdDev: number } {
  const n = buf.length / 4;
  let sum = 0;
  for (let i = channel; i < buf.length; i += 4) sum += buf[i]!;
  const mean = sum / n;
  let sq = 0;
  for (let i = channel; i < buf.length; i += 4) {
    const d = buf[i]! - mean;
    sq += d * d;
  }
  return { mean, stdDev: Math.sqrt(sq / n) };
}

/** Element-wise check; `toEqual` takes seconds on buffers this large. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

describe('Procedural PBR terrain texture system', () => {
  it('generates 6 distinct, deterministic, non-flat PBR material layers', () => {
    const a = buildTerrainTextureBuffers(128);
    const b = buildTerrainTextureBuffers(128);

    expect(a.layers).toHaveLength(TERRAIN_LAYER_COUNT);
    expect(a.albedoAO.length).toBe(128 * 128 * 4 * TERRAIN_LAYER_COUNT);
    expect(a.normalRoughHeight.length).toBe(128 * 128 * 4 * TERRAIN_LAYER_COUNT);

    // Deterministic bit-identical output
    expect(sameBytes(a.albedoAO, b.albedoAO)).toBe(true);
    expect(sameBytes(a.normalRoughHeight, b.normalRoughHeight)).toBe(true);

    // Every layer must have real surface relief (non-flat normals & height, not flat paint)
    for (let i = 0; i < TERRAIN_LAYER_COUNT; i++) {
      const layer = a.layers[i]!;
      const nx = layerStats(layer.normalRoughHeight, 0);
      const ny = layerStats(layer.normalRoughHeight, 1);
      const h = layerStats(layer.normalRoughHeight, 3);
      const ao = layerStats(layer.albedoAO, 3);

      expect(nx.stdDev).toBeGreaterThan(8);
      expect(ny.stdDev).toBeGreaterThan(8);
      expect(h.stdDev).toBeGreaterThan(15);
      expect(ao.stdDev).toBeGreaterThan(4);
    }

    // Material identity checks
    const grass = a.layers[TERRAIN_LAYER.GRASS]!;
    const gR = layerStats(grass.albedoAO, 0).mean;
    const gG = layerStats(grass.albedoAO, 1).mean;
    const gB = layerStats(grass.albedoAO, 2).mean;
    expect(gG).toBeGreaterThan(gR);
    expect(gG).toBeGreaterThan(gB);

    const snow = a.layers[TERRAIN_LAYER.SNOW]!;
    const snowR = layerStats(snow.albedoAO, 0).mean;
    const snowRough = layerStats(snow.normalRoughHeight, 2).mean;
    const dirtRough = layerStats(a.layers[TERRAIN_LAYER.DIRT]!.normalRoughHeight, 2).mean;
    const rockH = layerStats(a.layers[TERRAIN_LAYER.ROCK]!.normalRoughHeight, 3).stdDev;

    expect(snowR).toBeGreaterThan(215);
    expect(snowRough).toBeLessThan(dirtRough - 40);
    expect(rockH).toBeGreaterThan(28);
  });

  it('produces seamless tileable boundaries across opposite texture edges', () => {
    const size = 128;
    const { layers } = buildTerrainTextureBuffers(size);

    for (let l = 0; l < TERRAIN_LAYER_COUNT; l++) {
      const hBuf = layers[l]!.normalRoughHeight;
      let edgeDiff = 0;
      let interiorDiff = 0;

      for (let i = 0; i < size; i++) {
        // Horizontal seam (col 0 vs col size-1)
        const hLeft = hBuf[(i * size + 0) * 4 + 3]!;
        const hRight = hBuf[(i * size + (size - 1)) * 4 + 3]!;
        edgeDiff += Math.abs(hLeft - hRight);

        const hMidA = hBuf[(i * size + 63) * 4 + 3]!;
        const hMidB = hBuf[(i * size + 64) * 4 + 3]!;
        interiorDiff += Math.abs(hMidA - hMidB);

        // Vertical seam (row 0 vs row size-1)
        const hTop = hBuf[(0 * size + i) * 4 + 3]!;
        const hBot = hBuf[((size - 1) * size + i) * 4 + 3]!;
        edgeDiff += Math.abs(hTop - hBot);

        const hVMidA = hBuf[(63 * size + i) * 4 + 3]!;
        const hVMidB = hBuf[(64 * size + i) * 4 + 3]!;
        interiorDiff += Math.abs(hVMidA - hVMidB);
      }

      // Edge-to-edge height gradient must stay in line with natural interior neighbor gradient
      expect(edgeDiff).toBeLessThan(interiorDiff * 1.45 + 120);
    }
  });

  it('builds a properly configured WebGL2 DataArrayTexture set within startup budget', () => {
    const t0 = performance.now();
    const texSet = createTerrainTextureSet(512, 8);
    const elapsedMs = performance.now() - t0;

    expect(texSet.size).toBe(512);
    expect(texSet.layerCount).toBe(TERRAIN_LAYER_COUNT);
    expect(texSet.albedoAOArray).toBeInstanceOf(THREE.DataArrayTexture);
    expect(texSet.normalRoughArray).toBeInstanceOf(THREE.DataArrayTexture);
    expect(texSet.albedoAOArray.wrapS).toBe(THREE.RepeatWrapping);
    expect(texSet.albedoAOArray.wrapT).toBe(THREE.RepeatWrapping);
    expect(texSet.albedoAOArray.minFilter).toBe(THREE.LinearMipmapLinearFilter);
    expect(texSet.albedoAOArray.generateMipmaps).toBe(true);
    expect(texSet.albedoAOArray.colorSpace).toBe(THREE.NoColorSpace);
    expect(texSet.albedoAOArray.anisotropy).toBe(8);
    expect(elapsedMs).toBeLessThan(2500);

    texSet.dispose();
  });
});
