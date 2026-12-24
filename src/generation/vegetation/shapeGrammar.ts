import { add, between, countBetween, GOLDEN_ANGLE, radians, tilt, type Range, type Vec3 } from './vec';

/** One symbol of a derivation, placed in space. */
export interface Shape {
  symbol: string;
  origin: Vec3;
  direction: Vec3;
  length: number;
  radius: number;
  endRadius: number;
  /** How many times the symbol has repeated itself; rules use it to stop. */
  level: number;
}

export type Produce = (shape: Shape, rng: () => number) => Shape[];

export interface Rule {
  /** Relative chance among the rules that apply (default 1). */
  weight?: number;
  applies?: (shape: Shape) => boolean;
  produce: Produce;
}

/** Rewrite rules by symbol. Symbols without rules are terminals and end up in the result. */
export type Grammar = Readonly<Record<string, readonly Rule[]>>;

const MAX_SHAPES = 4000;

/** Rewrites the axiom until only terminals are left. The same rng sequence gives the same result. */
export function deriveShapes(axiom: Shape, grammar: Grammar, rng: () => number): Shape[] {
  const terminals: Shape[] = [];
  const pending = [axiom];
  for (let produced = 0; pending.length > 0; produced++) {
    if (produced > MAX_SHAPES) throw new Error(`Grammar starting at "${axiom.symbol}" does not terminate`);
    const shape = pending.pop()!;
    const rules = grammar[shape.symbol];
    if (!rules) {
      terminals.push(shape);
      continue;
    }
    const options = rules.filter((rule) => rule.applies?.(shape) ?? true);
    let pick = rng() * options.reduce((sum, rule) => sum + (rule.weight ?? 1), 0);
    const rule = options.find((option) => (pick -= option.weight ?? 1) < 0) ?? options.at(-1);
    if (rule) pending.push(...rule.produce(shape, rng).reverse());
  }
  return terminals;
}

export const axiom = (symbol: string, length: number, radius: number): Shape => ({
  symbol,
  origin: [0, 0, 0],
  direction: [0, 1, 0],
  length,
  radius,
  endRadius: radius,
  level: 0,
});

export const tipOf = (shape: Shape): Vec3 => add(shape.origin, shape.direction, shape.length);

/* Reusable productions */

/** Runs several productions on the same shape. */
export const all = (...parts: Produce[]): Produce => (shape, rng) => parts.flatMap((part) => part(shape, rng));

/** Replaces the shape with one terminal of the same placement. */
export const emit = (symbol: string): Produce => (shape) => [{ ...shape, symbol }];

/** Continues from the tip with a shorter, thinner and slightly bent copy one level deeper. */
export const extend = (symbol: string, o: { length: Range; bend: number }): Produce => (shape, rng) => [
  {
    ...shape,
    symbol,
    origin: tipOf(shape),
    direction: tilt(shape.direction, rng() * o.bend, rng() * Math.PI * 2),
    length: shape.length * between(rng, o.length),
    radius: shape.endRadius,
    endRadius: (shape.endRadius * shape.endRadius) / Math.max(shape.radius, 1e-6),
    level: shape.level + 1,
  },
];

export interface FanOptions {
  count: Range;
  /** Angle between the parent's axis and each child. */
  angleDeg: Range;
  length: Range;
  radius?: number;
  taper?: number;
  /** Position along the parent, from 0 (origin) to 1 (tip). */
  at?: Range;
}

/** Places children around the axis: whorls, rosettes and forks are all fans. */
export const fan = (symbol: string, o: FanOptions): Produce => (shape, rng) => {
  const count = countBetween(rng, o.count);
  const turn = rng() * Math.PI * 2;
  // Few children look best evenly opposed; larger rosettes pack by the golden angle
  const step = count <= 7 ? (Math.PI * 2) / count : GOLDEN_ANGLE;
  const radius = shape.endRadius * (o.radius ?? 0.7);
  return Array.from({ length: count }, (_, i) => ({
    symbol,
    origin: add(shape.origin, shape.direction, shape.length * between(rng, o.at ?? [1, 1])),
    direction: tilt(shape.direction, radians(between(rng, o.angleDeg)), turn + i * step + (rng() - 0.5) * 0.5),
    length: shape.length * between(rng, o.length),
    radius,
    endRadius: radius * (o.taper ?? 0.7),
    level: shape.level + 1,
  }));
};
