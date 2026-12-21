# WorldForge

WorldForge is an engine-independent 3D procedural world creation studio built with TypeScript, React, Tailwind CSS, and Three.js. Worlds are defined by a versioned, validated JSON `WorldSpec`, generated deterministically, edited interactively (and via AI semantic actions in Phase 4), and exported for Unity 6+ (Phase 5).

## Requirements

- Node.js 20+ (tested on Node `v24.16.0`)
- `pnpm` (on Windows PowerShell with restricted script policy, invoke `pnpm.cmd`)

## Setup & Commands

```powershell
pnpm.cmd install
pnpm.cmd dev        # Start local Vite dev server
pnpm.cmd typecheck  # Strict TypeScript verification
pnpm.cmd test       # Run Vitest suite
pnpm.cmd build      # Typecheck + production bundle
```

## Current Capabilities (Phase 2: Terrain & Environment)

- **Implemented & Tested**
  - Versioned `WorldSpec v1.0.0` schema with Zod runtime validation and semantic referential integrity checks.
  - Pure `WorldAction` atomic batch reducer (`CREATE_REGION`, `MODIFY_TERRAIN`, `CHANGE_BIOME`, `CREATE_RIVER`, `MODIFY_ROAD`, `PLACE_SETTLEMENT`, `MOVE_ENTITY`, `DELETE_ENTITY`, `REGENERATE_REGION`) with entity lock enforcement.
  - Deterministic PRNG (`mulberry32` + FNV-1a), multi-octave fBM/ridged terrain synthesis (`island`, `continent`, `valley`, `archipelago`), droplet hydraulic + thermal talus erosion, priority-flood inland lake detection, D8 flow accumulation, climate moisture/temperature fields, and Whittaker-style biome classification.
  - Non-blocking Web Worker generation pipeline with transferable `ArrayBuffer`s and latest-wins superseding.
  - Three.js 3D viewport (`OrbitControls`, shaded/elevation/moisture/slope analysis view modes, ocean plane + elevated inland lake meshes, terrain-projected region overlays, settlement anchor markers, raycast hover telemetry & click selection, strict GPU disposal).
  - Studio editor shell with Scene Hierarchy, multi-type region creation, per-region regeneration, Inspector (including erosion & water tint), Presets, Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), local draft persistence, and `.worldforge.json` Save/Load.
- **Planned (Phases 3–6)**
  - Phase 3: River carving/meshes, settlement flattening & building placement, A* road networks, instanced vegetation.
  - Phase 4: AI natural-language generation & semantic editing (OpenRouter `:free` models such as DeepSeek, Gemini, and offline rule fallback).
  - Phase 5: `.glb` + `.worldforge.zip` export and Unity 6 C# `WorldForgeImporter`.
  - Phase 6: Profiling, LOD/chunking polish, curated examples, MVP release prep.
