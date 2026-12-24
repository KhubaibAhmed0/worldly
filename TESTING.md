# Testing & Quality Control

## Automated Test Suite (`pnpm.cmd test`)

All core and generation tests run deterministically in Node via Vitest (`tests/`):

| File | Coverage |
| :--- | :--- |
| `tests/schema.test.ts` | Valid presets, malformed JSON rejection, non-`2^n+1` resolution rejection, out-of-bounds coordinates, duplicate entity IDs, dangling/self-loop road references, JSON serialize/parse roundtrip. |
| `tests/determinism.test.ts` | Bit-identical heightmap & checksum across repeated runs with identical seed/spec, seed sensitivity, region `seedSalt` localized determinism, resolution scaling (`129` vs `257`). |
| `tests/terrain.test.ts` | All heights bounded in `[0, 1]`, island perimeter submerged below sea level, mountain region raises local elevation without altering distant corners, valley archetype rim > center. |
| `tests/hydrology.test.ts` | Priority-flood inland lake detection in enclosed basins, pinhole micro-depression filtering, monotonic downhill D8 flow accumulation, erosion spike softening & `[0, 1]` clamping. |
| `tests/architecture.test.ts` | Monotonic downhill rivers, settlement dry-land relocation & fortification generation, A* road endpoint connectivity, deterministic vegetation spatial exclusions above sea level. |
| `tests/benchmarks.test.ts` | All 4 landscape benchmarks generate distinct deterministic topographies, `waterEnabled: false` enforces strictly zero water/lakes/rivers/waterfalls, cliff waterfall detector catches steep plunges and ignores gentle streams. |
| `tests/actions.test.ts` | All 9 `WorldAction` types, entity `locked` enforcement, atomic batch rollback on partial failure, cascading road cleanup on unlocked settlement deletion. |
| `tests/worldStore.test.ts` | Worker-only startup, spec/world pairing, superseded-request handling, lighting edits without regeneration, undo mid-generation, worker crash recovery. |
| `tests/lighting.test.ts` | Lighting cost per preset within shader loop limits, three.js shader hooks still present, sun-first light order, camera shadow map redraw distance and high-altitude cutoff. |
| `tests/waterFlow.test.ts` | Deterministic read-only currents, downstream flow, faster outer bends, self-overlapping rivers as pools, waterfall churn, seamless ripples, reflections only for visible water, one sky shared by dome and water. |
| `tests/worldVisuals.test.ts` | Deterministic crest, gully and mesa sculpting within [0, 1], species per landscape, lighter distant models, unobstructed opening camera on dry ground. |

## Verification Pipeline

1. `pnpm.cmd typecheck` (`tsc --noEmit`)
2. `pnpm.cmd test` (Vitest — 80 tests across 16 files)
3. `pnpm.cmd build` (production Vite + Web Worker bundle)
4. Live WebGL multi-benchmark visual inspection across Alpine, Temperate, Desert Canyon, and Tropical landscapes.

## Known Limitations & Incomplete Features (v0.4 Overhaul)

- Terrain mesh uses a single unified `2^n + 1` BufferGeometry (`129`/`257`/`513`) with `QualityProfile` controlling shader detail octaves, pixel ratio, shadow map size, and vegetation display stride; spatial chunked frustum-culled LOD tiles for `>1025` worlds are deferred to Phase 6.
- Waterfall splash mist uses stylized foam rings + animated vertical curtains rather than GPU particle emitters (keeps RX 570 4 GB frame times steady).
- AI landscape architect (Phase 4) and GLB/Unity 6 exporter (Phase 5) are next on the roadmap.
