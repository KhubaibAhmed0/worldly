import { createNoise2D } from 'simplex-noise';
import {
  REFERENCE_WORLD_SIZE_METERS,
  createPrng,
  deriveSeed,
  type WorldSpec,
} from '../core';
import type { RegionalClimateMaps } from './terrain';

export interface HydrologyResult {
  waterLevel: Float32Array;
  waterDepth: Float32Array;
  flowAccumulation: Float32Array;
  moisture: Float32Array;
  temperature: Float32Array;
  lakeFraction: number;
  lakeCount: number;
}

/**
 * Zero-allocation typed-array binary min-heap for fast priority-flood hydrology.
 */
class TypedMinHeap {
  private readonly keys: Float32Array;
  private readonly vals: Int32Array;
  public size = 0;

  constructor(capacity: number) {
    this.keys = new Float32Array(capacity);
    this.vals = new Int32Array(capacity);
  }

  push(key: number, val: number): void {
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent]! <= key) break;
      this.keys[i] = this.keys[parent]!;
      this.vals[i] = this.vals[parent]!;
      i = parent;
    }
    this.keys[i] = key;
    this.vals[i] = val;
  }

  popVal(): number {
    const topVal = this.vals[0]!;
    const n = --this.size;
    if (n > 0) {
      const lastKey = this.keys[n]!;
      const lastVal = this.vals[n]!;
      let i = 0;
      while (true) {
        const left = (i << 1) + 1;
        if (left >= n) break;
        const right = left + 1;
        let smallest = left;
        if (right < n && this.keys[right]! < this.keys[left]!) {
          smallest = right;
        }
        if (lastKey <= this.keys[smallest]!) break;
        this.keys[i] = this.keys[smallest]!;
        this.vals[i] = this.vals[smallest]!;
        i = smallest;
      }
      this.keys[i] = lastKey;
      this.vals[i] = lastVal;
    }
    return topVal;
  }
}

