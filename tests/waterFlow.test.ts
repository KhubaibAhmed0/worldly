import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createAlpineValleySpec, createDesertCanyonSpec, createMedievalIslandSpec, createTropicalMountainsSpec, type GeneratedWorld, type WorldSpec } from '../src/core';
import { buildFlowField, generateWorld, isWaterfallVisible, sampleRiverFlow } from '../src/generation';
import { buildRippleData, encodeFlowField } from '../src/editor/viewport/waterFlow';
import { buildPoolGeometry, buildRiverGeometry, fallSeconds, findRiverSurfaces } from '../src/editor/viewport/waterMeshes';
import { createSkyDome } from '../src/editor/viewport/proceduralAssets';
import { SKY_GLSL } from '../src/editor/viewport/skyShader';
import { createWaterMaterial } from '../src/editor/viewport/waterShader';
import { shallowestViewAngle } from '../src/editor/viewport/waterReflection';
import { selectActiveReflectionPlane, type WaterPlaneCandidate } from '../src/editor/viewport/waterTerrainMap';

const island = generateWorld(createMedievalIslandSpec());

/** Dry and wet checks do not need full terrain detail. */
function generateCoarse(spec: WorldSpec): GeneratedWorld {
  return generateWorld({ ...spec, dimensions: { ...spec.dimensions, resolution: 129 } });
}

function flowAt(field: ReturnType<typeof buildFlowField>, world: GeneratedWorld, x: number, z: number) {
  const cell = (v: number) => Math.floor((v / world.terrain.sizeMeters + 0.5) * field.resolution);
  const i = cell(z) * field.resolution + cell(x);
  return { x: field.velocityX[i]!, z: field.velocityZ[i]!, turbulence: field.turbulence[i]! };
}

describe('Water flow', () => {
  it('is deterministic and leaves the world untouched', () => {
    const before = { heights: island.terrain.heights.slice(), points: structuredClone(island.rivers) };
    const first = buildFlowField(island);
    const second = buildFlowField(island);
    expect(first.velocityX.every((v, i) => v === second.velocityX[i])).toBe(true);
    expect(first.velocityZ.every((v, i) => v === second.velocityZ[i])).toBe(true);
    expect(island.terrain.heights.every((h, i) => h === before.heights[i])).toBe(true);
    expect(island.rivers).toEqual(before.points);
  });

  it('carries river water downstream along the channel', () => {
    const field = buildFlowField(island);
    const channel = sampleRiverFlow(island.rivers[0]!, island).samples.filter((s) => !s.inPool);
    let aligned = 0;
    for (const s of channel) {
      const flow = flowAt(field, island, s.x, s.z);
      const speed = Math.hypot(flow.x, flow.z);
      if (speed > 0.4 && (flow.x * s.dirX + flow.z * s.dirZ) / speed > 0.8) aligned++;
    }
    expect(aligned / channel.length).toBeGreaterThan(0.95);
  });

  it('runs faster on the outside of a bend than on the inside', () => {
    const world = structuredClone(island);
    world.waterfalls = [];
    world.terrain.waterDepth.fill(0);
    const size = world.terrain.sizeMeters;
    // A quarter circle of radius 60 m around the origin
    world.rivers = [{
      id: 'bend', name: 'Bend', widthMeters: 20, depthMeters: 3,
      points: Array.from({ length: 40 }, (_, i) => {
        const angle = (i / 39) * (Math.PI / 2);
        return { nx: (Math.cos(angle) * 60) / size + 0.5, nz: (Math.sin(angle) * 60) / size + 0.5, yNorm: 0.4 - i * 1e-5, widthMeters: 20 };
      }),
    }];
    const field = buildFlowField(world);
    const speedAt = (radius: number) => {
      const flow = flowAt(field, world, radius * Math.SQRT1_2, radius * Math.SQRT1_2);
      return Math.hypot(flow.x, flow.z);
    };
    expect(speedAt(66)).toBeGreaterThan(speedAt(54) * 1.1);
  });

  it('turns stretches that wind over themselves into single pools', () => {
    const river = island.rivers[0]!;
    const { samples, pools } = sampleRiverFlow(river, island);
    expect(pools.length).toBeGreaterThan(0);
    expect(samples.length).toBeLessThan(river.points.length);
    const surfaces = findRiverSurfaces(river, island);
    const y = buildPoolGeometry(surfaces.pools[0]!, island).getAttribute('position');
    for (let i = 1; i < y.count; i++) expect(y.getY(i)).toBe(y.getY(0));
  });

  it('times river sections by travel and dissolves them into open water', () => {
    for (const reach of findRiverSurfaces(island.rivers[0]!, island).reaches) {
      const uv = buildRiverGeometry(reach).getAttribute('uv');
      for (let row = 1; row < reach.length; row++) expect(uv.getY(row * 5)).toBeGreaterThanOrEqual(uv.getY((row - 1) * 5));
    }
    const ends = findRiverSurfaces(island.rivers[0]!, island).reaches.map((reach) => reach[reach.length - 1]!.fade);
    expect(ends.some((fade) => fade === 1)).toBe(true);
    // Free fall: four times the height takes less than four times as long
    expect(fallSeconds(40)).toBeLessThan(fallSeconds(10) * 3);
  });

  it('churns the water below visible waterfalls only, and gives dry worlds no current', () => {
    const tropical = generateCoarse(createTropicalMountainsSpec());
    const field = buildFlowField(tropical);
    const fall = tropical.waterfalls.find((f) => isWaterfallVisible(f, tropical))!;
    const size = tropical.terrain.sizeMeters;
    expect(flowAt(field, tropical, (fall.bottomNx - 0.5) * size, (fall.bottomNz - 0.5) * size).turbulence).toBeGreaterThan(0.9);

    const alpine = generateCoarse(createAlpineValleySpec());
    expect(alpine.waterfalls.some((f) => !isWaterfallVisible(f, alpine))).toBe(true);

    const desert = buildFlowField(generateCoarse(createDesertCanyonSpec()));
    expect(desert.velocityX.every((v) => v === 0)).toBe(true);
  });

  it('encodes still water exactly and tiles the ripple pattern without a seam', () => {
    const still = { resolution: 1, velocityX: new Float32Array(1), velocityZ: new Float32Array(1), turbulence: new Float32Array(1) };
    expect([...encodeFlowField(still)]).toEqual([128, 128, 0, 255]);

    const size = 256;
    const data = buildRippleData(size);
    const at = (x: number, z: number, channel: number) => data[(((z + size) % size) * size + ((x + size) % size)) * 4 + channel]!;
    // A seam is a step that its neighbors on both sides do not lead up to
    const jump = (x: number, z: number, dx: number, dz: number, channel: number) => {
      const step = (n: number) => at(x + n * dx, z + n * dz, channel) - at(x + (n - 1) * dx, z + (n - 1) * dz, channel);
      return Math.abs(step(0) - (step(1) + step(-1)) / 2);
    };
    for (let channel = 0; channel < 4; channel++) {
      let border = 0;
      let inside = 0;
      // Every border texel, against a sample of the interior
      for (let i = 0; i < size; i++) {
        border = Math.max(border, jump(0, i, 1, 0, channel), jump(i, 0, 0, 1, channel));
        for (let k = 2; k < size - 1; k += 7) inside = Math.max(inside, jump(k, i, 1, 0, channel), jump(i, k, 0, 1, channel));
      }
      expect(border).toBeLessThanOrEqual(inside);
    }
  });
});

