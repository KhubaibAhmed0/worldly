import * as THREE from 'three';
import { BIOME_INDEX_BY_ID, type GeneratedWorld, type WorldSpec } from '../../core';

export interface WaterPlaneCandidate {
  id: string;
  kind: 'ocean' | 'lake';
  yMeters: number;
  center: THREE.Vector3;
  radiusMeters: number;
  areaMeters2: number;
}

export interface TerrainWaterMapBundle {
  texture: THREE.DataTexture;
  sizeMeters: number;
  maxElevationMeters: number;
  resolution: number;
  dispose: () => void;
}

/**
 * Packs terrain elevation, hydrology depth, slope, and biome material class into a compact
 * HalfFloat RGBA DataTexture (linear-filterable in WebGL2 core) for per-pixel water depth,
 * shoreline/rock-contact foam, and heightmap-traced fallback reflections.
 */
export function buildTerrainWaterMap(world: GeneratedWorld): TerrainWaterMapBundle {
  const { resolution, sizeMeters, maxElevationMeters, heights, waterDepth, slopes, biomes } =
    world.terrain;
  const count = resolution * resolution;
  const data = new Uint16Array(count * 4);

  const snowIdx = BIOME_INDEX_BY_ID.snow;
  const mountainIdx = BIOME_INDEX_BY_ID.mountain;
  const forestIdx = BIOME_INDEX_BY_ID.forest;
  const desertIdx = BIOME_INDEX_BY_ID.desert;
  const beachIdx = BIOME_INDEX_BY_ID.beach;

  const toHalf = THREE.DataUtils.toHalfFloat;

  for (let i = 0; i < count; i++) {
    const h = heights[i] ?? 0;
    const d = waterDepth[i] ?? 0;
    const s = Math.min(4, slopes[i] ?? 0);
    const b = biomes[i] ?? 3;

    // Encode surface appearance class for fallback mountain reflection shading:
    // 0.05 = sand/desert, 0.35 = meadow/forest, 0.70 = rock/cliff, 0.98 = snow
    let surfaceClass = 0.35;
    if (b === snowIdx) surfaceClass = 0.98;
    else if (b === mountainIdx || s > 0.52) surfaceClass = 0.7;
    else if (b === desertIdx || b === beachIdx) surfaceClass = 0.08;
    else if (b === forestIdx) surfaceClass = 0.25;

    const ptr = i * 4;
    data[ptr] = toHalf(h);
    data[ptr + 1] = toHalf(d);
    data[ptr + 2] = toHalf(s);
    data[ptr + 3] = toHalf(surfaceClass);
  }

  const texture = new THREE.DataTexture(
    data,
    resolution,
    resolution,
    THREE.RGBAFormat,
    THREE.HalfFloatType,
  );
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;

  return {
    texture,
    sizeMeters,
    maxElevationMeters,
    resolution,
    dispose: () => texture.dispose(),
  };
}

/**
 * Extracts distinct major flat water planes (ocean + connected inland lakes) so the planar
 * reflection manager can render a single shared reflection pass for the dominant visible water body.
 */
