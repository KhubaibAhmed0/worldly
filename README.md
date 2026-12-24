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

## Current Capabilities (v0.4 — Terrain Generation Overhaul)

- **Implemented & Tested**
  - **Layered Procedural Terrain Engine:** 4-layer geographical composition (`macro composition → domain-warped mountain shaping → secondary detail → radial hydraulic & scale-normalized thermal erosion`) supporting 5 distinct landscape categories (`alpine`, `temperate`, `desert`, `tropical`, `island`) and 5 mountain styles (`sharp_peaks`, `rounded_ranges`, `layered_ridges`, `eroded_peaks`, `mesas`).
  - **4 Visual Quality Benchmark Presets (+ Medieval Island):** `Alpine Mountain Valley`, `Temperate Rolling Landscape`, `Desert Canyon (Dry)`, `Tropical Mountains`, and `Aurelia — Fantasy Island`.
  - **Per-Pixel Triplanar GLSL Terrain Material:** World-space triplanar fractured granite & desert sandstone strata, `dFdx`/`dFdy` analytical rock micro-normals, crisp slope-driven cliff transitions, snow crevice accumulation, distance aerial perspective, and instant `Shaded | Elev | Moist | Slope` visualization modes.
  - **Optional Stylized Water & Waterfalls:** Landscape-optional water (`waterEnabled` toggle; Desert Canyon is strictly dry), animated GLSL turquoise-to-sapphire water with shoreline foam, caustics, and sky Fresnel, plus steep cliff waterfall detection & animated plunging waterfall curtains with splash foam.
  - **Atmosphere, Performance & Editor Controls:** Luminous sky dome with drifting stylized cumulus clouds, warm sunlight + cool sky bounce lighting, `Perf | Balanced | Quality` profiles (preserving deterministic terrain data), `Vista | Aerial | Map` camera presets, non-blocking Web Worker pipeline, Undo/Redo, and `.worldforge.json` Save/Load.
- **Planned (Next)**
  - Phase 4: AI landscape architect & semantic editing (OpenRouter `:free` models such as DeepSeek, Gemini, and offline rule fallback).
  - Phase 5: `.glb` + `.worldforge.zip` export and Unity 6 C# `WorldForgeImporter`.
  - Phase 6: Final profiling, chunk LOD polish, and MVP release prep.
