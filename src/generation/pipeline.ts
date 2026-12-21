import { validateWorldSpec, type GeneratedWorld, type WorldSpec } from '../core';
import { generateTerrain } from './terrain';

export function generateWorld(spec: WorldSpec): GeneratedWorld {
  const validation = validateWorldSpec(spec);
  if (!validation.ok) {
    const details = validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new Error(`Invalid WorldSpec cannot be generated: ${details}`);
  }

  // shortcut: Phase 1 runs synchronous terrain+biome generation on main thread; Phase 2 moves pipeline into a Web Worker.
  const { terrain, stats } = generateTerrain(validation.data);

  return {
    schemaVersion: validation.data.schemaVersion,
    generatorVersion: validation.data.generatorVersion,
    seed: validation.data.seed,
    terrain,
    stats,
  };
}
