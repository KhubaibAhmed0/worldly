# WorldForge Architecture

WorldForge enforces a strict separation between the engine-agnostic world core/generation pipeline and the React/Three.js/Unity presentation layers.

## Layer Map

1. **World Core (`src/core/`)** — Zero React, Three.js, or DOM imports.
   - `schema.ts`: Zod v4 schemas for `WorldSpec v1.0.0` and `WorldAction`, plus safe JSON parsing/serialization.
   - `actions.ts`: Pure atomic action batch executor enforcing entity locks and schema invariants.
   - `prng.ts`: Deterministic FNV-1a hashing, `mulberry32` PRNG, seed derivation, and `Float32Array` checksum digest.
   - `types.ts`: Engine-agnostic `TerrainGrid`, `GeneratedWorld`, `WorldStats`, and biome lookup table.
   - `presets.ts`: Built-in starter worlds.
2. **Generation System (`src/generation/`)** — Zero React, Three.js, or DOM imports.
   - `terrain.ts`: Deterministic noise synthesis (domain-warped fBM + ridged multifractal), archetype envelopes, region shape weights, perimeter clamping, and finite-difference slopes.
   - `erosion.ts`: Deterministic droplet hydraulic erosion + thermal talus relaxation.
   - `hydrology.ts`: Priority-flood depression filling (inland lakes), D8 steepest-descent flow accumulation, and climate moisture/temperature synthesis.
   - `biomes.ts`: Climate/slope/water-aware biome classifier with region override precedence.
   - `pipeline.ts`: Entry seam `generateWorld(spec)` orchestrating `terrain → erosion → slopes → hydrology → biomes → stats`.
   - `worker.ts` & `workerClient.ts`: Module Web Worker offloading generation with zero-copy `ArrayBuffer` transfers and latest-wins superseding.
3. **AI Interpretation (`src/ai/`)** — Planned for Phase 4.
   - Provider-agnostic adapter targeting OpenRouter `:free` models (e.g. DeepSeek), Gemini, and an offline rule fallback. Produces untrusted `WorldAction[]` batches validated by `src/core/actions.ts`.
4. **Editor (`src/editor/`)**
   - `state/useWorldStore.ts`: Zustand store with bounded Undo/Redo history (50 snapshots), Zod-gated updates, and `localStorage` draft persistence.
   - `viewport/ViewportController.ts`: Pure imperative Three.js controller with explicit `.dispose()` lifecycle and raycast inspection/selection.
   - `ui/`: React + Tailwind studio panels (`TopBar`, `HierarchyPanel`, `ViewportCanvas`, `InspectorPanel`, `EditorShell`).
5. **Export System (`src/export/`)** — Planned for Phase 5.
   - Modular exporters for `.glb`, `.worldforge.zip` (WorldSpec + 16-bit `.r16` heightmap + biome map), and a Unity 6 C# editor importer.

## Data Flow

`User Edit / Loaded JSON / (Phase 4 AI Action)` → `Zod Validation & Action Reducer (src/core)` → `Immutable WorldSpec` → `generateWorld() (src/generation)` → `GeneratedWorld` → `ViewportController (Three.js)` / `Exporters`.
