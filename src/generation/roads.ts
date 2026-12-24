import type { GeneratedRoad, GeneratedSettlement, RoadPoint, WorldSpec } from '../core';

export interface RoadGenerationResult {
  roads: GeneratedRoad[];
  roadMask: Uint8Array;
}

const DX8 = [-1, 0, 1, -1, 1, -1, 0, 1] as const;
const DZ8 = [-1, -1, -1, 0, 0, 1, 1, 1] as const;
const DIST8 = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2] as const;

class PriorityQueue {
  private readonly keys: number[] = [];
  private readonly vals: number[] = [];

  get size(): number {
    return this.keys.length;
  }

  push(key: number, val: number): void {
    let i = this.keys.length;
    this.keys.push(key);
    this.vals.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p]! <= key) break;
      this.keys[i] = this.keys[p]!;
      this.vals[i] = this.vals[p]!;
      i = p;
    }
    this.keys[i] = key;
    this.vals[i] = val;
  }

  pop(): number {
    const top = this.vals[0]!;
    const lastKey = this.keys.pop()!;
    const lastVal = this.vals.pop()!;
    const n = this.keys.length;
    if (n > 0) {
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
    return top;
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sampleBilinear(grid: Float32Array, res: number, nx: number, nz: number): number {
  const fx = clamp(nx * (res - 1), 0, res - 1);
  const fz = clamp(nz * (res - 1), 0, res - 1);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(res - 1, x0 + 1);
  const z1 = Math.min(res - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;
  const h00 = grid[z0 * res + x0]!;
  const h10 = grid[z0 * res + x1]!;
  const h01 = grid[z1 * res + x0]!;
  const h11 = grid[z1 * res + x1]!;
  return (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
}

function chaikinSmooth(pts: Array<{ nx: number; nz: number }>, passes: number): Array<{ nx: number; nz: number }> {
  let current = pts;
  for (let p = 0; p < passes; p++) {
    if (current.length < 3) break;
    const next: Array<{ nx: number; nz: number }> = [current[0]!];
    for (let i = 0; i < current.length - 1; i++) {
      const a = current[i]!;
      const b = current[i + 1]!;
      next.push({ nx: a.nx * 0.75 + b.nx * 0.25, nz: a.nz * 0.75 + b.nz * 0.25 });
      next.push({ nx: a.nx * 0.25 + b.nx * 0.75, nz: a.nz * 0.25 + b.nz * 0.75 });
    }
    next.push(current[current.length - 1]!);
    current = next;
  }
  return current;
}

function findAStarPath(
  startX: number,
  startZ: number,
  goalX: number,
  goalZ: number,
  heights: Float32Array,
  slopes: Float32Array,
  riverMask: Uint8Array,
  existingRoadMask: Uint8Array,
  res: number,
  seaLevel: number,
): Array<{ nx: number; nz: number }> | null {
  const count = res * res;
  const gScore = new Float32Array(count).fill(Infinity);
  const cameFrom = new Int32Array(count).fill(-1);
  const closed = new Uint8Array(count);

  const startIdx = startZ * res + startX;
  const goalIdx = goalZ * res + goalX;
  gScore[startIdx] = 0;

  const open = new PriorityQueue();
  open.push(Math.hypot(goalX - startX, goalZ - startZ), startIdx);

  let expanded = 0;
  const maxExpand = Math.min(count, 48000);

  while (open.size > 0 && expanded < maxExpand) {
    const cur = open.pop();
    if (cur === goalIdx) break;
    if (closed[cur] === 1) continue;
    closed[cur] = 1;
    expanded++;

    const cx = cur % res;
    const cz = (cur - cx) / res;
    const curG = gScore[cur]!;

    for (let n = 0; n < 8; n++) {
      const nx = cx + DX8[n]!;
      const nz = cz + DZ8[n]!;
      if (nx < 1 || nx >= res - 1 || nz < 1 || nz >= res - 1) continue;
      const nIdx = nz * res + nx;
      if (closed[nIdx] === 1) continue;

      const h = heights[nIdx]!;
      const slope = slopes[nIdx]!;
      let stepCost = DIST8[n]!;

      if (h < seaLevel - 0.025) {
        stepCost *= 45;
      } else if (h < seaLevel) {
        stepCost *= 16;
      } else {
        stepCost *= 1 + slope * slope * 18;
      }

      if (riverMask[nIdx] === 1) {
        stepCost += 6.5;
      }
      if (existingRoadMask[nIdx] === 1) {
        stepCost *= 0.6;
      }

      const tentative = curG + stepCost;
      if (tentative < gScore[nIdx]!) {
        gScore[nIdx] = tentative;
        cameFrom[nIdx] = cur;
        const hEst = Math.hypot(goalX - nx, goalZ - nz);
        open.push(tentative + hEst * 1.05, nIdx);
      }
    }
  }

  if (cameFrom[goalIdx] === -1 && goalIdx !== startIdx) return null;

  const rev: Array<{ nx: number; nz: number }> = [];
  let trace = goalIdx;
  while (trace !== -1) {
    const tx = trace % res;
    const tz = (trace - tx) / res;
    rev.push({ nx: tx / (res - 1), nz: tz / (res - 1) });
    if (trace === startIdx) break;
    trace = cameFrom[trace]!;
  }
  rev.reverse();
  return rev;
}

export function generateRoads(
  heights: Float32Array,
  slopes: Float32Array,
  riverMask: Uint8Array,
  settlements: readonly GeneratedSettlement[],
  spec: WorldSpec,
): RoadGenerationResult {
  const res = spec.dimensions.resolution;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const sizeMeters = spec.dimensions.sizeMeters;
  const cellMeters = sizeMeters / (res - 1);
  const roadMask = new Uint8Array(res * res);
  const roads: GeneratedRoad[] = [];

  const settlementById = new Map(settlements.map((s) => [s.id, s]));

  // Coarsen A* grid to <=129 for ultra-fast pathfinding (<10ms even at 513x513!)
  const astarRes = Math.min(res, 129);
  const aHeights = new Float32Array(astarRes * astarRes);
  const aSlopes = new Float32Array(astarRes * astarRes);
  const aRiver = new Uint8Array(astarRes * astarRes);
  const aRoad = new Uint8Array(astarRes * astarRes);

  for (let iz = 0; iz < astarRes; iz++) {
    const srcZ = Math.round((iz / (astarRes - 1)) * (res - 1));
    for (let ix = 0; ix < astarRes; ix++) {
      const srcX = Math.round((ix / (astarRes - 1)) * (res - 1));
      const dst = iz * astarRes + ix;
      const src = srcZ * res + srcX;
      aHeights[dst] = heights[src]!;
      aSlopes[dst] = slopes[src]!;
      aRiver[dst] = riverMask[src]!;
    }
  }

  for (const rSpec of spec.roads) {
    const from = settlementById.get(rSpec.fromSettlementId);
    const to = settlementById.get(rSpec.toSettlementId);
    if (!from || !to) continue;

    const sx = Math.round(from.center.nx * (astarRes - 1));
    const sz = Math.round(from.center.nz * (astarRes - 1));
    const gx = Math.round(to.center.nx * (astarRes - 1));
    const gz = Math.round(to.center.nz * (astarRes - 1));

    const rawPath = findAStarPath(
      sx,
      sz,
      gx,
      gz,
      aHeights,
      aSlopes,
      aRiver,
      aRoad,
      astarRes,
      seaLevel,
    );
    if (!rawPath || rawPath.length < 2) continue;

    for (const p of rawPath) {
      const rx = Math.round(p.nx * (astarRes - 1));
      const rz = Math.round(p.nz * (astarRes - 1));
      aRoad[rz * astarRes + rx] = 1;
    }

    const decimated: Array<{ nx: number; nz: number }> = [];
    for (let i = 0; i < rawPath.length; i += 2) {
      decimated.push(rawPath[i]!);
    }
    if (decimated[decimated.length - 1] !== rawPath[rawPath.length - 1]) {
      decimated.push(rawPath[rawPath.length - 1]!);
    }

    const smoothed = chaikinSmooth(decimated, 2);
    const widthMeters = rSpec.kind === 'highway' ? 9 : rSpec.kind === 'stone_road' ? 6.5 : 4.5;
    const maskRadiusCells = Math.max(1.5, (widthMeters * 0.85) / cellMeters);

    const points: RoadPoint[] = smoothed.map((p) => {
      const fx = p.nx * (res - 1);
      const fz = p.nz * (res - 1);
      const minX = Math.max(0, Math.floor(fx - maskRadiusCells));
      const maxX = Math.min(res - 1, Math.ceil(fx + maskRadiusCells));
      const minZ = Math.max(0, Math.floor(fz - maskRadiusCells));
      const maxZ = Math.min(res - 1, Math.ceil(fz + maskRadiusCells));

      for (let iz = minZ; iz <= maxZ; iz++) {
        for (let ix = minX; ix <= maxX; ix++) {
          if (Math.hypot(ix - fx, iz - fz) <= maskRadiusCells) {
            roadMask[iz * res + ix] = 1;
          }
        }
      }

      const h = sampleBilinear(heights, res, p.nx, p.nz);
      return {
        nx: p.nx,
        nz: p.nz,
        yNorm: Math.max(seaLevel + 0.004, h),
        widthMeters,
      };
    });

    roads.push({
      id: rSpec.id,
      name: rSpec.name,
      kind: rSpec.kind,
      fromSettlementId: rSpec.fromSettlementId,
      toSettlementId: rSpec.toSettlementId,
      points,
    });
  }

  return { roads, roadMask };
}
