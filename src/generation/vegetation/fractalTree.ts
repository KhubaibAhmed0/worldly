import type { SkeletonNode, TreeSkeleton } from './skeleton';
import { add, between, countBetween, GOLDEN_ANGLE, normalize, radians, tilt, type Range, type Vec3 } from './vec';

export interface FractalTreeParams {
  /** Levels of branching, counting the trunk. */
  generations: number;
  trunkHeight: Range;
  trunkRadius: Range;
  /** Side branches grown by each parent. */
  branches: Range;
  branchAngleDeg: Range;
  /** Child length and thickness relative to the parent. */
  lengthRatio: Range;
  radiusRatio: Range;
  /** Length of the shoot that continues each parent; 0 ends the parent at its last fork. */
  leaderRatio: number;
  /** Fraction of the parent left bare below its first side branch. */
  bareFraction: number;
  /** Random wander per segment, and pull toward the light (negative values droop). */
  bend: number;
  uprightness: number;
}

const SEGMENTS = [5, 3, 2] as const;

/** Self-similar tree: every branch repeats its parent's pattern at a smaller, jittered scale. */
export function growFractalTree(params: FractalTreeParams, rng: () => number): TreeSkeleton {
  const nodes: SkeletonNode[] = [];
  const leaves: Vec3[] = [];

  const grow = (parent: number, start: Vec3, heading: Vec3, length: number, radius: number, generation: number) => {
    const segments = SEGMENTS[Math.min(generation, SEGMENTS.length - 1)]!;
    const isTwig = generation >= params.generations - 1;
    const along: Array<{ index: number; heading: Vec3 }> = [];
    let previous = parent;
    let position = start;
    let direction = heading;
    for (let s = 1; s <= segments; s++) {
      const pull = generation === 0 ? 0 : params.uprightness;
      direction = normalize([
        direction[0] + (rng() - 0.5) * params.bend,
        direction[1] + (rng() - 0.5) * params.bend + pull,
        direction[2] + (rng() - 0.5) * params.bend,
      ]);
      position = add(position, direction, length / segments);
      previous = nodes.push({ position, parent: previous, radius: radius * (1 - 0.45 * (s / segments)) }) - 1;
      along.push({ index: previous, heading: direction });
      if (isTwig) leaves.push(position);
    }
    if (isTwig) return;

    const count = countBetween(rng, params.branches);
    const turn = rng() * Math.PI * 2;
    for (let i = 0; i < count; i++) {
      const t = params.bareFraction + (1 - params.bareFraction) * ((i + 0.3 + rng() * 0.6) / count);
      const joint = along[Math.min(segments - 1, Math.floor(t * segments))]!;
      const node = nodes[joint.index]!;
      grow(
        joint.index,
        node.position,
        tilt(joint.heading, radians(between(rng, params.branchAngleDeg)), turn + i * GOLDEN_ANGLE + (rng() - 0.5) * 0.6),
        // Lower branches had longer to grow
        length * between(rng, params.lengthRatio) * (1.2 - 0.45 * t),
        Math.min(node.radius * 0.85, radius * between(rng, params.radiusRatio)),
        generation + 1,
      );
    }
    if (params.leaderRatio > 0) {
      const end = along[segments - 1]!;
      const node = nodes[end.index]!;
      grow(end.index, node.position, end.heading, length * params.leaderRatio, node.radius, generation + 1);
    }
  };

  const trunkRadius = between(rng, params.trunkRadius);
  nodes.push({ position: [0, -1, 0], parent: -1, radius: trunkRadius });
  const lean = tilt([0, 1, 0], rng() * 0.07, rng() * Math.PI * 2);
  grow(0, [0, -1, 0], lean, between(rng, params.trunkHeight) + 1, trunkRadius, 0);
  return { nodes, leaves };
}
