import { createPrng } from '../../core';
import { all, axiom, deriveShapes, emit, extend, fan, tipOf, type Grammar, type Shape } from './shapeGrammar';
import { between, countBetween, radians, tilt, type Range } from './vec';

export interface ConiferParams {
  height: Range;
  trunkRadius: number;
  whorls: Range;
  boughsPerWhorl: Range;
  /** Bough length at the bottom of the crown; it shrinks toward the top by `taper`. */
  boughLength: Range;
  taper: number;
  /** Bough angle from vertical at the bottom and at the top. */
  angleDeg: Range;
  /** Bare fraction of the trunk. */
  bareFraction: number;
}

/**
 * leader → wood whorl leader | crown
 * Terminals: `wood` (trunk segment) and `bough` (needle branch).
 */
export function growConifer(params: ConiferParams, seed: string): Shape[] {
  const rng = createPrng(seed);
  const height = between(rng, params.height);
  const whorls = countBetween(rng, params.whorls);
  const bottom = height * params.bareFraction;
  const spacing = (height - bottom) / whorls;
  const longest = between(rng, params.boughLength);

  const whorl = (shape: Shape, random: () => number): Shape[] => {
    const t = (shape.level - 1) / whorls;
    const reach = (longest * (1 - t) ** params.taper + 0.45) / shape.length;
    const angle = params.angleDeg[0] + (params.angleDeg[1] - params.angleDeg[0]) * t;
    return fan('bough', {
      count: [Math.max(3, params.boughsPerWhorl[0] - Math.round(t * 2)), Math.max(4, params.boughsPerWhorl[1] - Math.round(t * 3))],
      angleDeg: [angle - 7, angle + 7],
      length: [reach * 0.78, reach * 1.16],
      at: [0, 0.7],
    })(shape, random);
  };
  const segment: Grammar['x'][number]['produce'] = (shape) => {
    const t = shape.level / whorls;
    return [{ ...shape, symbol: 'segment', endRadius: Math.max(0.06, params.trunkRadius * (1 - t) ** 0.8) }];
  };
  const grammar: Grammar = {
    trunk: [{ produce: all(emit('wood'), (s) => [{ ...s, symbol: 'leader', origin: tipOf(s), length: spacing, level: 1 }]) }],
    leader: [
      { applies: (s) => s.level <= whorls, produce: segment },
      { applies: (s) => s.level > whorls, produce: fan('bough', { count: [3, 3], angleDeg: [8, 22], length: [1.1, 1.5], at: [0, 0] }) },
    ],
    segment: [{ produce: all(emit('wood'), whorl, extend('leader', { length: [1, 1], bend: 0.012 })) }],
  };
  return deriveShapes(
    { ...axiom('trunk', bottom + 1, params.trunkRadius), origin: [0, -1, 0], endRadius: params.trunkRadius * 0.88 },
    grammar,
    rng,
  );
}

export interface BushParams {
  height: number;
  stems: Range;
  spreadDeg: Range;
  forks: Range;
  maxForks: number;
}

/** bush → stem*; stem → wood stem* | wood leaves */
export function growBush(params: BushParams, seed: string): Shape[] {
  const fork = fan('stem', { count: params.forks, angleDeg: [18, 48], length: [0.6, 0.9] });
  const leaf = fan('leaves', { count: [1, 1], angleDeg: [0, 20], length: [1, 1] });
  return deriveShapes(
    axiom('bush', params.height * 0.55, 0.11),
    {
      bush: [{ produce: fan('stem', { count: params.stems, angleDeg: params.spreadDeg, length: [0.75, 1.15], at: [0, 0] }) }],
      stem: [
        { weight: 3, applies: (s) => s.level <= params.maxForks, produce: all(emit('wood'), fork) },
        { weight: 1, applies: (s) => s.level > 1, produce: all(emit('wood'), leaf) },
      ],
    },
    createPrng(seed),
  );
}

export interface RosetteParams {
  /** Number of leaf rings; inner rings are shorter and more upright. */
  rings: number;
  count: Range;
  angleDeg: Range;
  length: number;
}

/** rosette → frond* rosette, for ferns and dry tufts. */
export function growRosette(params: RosetteParams, seed: string): Shape[] {
  const [inner, outer] = params.angleDeg;
  const ring: Grammar['x'][number]['produce'] = (shape, rng) => {
    const t = params.rings > 1 ? shape.level / (params.rings - 1) : 0;
    const angle = outer + (inner - outer) * t;
    return fan('frond', { count: params.count, angleDeg: [angle - 9, angle + 9], length: [0.75, 1.2], at: [0, 0] })(shape, rng);
  };
  const next = (shape: Shape): Shape[] => [{ ...shape, length: shape.length * 0.82, level: shape.level + 1 }];
  return deriveShapes(
    axiom('rosette', params.length, 0),
    {
      rosette: [
        { applies: (s) => s.level < params.rings - 1, produce: all(ring, next) },
        { applies: (s) => s.level >= params.rings - 1, produce: ring },
      ],
    },
    createPrng(seed),
  );
}

export interface CactusParams {
  height: Range;
  radius: number;
  /** Relative chance that each upper joint grows an arm. */
  armWeight: number;
  joints: number;
}

/** column → limb column | limb arm column; arm → limb limb */
export function growCactus(params: CactusParams, seed: string): Shape[] {
  const rng = createPrng(seed);
  const joint = between(rng, params.height) / params.joints;
  const grow = extend('column', { length: [0.96, 1.04], bend: 0.035 });
  const arm = (shape: Shape, random: () => number): Shape[] => {
    const out = tilt([0, 1, 0], radians(between(random, [62, 80])), random() * Math.PI * 2);
    const radius = params.radius * between(random, [0.5, 0.66]);
    const elbow: Shape = { ...shape, symbol: 'limb', direction: out, length: params.radius * 2.3, radius, endRadius: radius };
    return [elbow, { ...elbow, origin: tipOf(elbow), direction: [0, 1, 0], length: joint * between(random, [0.7, 1.7]) }];
  };
  const more = (s: Shape) => s.level < params.joints - 1;
  return deriveShapes(
    { ...axiom('column', joint, params.radius), endRadius: params.radius * 0.96 },
    {
      column: [
        { weight: 1, applies: more, produce: all(emit('limb'), grow) },
        { weight: params.armWeight, applies: (s) => more(s) && s.level > 0, produce: all(emit('limb'), arm, grow) },
        { applies: (s) => !more(s), produce: emit('limb') },
      ],
    },
    rng,
  );
}