const NEIGHBOR_DX = [-1, 0, 1, -1, 1, -1, 0, 1] as const;
const NEIGHBOR_DZ = [-1, -1, -1, 0, 0, 1, 1, 1] as const;
const NEIGHBOR_DIST = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2] as const;
const LAKE_DEPTH_EPSILON = 0.008;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function computeHydrology(
  heights: Float32Array,
  spec: WorldSpec,
  regionalMaps?: RegionalClimateMaps,
): HydrologyResult {
  const res = spec.dimensions.resolution;
  const count = res * res;
  const waterEnabled = spec.geography.waterEnabled;
  const seaLevel = waterEnabled ? spec.dimensions.seaLevelNormalized : -1;
  const sizeMeters = spec.dimensions.sizeMeters;

  const filled = new Float32Array(count);
  const visited = new Uint8Array(count);
  const heap = new TypedMinHeap(count);

  for (let iz = 0; iz < res; iz++) {
    for (let ix = 0; ix < res; ix++) {
      const idx = iz * res + ix;
      const isBorder = ix === 0 || iz === 0 || ix === res - 1 || iz === res - 1;
      const h = heights[idx]!;
      if (isBorder || (waterEnabled && h <= seaLevel)) {
        const level = waterEnabled ? Math.max(h, seaLevel) : h;
        filled[idx] = level;
        visited[idx] = 1;
        heap.push(level, idx);
      }
    }
  }

  while (heap.size > 0) {
    const idx = heap.popVal();
    const curLevel = filled[idx]!;
    const cx = idx % res;
    const cz = (idx - cx) / res;

    for (let n = 0; n < 8; n++) {
      const nx = cx + NEIGHBOR_DX[n]!;
      const nz = cz + NEIGHBOR_DZ[n]!;
      if (nx < 0 || nx >= res || nz < 0 || nz >= res) continue;
      const nIdx = nz * res + nx;
      if (visited[nIdx] === 1) continue;
      visited[nIdx] = 1;

      const nh = heights[nIdx]!;
      const nextLevel = nh < curLevel ? curLevel : nh;
      filled[nIdx] = nextLevel;
      heap.push(nextLevel, nIdx);
    }
  }

  const waterLevel = new Float32Array(count);
  const waterDepth = new Float32Array(count);
  let lakeCells = 0;
  let lakeCount = 0;

  if (!waterEnabled) {
    waterLevel.set(heights);
  } else {
    const isLakeCandidate = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      const h = heights[i]!;
      const f = filled[i]!;
      if (h < seaLevel) {
        waterLevel[i] = seaLevel;
        waterDepth[i] = seaLevel - h;
      } else if (f - h > LAKE_DEPTH_EPSILON) {
        isLakeCandidate[i] = 1;
      } else {
        waterLevel[i] = h;
        waterDepth[i] = 0;
      }
    }

    const minLakeCells = Math.max(24, Math.round(count * 0.00085));
    const compVisited = new Uint8Array(count);
    const compStack = new Int32Array(count);
    const compCells = new Int32Array(count);

    for (let i = 0; i < count; i++) {
      if (isLakeCandidate[i] !== 1 || compVisited[i] === 1) continue;
      let stackTop = 0;
      let compLen = 0;
      compStack[stackTop++] = i;
      compVisited[i] = 1;

      while (stackTop > 0) {
        const cur = compStack[--stackTop]!;
        compCells[compLen++] = cur;
        const cx = cur % res;
        const cz = (cur - cx) / res;

        if (cx > 0 && isLakeCandidate[cur - 1] === 1 && compVisited[cur - 1] === 0) {
          compVisited[cur - 1] = 1;
          compStack[stackTop++] = cur - 1;
        }
        if (cx < res - 1 && isLakeCandidate[cur + 1] === 1 && compVisited[cur + 1] === 0) {
          compVisited[cur + 1] = 1;
          compStack[stackTop++] = cur + 1;
        }
        if (cz > 0 && isLakeCandidate[cur - res] === 1 && compVisited[cur - res] === 0) {
          compVisited[cur - res] = 1;
          compStack[stackTop++] = cur - res;
        }
        if (cz < res - 1 && isLakeCandidate[cur + res] === 1 && compVisited[cur + res] === 0) {
          compVisited[cur + res] = 1;
          compStack[stackTop++] = cur + res;
        }
      }

      if (compLen >= minLakeCells) {
        for (let k = 0; k < compLen; k++) {
          const idx = compCells[k]!;
          const f = filled[idx]!;
          const h = heights[idx]!;
          waterLevel[idx] = f;
          waterDepth[idx] = f - h;
        }
        lakeCells += compLen;
        lakeCount++;
      } else {
        for (let k = 0; k < compLen; k++) {
          const idx = compCells[k]!;
          waterLevel[idx] = heights[idx]!;
          waterDepth[idx] = 0;
        }
      }
    }
  }

  // D8 steepest-descent flow accumulation
  const receiver = new Int32Array(count).fill(-1);
  const inDegree = new Uint16Array(count);

  for (let iz = 1; iz < res - 1; iz++) {
    for (let ix = 1; ix < res - 1; ix++) {
      const idx = iz * res + ix;
      if (waterEnabled && heights[idx]! <= seaLevel) continue;

      const baseSurface = filled[idx]! + heights[idx]! * 1e-4;
      let bestSlope = 0;
      let bestNeighbor = -1;

      for (let n = 0; n < 8; n++) {
        const nIdx = (iz + NEIGHBOR_DZ[n]!) * res + (ix + NEIGHBOR_DX[n]!);
        const nSurface = filled[nIdx]! + heights[nIdx]! * 1e-4;
        const drop = (baseSurface - nSurface) / NEIGHBOR_DIST[n]!;
        if (drop > bestSlope) {
          bestSlope = drop;
          bestNeighbor = nIdx;
        }
      }

      if (bestNeighbor >= 0) {
        receiver[idx] = bestNeighbor;
        inDegree[bestNeighbor] = (inDegree[bestNeighbor] ?? 0) + 1;
      }
    }
  }

  const rawFlow = new Float32Array(count).fill(1);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < count; i++) {
    if (inDegree[i] === 0) queue[tail++] = i;
  }
  while (head < tail) {
    const idx = queue[head++]!;
    const next = receiver[idx]!;
    if (next >= 0) {
      rawFlow[next] = rawFlow[next]! + rawFlow[idx]!;
      const deg = (inDegree[next] ?? 1) - 1;
      inDegree[next] = deg;
      if (deg === 0) queue[tail++] = next;
    }
  }

  const flowAccumulation = new Float32Array(count);
  const logDenominator = Math.log(Math.max(16, res * 2.5));
  for (let i = 0; i < count; i++) {
    if (waterEnabled && heights[i]! <= seaLevel) {
      flowAccumulation[i] = 0;
      continue;
    }
    flowAccumulation[i] = clamp01(Math.log(rawFlow[i]!) / logDenominator);
  }

  const moistureNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'climate_moisture')));
  const moisture = new Float32Array(count);
  const temperature = new Float32Array(count);
  const refSea = spec.dimensions.seaLevelNormalized;

  for (let iz = 0; iz < res; iz++) {
    const nz = iz / (res - 1);
    const wz = (nz - 0.5) * sizeMeters;
    const uz = wz / REFERENCE_WORLD_SIZE_METERS + 0.5;
    for (let ix = 0; ix < res; ix++) {
      const nx = ix / (res - 1);
      const wx = (nx - 0.5) * sizeMeters;
      const ux = wx / REFERENCE_WORLD_SIZE_METERS + 0.5;
      const idx = iz * res + ix;
      const h = heights[idx]!;
      const depth = waterDepth[idx]!;
      const flow = flowAccumulation[idx]!;

      const aboveSea = Math.max(0, (h - refSea) / Math.max(1 - refSea, 0.01));
      const baseMoist = (moistureNoise(ux * 2.4, uz * 2.4) + 1) * 0.5;
      const waterBoost = waterEnabled ? (depth > 0 ? 0.45 : flow * 0.28) : flow * 0.08;
      const regMoist = regionalMaps ? regionalMaps.moistureOffset[idx]! : 0;
      moisture[idx] = clamp01(baseMoist * 0.72 + waterBoost + spec.geography.moistureBias + regMoist);

      const latFactor = Math.min(0.32, Math.abs(wz / REFERENCE_WORLD_SIZE_METERS) * 0.22);
      const regTemp = regionalMaps ? regionalMaps.temperatureOffset[idx]! : 0;
      temperature[idx] = clamp01(
        1 - aboveSea * 0.88 - latFactor + spec.geography.temperatureBias + regTemp,
      );
    }
  }

  return {
    waterLevel,
    waterDepth,
    flowAccumulation,
    moisture,
    temperature,
    lakeFraction: lakeCells / count,
    lakeCount,
  };
}
