# WorldForge Architecture

WorldForge enforces a strict separation between the engine-agnostic world core/generation pipeline and the React/Three.js/Unity presentation layers.

## Layer Map

1. **World Core (`src/core/`)** — Zero React, Three.js, or DOM imports.
   - `schema.ts`: Zod v4 schemas for `WorldSpec v1.0.0` and `WorldAction`, plus safe JSON parsing/serialization.
   - `actions.ts`: Pure atomic action batch executor enforcing entity locks and schema invariants.
   - `prng.ts`: Deterministic FNV-1a hashing, `mulberry32` PRNG, seed derivation, and `Float32Array` checksum digest.
   - `types.ts`: Engine-agnostic `TerrainGrid`, `GeneratedGeoRegion`, `GeneratedWorld`, `WorldStats`, and biome lookup table.
   - `worldSize.ts`: World-size presets (`Small 768m`, `Medium 1536m`, `Large 2560m`, `Very Large 3840m`), physical scale metrics, and target regional/river scaling formulas.
   - `presets.ts`: Built-in starter worlds.
2. **Generation System (`src/generation/`)** — Zero React, Three.js, or DOM imports.
   - `regions.ts`: Deterministic world-space Voronoi geographical region lattice (`680m` spacing) centered at `(0, 0)` with 10 distinct region archetypes (`mountain_range`, `alpine_valley`, `forested_hills`, `rocky_highlands`, `river_basin`, `plateau`, `canyon`, `lakeside`, `coastal`, `snow_highlands`), organic domain-warped blending, and center-preserving expansion.
   - `terrain.ts`, `erosion.ts`, `hydrology.ts`, `biomes.ts`: 3-scale hierarchical world-space terrain synthesis (Macro tectonic + Regional composition + Local detail), hydraulic/thermal erosion, priority-flood inland lakes, D8 flow accumulation, and climate-driven biome classification.
   - `rivers.ts`, `waterfalls.ts`: World-space core streams + expanded watershed river synthesis with tributary merging, Chaikin smoothing, U-shaped channel carving, and steep cliff waterfall detection.
   - `settlements.ts`: Suitability site search, terraced plateau flattening, and deterministic medieval building/fortification placement.
   - `roads.ts`: Least-cost A* pathfinding over slope/water/river cost grids with road junction reuse and Chaikin smoothing.
   - `scatter.ts`: World-space clustered forest groves and geological rock formations constrained by biome, slope, region multipliers, and exclusion masks into transferable typed arrays.
   - `vegetation/`: Seeded plant growth without Three.js: fractal trees, space colonization, a small shape grammar, and the species parameters. `viewport/vegetation.ts` turns the results into near and far models.
   - `pipeline.ts`, `worker.ts`, `workerClient.ts`: Full generation DAG offloaded to a Web Worker with zero-copy `ArrayBuffer` transfers.
3. **AI Interpretation (`src/ai/`)** — Planned for Phase 4.
   - Provider-agnostic adapter targeting OpenRouter `:free` models (e.g. DeepSeek), Gemini, and an offline rule fallback. Produces untrusted `WorldAction[]` batches validated by `src/core/actions.ts`.
4. **Editor (`src/editor/`)**
   - `state/useWorldStore.ts`: Zustand store with bounded Undo/Redo history (50 snapshots), Zod-gated updates, and `localStorage` draft persistence.
   - `viewport/lightingPipeline.ts`: Draws the scene to an HDR target, traces ambient occlusion and sunlit air from its depth in one low-resolution pass (`lightingShaders.ts`), then tone maps to the screen. `sunShadows.ts` owns the whole-world and near-camera shadow maps; `sceneLighting.ts` hooks haze, shadows and occlusion into every lit material. Any new lit material must call `injectSceneLighting`.
   - `viewport/waterFlow.ts`: Puts the currents from `generation/flowField.ts` (which only reads the finished world) into a texture that carries every water pattern. `waterMeshes.ts` builds all water surfaces; `waterReflection.ts` mirrors the one water body that looks largest, and skips the pass when none is visible or the view is too steep. Water then evaluates the sky from `skyShader.ts`, the same code the sky dome uses, so clouds stay in place.
   - `viewport/ViewportController.ts`: Pure imperative Three.js controller with `8×8` chunked terrain meshes, shared LOD 0/1/2 index buffers, crack-free chunk skirts, per-chunk frustum culling, `4×4` chunked instanced scatter, explicit `.dispose()` lifecycle, and raycast inspection/selection.
   - `ui/`: React + Tailwind studio panels (`TopBar`, `HierarchyPanel`, `ViewportCanvas`, `InspectorPanel`, `EditorShell`) with deferred-commit World Size slider, S/M/L/XL presets, and live geographical region telemetry.
5. **Export System (`src/export/`)** — Planned for Phase 5.
   - Modular exporters for `.glb`, `.worldforge.zip` (WorldSpec + 16-bit `.r16` heightmap + biome map), and a Unity 6 C# editor importer.

## Data Flow

`User Edit / Loaded JSON / (Phase 4 AI Action)` → `Zod Validation & Action Reducer (src/core)` → `Immutable WorldSpec` → `generateWorld() (src/generation)` → `GeneratedWorld` → `ViewportController (Three.js)` / `Exporters`.