describe('Selective reflections', () => {
  it('draws the same sky in the water as overhead, so clouds match when the mirror pass is skipped', () => {
    const dome = createSkyDome().mesh.material.fragmentShader;
    const water = createWaterMaterial({ type: 'lake', waterTintHex: '#1a86b8' }).material.fragmentShader;
    for (const shader of [dome, water]) {
      expect(shader).toContain(SKY_GLSL);
      expect(shader).toContain('wfSkyColor(dir, sunDir');
    }
  });

  const plane = (id: string, z: number, radiusMeters: number, areaMeters2: number): WaterPlaneCandidate => ({
    id, kind: 'lake', yMeters: 0, center: new THREE.Vector3(0, 0, z), radiusMeters, areaMeters2,
  });
  const camera = new THREE.PerspectiveCamera(50, 1, 1, 5000);
  camera.position.set(0, 12, 0);
  camera.lookAt(0, 0, -60);
  camera.updateMatrixWorld();
  const direction = camera.getWorldDirection(new THREE.Vector3());
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );

  it('ignores water behind the camera', () => {
    const behind = plane('behind', 400, 100, 30000);
    expect(selectActiveReflectionPlane(camera.position, direction, [behind], null, frustum)).toBeNull();
  });

  it('prefers a stream at close range over a distant lake', () => {
    const stream = plane('stream', -30, 18, 500);
    const lake = plane('lake', -1500, 150, 70000);
    expect(selectActiveReflectionPlane(camera.position, direction, [lake, stream], null, frustum)?.id).toBe('stream');
  });

  it('knows when the view is too steep for reflections to show', () => {
    expect(shallowestViewAngle(camera, direction)).toBeLessThan(0);
    expect(shallowestViewAngle(camera, new THREE.Vector3(0, -1, 0))).toBeGreaterThan(THREE.MathUtils.degToRad(60));
  });
});
