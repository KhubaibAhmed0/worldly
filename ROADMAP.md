# WorldForge Roadmap

## Phase 0: Research & Architecture — **Completed**
- Environment, hardware (RX 570 4 GB VRAM / Ryzen 5 2600 / Unity 6000.3.29f1), library, and license audit completed.
- 5-layer architecture, `WorldSpec v1.0.0`, and risk register established.

## Phase 1: Foundation — **Completed**
- Vite + React + TypeScript + Tailwind v4 + raw Three.js + Zod + Zustand + Vitest setup.
- `WorldSpec v1.0.0` schema, validator, deterministic PRNG, and atomic `WorldAction` reducer.
- Deterministic terrain generator (`island`, `continent`, `valley`, `archipelago`) with region elevation/biome envelopes.
- Interactive Three.js studio viewport with `OrbitControls`, region overlays, raycast telemetry/selection, Undo/Redo, Presets, and `.worldforge.json` Save/Load.

## Phase 2: Terrain & Environment — **Next**
- Move generation pipeline into a Web Worker for non-blocking edits at `513×513`.
- Add deterministic hydraulic/thermal erosion and priority-flood depression filling + lake masks.
- Improve biome shading and interactive elevation/region editing tools.

## Phase 3: World Architecture — **Planned**
- Downhill river path generation, terrain carving, and river ribbon geometry.
- Terrain-aware settlement placement with flattening pads and procedural building footprints.
- Least-cost A* road networks connecting settlements.
- Biome/slope/exclusion-aware instanced vegetation (`InstancedMesh`).

## Phase 4: AI Integration — **Planned**
- Provider-independent AI layer prioritizing OpenRouter `:free` models (e.g., DeepSeek) + Gemini + offline rule fallback.
- Natural-language → `WorldSpec` generation and semantic editing via `WorldAction[]`.
- Selective dirty-region regeneration preserving locked entities + change summaries.

## Phase 5: Export & Unity — **Planned**
- `.glb` export via Three.js `GLTFExporter` and `.worldforge.zip` bundle via `fflate` (16-bit `.r16` heightmap + `worldspec.json` + biome map).
- Unity 6 C# `WorldForgeImporter` reconstructing `TerrainData`, water plane, roads, and placed objects.

## Phase 6: Polish & Release Preparation — **Planned**
- Performance profiling on RX 570, LOD/chunk tuning, curated example projects, and release verification.
