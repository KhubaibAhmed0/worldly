# WorldForge Roadmap

## Phase 0: Research & Architecture — **Completed**
- Environment, hardware (RX 570 4 GB VRAM / Ryzen 5 2600 / Unity 6000.3.29f1), library, and license audit completed.
- 5-layer architecture, `WorldSpec v1.0.0`, and risk register established.

## Phase 1: Foundation — **Completed**
- Vite + React + TypeScript + Tailwind v4 + raw Three.js + Zod + Zustand + Vitest setup.
- `WorldSpec v1.0.0` schema, validator, deterministic PRNG, and atomic `WorldAction` reducer.
- Deterministic terrain generator (`island`, `continent`, `valley`, `archipelago`) with region elevation/biome envelopes.
- Interactive Three.js studio viewport with `OrbitControls`, region overlays, raycast telemetry/selection, Undo/Redo, Presets, and `.worldforge.json` Save/Load.

## Phase 2: Terrain & Environment — **Completed**
- Non-blocking Web Worker generation pipeline with zero-copy `ArrayBuffer` transfer and latest-wins superseding.
- Deterministic hydraulic droplet + thermal talus erosion (`erosionIterations` control).
- Priority-flood depression filling for above-sea-level inland lakes + D8 flow accumulation + climate moisture/temperature fields.
- Dedicated biome assignment module, elevated inland lake 3D rendering, Shaded/Elevation/Moisture/Slope analysis view modes, multi-type region creation, and per-region regeneration.

## Phase 3: World Architecture — **Completed**
- Downhill river tracing, terrain carving, and glossy water ribbon geometry.
- Terrain-aware settlement placement with auto-relocation from water/cliffs, terraced plateaus, and procedural instanced medieval keeps, watchtowers, curtain walls, halls, cottages, and barns.
- Least-cost A* road pathfinding connecting settlements with slope/water/river cost modeling and terrain-hugging stone/dirt ribbons.
- Deterministic biome/slope/exclusion-constrained instanced pine, oak, bush, and rock scatter.
- Visual renderer upgrade: sunlit atmospheric sky dome, procedural micro-detail terrain texture, wave-bumped water, and sharper shadows.

## Interim Phase: World Visuals — **In Progress**
- [x] Chiseled rock material, sharpened crests, branching gullies and uneven buttresses
- [x] Stepped mesa cliffs with strata and debris fans
- [x] Rebuilt vegetation (pine, oak, birch, palm, fern, dry shrub, cactus, boulders) with distance models
- [x] Automatic vista framing, softer light and shared atmospheric haze
- [x] Graphics upgrade 1, surfaces: patch-based anti-tiling, gravel and forest floor, near-camera rock displacement, alpha-masked foliage and grass
- [x] Graphics upgrade 2, vegetation: fractal trees (elm, birch), space colonization (oak, canopy), shape grammar (conifer, bush, fern, cactus), seeded variants per world
- [x] Graphics upgrade 3, lighting: soft shadows with a sharp map around the camera, ambient occlusion, volumetric sunlight, all scaled by quality preset
- [x] Graphics upgrade 4, water: planar reflections for lakes, sea, rivers and pools, drawn only when visible; flow maps for rivers, lakes and waterfalls

## Phase 4: AI Integration — **Next**
- Provider-independent AI layer prioritizing OpenRouter `:free` models (e.g., DeepSeek) + Gemini + offline rule fallback.
- Natural-language → `WorldSpec` generation and semantic editing via `WorldAction[]`.
- Selective dirty-region regeneration preserving locked entities + change summaries.

## Phase 5: Export & Unity — **Planned**
- `.glb` export via Three.js `GLTFExporter` and `.worldforge.zip` bundle via `fflate` (16-bit `.r16` heightmap + `worldspec.json` + biome map).
- Unity 6 C# `WorldForgeImporter` reconstructing `TerrainData`, water plane, roads, and placed objects.

## Phase 6: Polish & Release Preparation — **Planned**
- Performance profiling on RX 570, LOD/chunk tuning, curated example projects, and release verification.
