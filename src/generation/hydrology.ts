import { createNoise2D } from 'simplex-noise';
import { createPrng, deriveSeed, type WorldSpec } from '../core';

export interface HydrologyResult {
  waterLevel: Float32Array;
  waterDepth: Float32Array;
  flowAccumulation: Float32Array;
  moisture: Float32Array;
  temperature: Float32Array;
  lakeFraction: number;
}

class MinHeap {
  private readonly keys: number[] = [];
  private readonly vals: number[] = [];

  get size(): number {
    return this.keys.length;
  }

  push(key: number, val: number): void {
    const keys = this.keys;
    const vals = this.vals;
    let i = keys.length;
    keys.push(key);
    vals.push(val);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent]! <= key) break;
      keys[i] = keys[parent]!;
      vals[i] = vals[parent]!;
      i = parent;
    }
    keys[i] = key;
    vals[i] = val;
  }

  pop(): { key: number; val: number } {
    const keys = this.keys;
    const vals = this.vals;
    const topKey = keys[0]!;
    const topVal = vals[0]!;
    const lastKey = keys.pop()!;
    const lastVal = vals.pop()!;
    const n = keys.length;
    if (n > 0) {
      let i = 0;
      while (true) {
        const left = (i << 1) + 1;
        if (left >= n) break;
        const right = left + 1;
        let smallest = left;
        if (right < n && keys[right]! < keys[left]!) {
          smallest = right;
        }
        if (lastKey <= keys[smallest]!) break;
        keys[i] = keys[smallest]!;
        vals[i] = vals[smallest]!;
        i = smallest;
      }
      keys[i] = lastKey;
      vals[i] = lastVal;
    }
    return { key: topKey, val: topVal };
  }
}

const NEIGHBOR_DX = [-1, 0, 1, -1, 1, -1, 0, 1] as const;
const NEIGHBOR_DZ = [-1, -1, -1, 0, 0, 1, 1, 1] as const;
const NEIGHBOR_DIST = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2] as const;
const LAKE_DEPTH_EPSILON = 0.006;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Priority-flood depression filling + D8 steepest-descent flow accumulation +
 * climate moisture & temperature synthesis.
 */
export function computeHydrology(heights: Float32Array, spec: WorldSpec): HydrologyResult {
  const res = spec.dimensions.resolution;
  const count = res * res;
  const seaLevel = spec.dimensions.seaLevelNormalized;

  const filled = new Float32Array(count);
  const visited = new Uint8Array(count);
  const heap = new MinHeap();

  // Seed priority-flood from perimeter + ocean cells
  for (let iz = 0; iz < res; iz++) {
    for (let ix = 0; ix < res; ix++) {
      const idx = iz * res + ix;
      const isBorder = ix === 0 || iz === 0 || ix === res - 1 || iz === res - 1;
      const h = heights[idx]!;
      if (isBorder || h <= seaLevel) {
        const level = Math.max(h, seaLevel);
        filled[idx] = level;
        visited[idx] = 1;
        heap.push(level, idx);
      }
    }
  }

  // Priority-flood inward to detect enclosed basins (inland lakes)
  while (heap.size > 0) {
    const { key: curLevel, val: idx } = heap.pop();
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

  // Filter out tiny erosion micro-depressions; only coherent basins form inland lakes
  const minLakeCells = Math.max(12, Math.round(count * 0.0003));
  const compVisited = new Uint8Array(count);
  const compStack = new Int32Array(count);
  const compCells = new Int32Array(count);
  let lakeCells = 0;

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

      if (cx > 0) {
        const n = cur - 1;
        if (isLakeCandidate[n] === 1 && compVisited[n] === 0) {
          compVisited[n] = 1;
          compStack[stackTop++] = n;
        }
      }
      if (cx < res - 1) {
        const n = cur + 1;
        if (isLakeCandidate[n] === 1 && compVisited[n] === 0) {
          compVisited[n] = 1;
          compStack[stackTop++] = n;
        }
      }
      if (cz > 0) {
        const n = cur - res;
        if (isLakeCandidate[n] === 1 && compVisited[n] === 0) {
          compVisited[n] = 1;
          compStack[stackTop++] = n;
        }
      }
      if (cz < res - 1) {
        const n = cur + res;
        if (isLakeCandidate[n] === 1 && compVisited[n] === 0) {
          compVisited[n] = 1;
          compStack[stackTop++] = n;
        }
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
    } else {
      for (let k = 0; k < compLen; k++) {
        const idx = compCells[k]!;
        waterLevel[idx] = heights[idx]!;
        waterDepth[idx] = 0;
      }
    }
  }

  // D8 steepest-descent receiver graph on filled surface (with tiny tie-break toward original height)
  const receiver = new Int32Array(count).fill(-1);
  const inDegree = new Uint16Array(count);

  for (let iz = 1; iz < res - 1; iz++) {
    for (let ix = 1; ix < res - 1; ix++) {
      const idx = iz * res + ix;
      if (heights[idx]! <= seaLevel) continue;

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

  // Topological accumulation from ridges downhill
  const rawFlow = new Float32Array(count).fill(1);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < count; i++) {
    if (inDegree[i] === 0) {
      queue[tail++] = i;
    }
  }

  while (head < tail) {
    const idx = queue[head++]!;
    const next = receiver[idx]!;
    if (next >= 0) {
      rawFlow[next] = rawFlow[next]! + rawFlow[idx]!;
      const deg = (inDegree[next] ?? 1) - 1;
      inDegree[next] = deg;
      if (deg === 0) {
        queue[tail++] = next;
      }
    }
  }

  // Log-normalize flow accumulation to [0, 1]
  const flowAccumulation = new Float32Array(count);
  const logDenominator = Math.log(Math.max(16, res * 2.5));
  for (let i = 0; i < count; i++) {
    if (heights[i]! <= seaLevel) {
      flowAccumulation[i] = 0;
      continue;
    }
    const f = rawFlow[i]!;
    flowAccumulation[i] = clamp01(Math.log(f) / logDenominator);
  }

  // Climate moisture (noise + water/drainage enrichment + bias) & temperature (elevation lapse + latitude)
  const moistureNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'climate_moisture')));
  const moisture = new Float32Array(count);
  const temperature = new Float32Array(count);

  for (let iz = 0; iz < res; iz++) {
    const nz = iz / (res - 1);
    for (let ix = 0; ix < res; ix++) {
      const nx = ix / (res - 1);
      const idx = iz * res + ix;
      const h = heights[idx]!;
      const depth = waterDepth[idx]!;
      const flow = flowAccumulation[idx]!;

      const aboveSea = Math.max(0, (h - seaLevel) / Math.max(1 - seaLevel, 0.01));
      const baseMoist = (moistureNoise(nx * 2.4, nz * 2.4) + 1) * 0.5;
      const waterBoost = depth > 0 ? 0.45 : flow * 0.32;
      moisture[idx] = clamp01(baseMoist * 0.72 + waterBoost + spec.geography.moistureBias);

      const latFactor = Math.abs(nz - 0.5) * 0.28;
      temperature[idx] = clamp01(1 - aboveSea * 0.88 - latFactor + spec.geography.temperatureBias);
    }
  }

  return {
    waterLevel,
    waterDepth,
    flowAccumulation,
    moisture,
    temperature,
    lakeFraction: lakeCells / count,
  };
}
