# Testing & Quality Control

## Automated Test Suite (`pnpm.cmd test`)

All core and generation tests run deterministically in Node via Vitest (`tests/`):

| File | Coverage |
| :--- | :--- |
| `tests/schema.test.ts` | Valid presets, malformed JSON rejection, non-`2^n+1` resolution rejection, out-of-bounds coordinates, duplicate entity IDs, dangling/self-loop road references, JSON serialize/parse roundtrip. |
| `tests/determinism.test.ts` | Bit-identical heightmap & checksum across repeated runs with identical seed/spec, seed sensitivity, region `seedSalt` localized determinism, resolution scaling (`129` vs `257`). |
| `tests/terrain.test.ts` | All heights bounded in `[0, 1]`, island perimeter submerged below sea level, mountain region raises local elevation without altering distant corners, valley archetype rim > center. |
| `tests/actions.test.ts` | All 9 `WorldAction` types, entity `locked` enforcement, atomic batch rollback on partial failure (valid action + invalid action leaves `WorldSpec` untouched), cascading road cleanup on unlocked settlement deletion. |

## Verification Pipeline

1. `pnpm.cmd typecheck` (`tsc --noEmit`)
2. `pnpm.cmd test` (Vitest)
3. `pnpm.cmd build` (production Vite bundle)
4. Live browser visual & interaction verification in the running app.

## Known Limitations & Incomplete Features (Phase 1)

- Terrain generation runs synchronously on the main thread (fast at `257×257`, noticeable briefly at `513×513`; moving to a Web Worker in Phase 2).
- `rivers` and `roads` are validated in `WorldSpec` and inspectable in the hierarchy, but their 3D hydrology carving and road mesh synthesis are scheduled for Phases 2–3.
- `settlements` currently render as semantic plinth markers rather than flattened terrain pads with procedural buildings (Phase 3).
- AI command interface (Phase 4) and GLB/Unity exporter (Phase 5) are not yet wired.
