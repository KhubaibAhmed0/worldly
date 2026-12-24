import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/generation';
import { WORLD_PRESETS } from '../src/core';
import { buildFoliageAtlasLevels, buildGrassMaskLevels, FOLIAGE_ALPHA_TEST } from '../src/editor/viewport/foliageTextures';
import { buildDisplacementMask, subdivideChunk } from '../src/editor/viewport/terrainDetail';

function coveredFraction(level: { data: Uint8Array; width: number; height: number }, cellSize: number): number {
  // The first atlas cell holds the broad leaves
  let covered = 0;
  for (let y = 0; y < cellSize; y++) {
    for (let x = 0; x < cellSize; x++) {
      if (level.data[(y * level.width + x) * 4 + 3]! >= FOLIAGE_ALPHA_TEST * 255) covered++;
    }
  }
  return covered / (cellSize * cellSize);
}

function gridChunk(quads: number): THREE.BufferGeometry {
  const side = quads + 1;
  const position: number[] = [];
  const normal: number[] = [];
  const four: number[] = [];
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      position.push(x * 5, Math.sin(x * 1.3) * 4 + Math.cos(z * 0.9) * 3, z * 5);
      normal.push(0, 1, 0);
      four.push(0, 0, 0, 0);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('aTerrainData', new THREE.Float32BufferAttribute(four, 4));
  geometry.setAttribute('aTerrainMeta', new THREE.Float32BufferAttribute(four, 4));
  return geometry;
}

describe('Surface detail', () => {
  it('subdivides a chunk without moving the original surface', () => {
    const quads = 4;
    const n = 3;
    const base = gridChunk(quads);
    const fine = subdivideChunk(base, new Float32Array(25).fill(1), quads, n);
    const from = base.getAttribute('position');
    const to = fine.getAttribute('position');
    const fineSide = quads * n + 1;
    for (let z = 0; z <= quads; z++) {
      for (let x = 0; x <= quads; x++) {
        const a = z * (quads + 1) + x;
        const b = z * n * fineSide + x * n;
        expect(to.getX(b)).toBeCloseTo(from.getX(a), 4);
        expect(to.getY(b)).toBeCloseTo(from.getY(a), 4);
        expect(to.getZ(b)).toBeCloseTo(from.getZ(a), 4);
      }
    }
    // A point inside the first triangle lies on the plane of that triangle
    const y = (i: number) => from.getY(i);
    expect(to.getY(fineSide + 1)).toBeCloseTo((y(0) + y(1) + y(quads + 1)) / 3, 4);

    const index = fine.getIndex()!;
    expect(index.count).toBe(((quads * n) ** 2 + quads * n * 4) * 6);
    expect(Math.max(...index.array)).toBe(to.count - 1);
    // Skirts never displace, so they stay below the surface
    const displace = fine.getAttribute('aDisplace');
    for (let i = fineSide * fineSide; i < displace.count; i++) expect(displace.getX(i)).toBe(0);
  });

  it('never displaces water, rivers, roads, buildings or the world edge', () => {
    const spec = WORLD_PRESETS.find((p) => p.create().geography.category === 'island')!.create();
    spec.dimensions.resolution = 129;
    const world = generateWorld(spec);
    const heights = world.terrain.heights.slice();
    const mask = buildDisplacementMask(world);
    const at = (nx: number, nz: number) => mask[Math.round(nz * 128) * 129 + Math.round(nx * 128)];
    expect(world.roads.length).toBeGreaterThan(0);
    expect(world.rivers.length).toBeGreaterThan(0);
    for (const path of [...world.roads, ...world.rivers]) {
      for (const p of path.points) expect(at(p.nx, p.nz)).toBe(0);
    }
    for (const s of world.settlements) for (const b of s.buildings) expect(at(b.nx, b.nz)).toBe(0);
    world.terrain.waterDepth.forEach((depth, i) => {
      if (depth > 0) expect(mask[i]).toBe(0);
    });
    for (let i = 0; i < 129; i++) expect(mask[i]! + mask[i * 129]! + mask[i * 129 + 128]!).toBe(0);
    expect(mask.some((m) => m === 1)).toBe(true);
    expect(world.terrain.heights).toEqual(heights);
  });

  it('keeps leaves equally dense in distant mip levels', () => {
    const levels = buildFoliageAtlasLevels();
    expect(levels.at(-1)).toMatchObject({ width: 1, height: 1 });
    const full = coveredFraction(levels[0]!, 256);
    expect(full).toBeGreaterThan(0.2);
    expect(full).toBeLessThan(0.8);
    for (let level = 1; level <= 4; level++) {
      expect(Math.abs(coveredFraction(levels[level]!, 256 >> level) - full)).toBeLessThan(0.08);
    }
  });

  it('leaves the border of every masked card empty so no rectangle shows', () => {
    const [atlas] = buildFoliageAtlasLevels();
    const [grass] = buildGrassMaskLevels();
    for (let i = 0; i < 256; i++) {
      for (const [x, y] of [[i, 0], [i, 255], [0, i], [255, i]] as const) {
        expect(atlas!.data[(y * 512 + x) * 4 + 3]).toBe(0);
        expect(atlas!.data[(y * 512 + 256 + x) * 4 + 3]).toBe(0);
        expect(atlas!.data[((y + 256) * 512 + x) * 4 + 3]).toBe(0);
        expect(grass!.data[(y * 256 + x) * 4 + 3]).toBe(0);
      }
    }
  });
});
