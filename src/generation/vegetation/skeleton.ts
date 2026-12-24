import { distance, type Vec3 } from './vec';

export interface SkeletonNode {
  position: Vec3;
  /** Index of the node this one grew from; -1 at the root. Parents always come before children. */
  parent: number;
  radius: number;
}

/** Bare branch structure of a tree, independent of how it is drawn. */
export interface TreeSkeleton {
  nodes: SkeletonNode[];
  /** Where foliage attaches. */
  leaves: Vec3[];
}

export interface BranchChain {
  points: Vec3[];
  radii: number[];
}

/**
 * Leonardo's pipe model: a branch is as thick as everything it feeds. The exponent is solved so
 * that twigs end at `tipRadius` and the base of the trunk at `trunkRadius`.
 */
export function applyPipeModel(nodes: SkeletonNode[], trunkRadius: number, tipRadius: number): void {
  const load = new Float64Array(nodes.length);
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (load[i] === 0) load[i] = 1;
    const parent = nodes[i]!.parent;
    if (parent >= 0) load[parent]! += load[i]!;
  }
  const exponent = load[0]! > 1 ? Math.log(trunkRadius / tipRadius) / Math.log(load[0]!) : 0;
  nodes.forEach((node, i) => {
    node.radius = tipRadius * load[i]! ** exponent;
  });
}

/** Splits a skeleton into unbranched runs, thickest first, each following its thickest child. */
export function extractChains({ nodes }: TreeSkeleton): BranchChain[] {
  const children: number[][] = nodes.map(() => []);
  nodes.forEach((node, i) => {
    if (node.parent >= 0) children[node.parent]!.push(i);
  });
  const chains: BranchChain[] = [];
  const starts: Array<{ from: number; to: number }> = [{ from: -1, to: 0 }];
  while (starts.length > 0) {
    const { from, to } = starts.pop()!;
    const points: Vec3[] = [];
    const radii: number[] = [];
    if (from >= 0) {
      points.push(nodes[from]!.position);
      radii.push(Math.min(nodes[from]!.radius, nodes[to]!.radius * 1.25));
    }
    for (let i: number | undefined = to; i !== undefined; ) {
      points.push(nodes[i]!.position);
      radii.push(nodes[i]!.radius);
      const next = [...children[i]!].sort((a, b) => nodes[b]!.radius - nodes[a]!.radius || a - b);
      for (const side of next.slice(1)) starts.push({ from: i, to: side });
      i = next[0];
    }
    if (points.length > 1) chains.push({ points, radii });
  }
  return chains.sort((a, b) => b.radii[0]! - a.radii[0]!);
}

/** Drops points that barely bend or taper the branch, to save triangles. */
export function simplifyChain(chain: BranchChain, tolerance: number): BranchChain {
  const { points, radii } = chain;
  const keep = new Set([0, points.length - 1]);
  const visit = (from: number, to: number) => {
    const span = distance(points[from]!, points[to]!) || 1;
    let worst = tolerance;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const t = Math.min(1, distance(points[from]!, points[i]!) / span);
      const straight = points[from]!.map((v, k) => v + (points[to]![k]! - v) * t) as unknown as Vec3;
      const error = distance(points[i]!, straight) + Math.abs(radii[i]! - (radii[from]! + (radii[to]! - radii[from]!) * t));
      if (error > worst) {
        worst = error;
        at = i;
      }
    }
    if (at < 0) return;
    keep.add(at);
    visit(from, at);
    visit(at, to);
  };
  visit(0, points.length - 1);
  const kept = [...keep].sort((a, b) => a - b);
  return { points: kept.map((i) => points[i]!), radii: kept.map((i) => radii[i]!) };
}
