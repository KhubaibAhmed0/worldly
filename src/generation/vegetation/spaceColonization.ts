import { applyPipeModel, type SkeletonNode, type TreeSkeleton } from './skeleton';
import { add, between, distance, normalize, type Range, type Vec3 } from './vec';

export type CrownShape = 'dome' | 'umbrella' | 'column';

export interface SpaceColonizationParams {
  crown: { shape: CrownShape; base: Range; height: Range; radius: Range };
  trunkRadius: Range;
  tipRadius: number;
  /** Points in the crown that branches compete to reach. More points give finer branching. */
  attractors: number;
  /** Branches sense attractors within this distance, and use them up within `killDistance`. */
  influenceRadius: number;
  killDistance: number;
  stepLength: number;
  /** Constant upward (or, if negative, downward) pull on growth. */
  tropism: number;
  maxNodes: number;
}

/** Crown radius (0..1) at relative height t (0 = bottom, 1 = top). */
const CROWN_PROFILE: Record<CrownShape, (t: number) => number> = {
  dome: (t) => Math.sqrt(Math.max(0, 1 - ((t - 0.35) / (t < 0.35 ? 0.4 : 0.65)) ** 2)),
  umbrella: (t) => (0.25 + 0.75 * Math.min(1, t * 1.6)) * Math.sqrt(Math.max(0, 1 - Math.max(0, (t - 0.55) / 0.45) ** 2)),
  column: (t) => Math.sin(Math.PI * (0.08 + t * 0.88)) ** 0.7,
};

function scatterAttractors(params: SpaceColonizationParams, rng: () => number, base: number): Vec3[] {
  const { crown, attractors } = params;
  const height = between(rng, crown.height);
  const radius = between(rng, crown.radius);
  const profile = CROWN_PROFILE[crown.shape];
  // Lobes make the outline uneven, so no two crowns share a silhouette
  const lobes = [rng() * 6.28, rng() * 6.28, rng() * 6.28] as const;
  return Array.from({ length: attractors }, () => {
    const t = rng();
    const angle = rng() * Math.PI * 2;
    const lobe = 0.86 + 0.16 * Math.sin(angle * 2 + lobes[0] + t * 2) + 0.12 * Math.sin(angle * 3 + lobes[1] - t * 5 + lobes[2]);
    const r = radius * profile(t) * lobe * Math.sqrt(0.12 + 0.88 * rng());
    return [Math.cos(angle) * r, base + t * height, Math.sin(angle) * r];
  });
}

/**
 * Runions-style space colonization. Each attractor pulls the closest branch toward it until
 * something grows near enough to use it up, so branches spread out and never crowd each other.
 * Closest nodes are tracked incrementally, which keeps the cost at attractors × nodes.
 */
export function growSpaceColonizationTree(params: SpaceColonizationParams, rng: () => number): TreeSkeleton {
  const { influenceRadius, killDistance, stepLength, tropism, maxNodes } = params;
  const base = between(rng, params.crown.base);
  const trunkRadius = between(rng, params.trunkRadius);
  let targets = scatterAttractors(params, rng, base).map((position) => ({
    position,
    node: 0,
    distance: Infinity,
    /** Closest approach a round ago, and rounds since growth last came nearer. */
    before: Infinity,
    stalled: 0,
  }));

  const nodes: SkeletonNode[] = [{ position: [0, -1, 0], parent: -1, radius: 0 }];
  const claim = (index: number) => {
    const { position } = nodes[index]!;
    for (const target of targets) {
      const d = distance(position, target.position);
      if (d < target.distance) {
        target.distance = d;
        target.node = index;
      }
    }
  };

  // Bare trunk with a slight wander, up to where the crown comes within reach
  let direction: Vec3 = [0, 1, 0];
  let position: Vec3 = nodes[0]!.position;
  while (position[1] < base) {
    direction = normalize([direction[0] + (rng() - 0.5) * 0.16, 1, direction[2] + (rng() - 0.5) * 0.16]);
    position = add(position, direction, stepLength);
    nodes.push({ position, parent: nodes.length - 1, radius: 0 });
  }
  nodes.forEach((_, i) => claim(i));

  while (targets.length > 0 && nodes.length < maxNodes) {
    const pulls = new Map<number, [number, number, number]>();
    for (const target of targets) {
      if (target.distance > influenceRadius) continue;
      const from = nodes[target.node]!.position;
      const pull = pulls.get(target.node) ?? [0, 0, 0];
      for (let k = 0; k < 3; k++) pull[k]! += (target.position[k]! - from[k]!) / target.distance;
      pulls.set(target.node, pull);
    }
    if (pulls.size === 0) break;

    const firstNew = nodes.length;
    for (const [index, pull] of pulls) {
      if (nodes.length >= maxNodes) break;
      const toward = normalize(pull);
      const next = add(
        nodes[index]!.position,
        // The jitter breaks ties between opposite attractors that would otherwise cancel out
        normalize([toward[0] + (rng() - 0.5) * 0.25, toward[1] + tropism, toward[2] + (rng() - 0.5) * 0.25]),
        stepLength,
      );
      nodes.push({ position: next, parent: index, radius: 0 });
    }
    for (let i = firstNew; i < nodes.length; i++) claim(i);
    // Attractors on opposite sides of a branch can cancel out. Giving up on ones that growth no
    // longer approaches stops that branch from sprouting duplicates forever.
    targets = targets.filter((target) => {
      if (target.before <= influenceRadius) target.stalled = target.distance < target.before - 1e-3 ? 0 : target.stalled + 1;
      target.before = target.distance;
      return target.distance > killDistance && target.stalled < 3;
    });
  }

  applyPipeModel(nodes, trunkRadius, params.tipRadius);
  const isParent = new Set(nodes.map((node) => node.parent));
  const thin = params.tipRadius * 2.2;
  const leaves = nodes
    .filter((node, i) => node.position[1] > base * 0.8 && (!isParent.has(i) || (node.radius < thin && i % 2 === 0)))
    .map((node) => node.position);
  return { nodes, leaves };
}