export function detectReflectionPlanes(
  spec: WorldSpec,
  world: GeneratedWorld,
): WaterPlaneCandidate[] {
  if (!spec.geography.waterEnabled) return [];

  const {
    resolution,
    sizeMeters,
    maxElevationMeters,
    seaLevelNormalized,
    heights,
    waterLevel,
    waterDepth,
  } = world.terrain;
  const halfSize = sizeMeters * 0.5;
  const step = sizeMeters / (resolution - 1);
  const cellArea = step * step;
  const planes: WaterPlaneCandidate[] = [];

  // 1. Check for ocean / sea-level basin
  let seaCells = 0;
  let seaSumX = 0;
  let seaSumZ = 0;
  for (let iz = 0; iz < resolution; iz++) {
    const wz = -halfSize + iz * step;
    for (let ix = 0; ix < resolution; ix++) {
      const idx = iz * resolution + ix;
      if ((heights[idx] ?? 1) < seaLevelNormalized - 0.004) {
        seaCells++;
        seaSumX += -halfSize + ix * step;
        seaSumZ += wz;
      }
    }
  }

  if (seaCells >= 16) {
    const isIsland = spec.geography.category === 'island' || spec.geography.archetype === 'island';
    const seaArea = isIsland ? sizeMeters * sizeMeters * 2.5 : seaCells * cellArea;
    planes.push({
      id: 'ocean',
      kind: 'ocean',
      yMeters: seaLevelNormalized * maxElevationMeters,
      center: new THREE.Vector3(
        isIsland ? 0 : seaSumX / seaCells,
        seaLevelNormalized * maxElevationMeters,
        isIsland ? 0 : seaSumZ / seaCells,
      ),
      radiusMeters: isIsland ? sizeMeters * 1.4 : Math.sqrt(seaArea / Math.PI),
      areaMeters2: seaArea,
    });
  }

  // 2. Connected-component inland lakes above sea level
  const count = resolution * resolution;
  const visited = new Uint8Array(count);
  const stack = new Int32Array(count);

  const isLakeCell = (idx: number) =>
    (heights[idx] ?? 0) >= seaLevelNormalized && (waterDepth[idx] ?? 0) > 0.002;

  let lakeId = 0;
  for (let i = 0; i < count; i++) {
    if (visited[i] === 1 || !isLakeCell(i)) continue;

    let top = 0;
    stack[top++] = i;
    visited[i] = 1;

    let cells = 0;
    let sumX = 0;
    let sumZ = 0;
    let sumY = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    while (top > 0) {
      const cur = stack[--top]!;
      const cx = cur % resolution;
      const cz = (cur - cx) / resolution;
      const wx = -halfSize + cx * step;
      const wz = -halfSize + cz * step;
      const wy = (waterLevel[cur] ?? heights[cur] ?? 0) * maxElevationMeters;

      cells++;
      sumX += wx;
      sumZ += wz;
      sumY += wy;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;

      if (cx > 0 && visited[cur - 1] === 0 && isLakeCell(cur - 1)) {
        visited[cur - 1] = 1;
        stack[top++] = cur - 1;
      }
      if (cx < resolution - 1 && visited[cur + 1] === 0 && isLakeCell(cur + 1)) {
        visited[cur + 1] = 1;
        stack[top++] = cur + 1;
      }
      if (cz > 0 && visited[cur - resolution] === 0 && isLakeCell(cur - resolution)) {
        visited[cur - resolution] = 1;
        stack[top++] = cur - resolution;
      }
      if (cz < resolution - 1 && visited[cur + resolution] === 0 && isLakeCell(cur + resolution)) {
        visited[cur + resolution] = 1;
        stack[top++] = cur + resolution;
      }
    }

    if (cells >= 12) {
      const yMeters = sumY / cells;
      const areaMeters2 = cells * cellArea;
      const radiusMeters = Math.max(step * 2, Math.hypot(maxX - minX, maxZ - minZ) * 0.5);
      planes.push({
        id: `lake_${++lakeId}`,
        kind: 'lake',
        yMeters,
        center: new THREE.Vector3(sumX / cells, yMeters, sumZ / cells),
        radiusMeters,
        areaMeters2,
      });
    }
  }

  planes.sort((a, b) => b.areaMeters2 - a.areaMeters2);
  return planes;
}

/**
 * Selects the single best water plane for the shared planar reflection pass based on
 * camera height, proximity, view-direction alignment, and surface area.
 */
export function selectActiveReflectionPlane(
  cameraPos: THREE.Vector3,
  cameraDir: THREE.Vector3,
  planes: readonly WaterPlaneCandidate[],
  previousId: string | null = null,
): WaterPlaneCandidate | null {
  if (planes.length === 0) return null;

  let best: WaterPlaneCandidate | null = null;
  let bestScore = -Infinity;
  const toPlane = new THREE.Vector3();

  for (let i = 0; i < planes.length; i++) {
    const plane = planes[i]!;
    // Camera must be above the reflecting water plane
    if (cameraPos.y <= plane.yMeters + 0.5) continue;

    toPlane.subVectors(plane.center, cameraPos);
    const dist = Math.max(1, toPlane.length());
    const viewAlign = Math.max(0.15, toPlane.dot(cameraDir) / dist + 0.35);
    const effectiveDist = Math.max(20, dist - plane.radiusMeters * 0.65);
    const areaWeight = Math.pow(plane.areaMeters2, 0.42);
    const hysteresis = plane.id === previousId ? 1.15 : 1.0;

    const score = (areaWeight * viewAlign * hysteresis) / (1 + effectiveDist * 0.0028);
    if (score > bestScore) {
      bestScore = score;
      best = plane;
    }
  }

  return best ?? planes[0]!;
}
