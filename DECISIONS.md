# Technical Decisions Log (ADR Summary)

## D-001: Raw Three.js instead of React-Three-Fiber
- **Choice:** Use `three` directly inside an imperative `ViewportController` class mounted by a thin React shell.
- **Alternatives:** `@react-three/fiber` + `@react-three/drei`.
- **Rationale:** Enforces strict separation between React UI and 3D rendering, avoids React reconciler overhead on mid-range hardware (RX 570), and gives deterministic control over `.dispose()` and `InstancedMesh` updates.

## D-002: Unity-Compatible `2^n + 1` Heightmap Grids
- **Choice:** Restrict terrain heightmap resolutions to `129`, `257`, and `513` (default `257`).
- **Alternatives:** Arbitrary square grids or Voronoi/dual-mesh terrain (`delaunator`/`mapgen4`).
- **Rationale:** Maps 1:1 to Unity `TerrainData.SetHeights` without lossy resampling, keeps CPU generation fast (<25 ms at `257×257`), and simplifies hydrology, A* roadfinding, and dirty-region regeneration.

## D-003: Inline Deterministic PRNG (`mulberry32` + FNV-1a)
- **Choice:** Maintain a 25-line zero-dependency PRNG in `src/core/prng.ts` instead of adding `alea` or `seedrandom`.
- **Rationale:** Auditable, strictly typed, zero external dependency risk, and produces bit-identical sequences across Node and browser runtimes.

## D-004: Zod v4 as Single Source of Truth for Schema & Untrusted AI Actions
- **Choice:** Define `WorldSpec` and `WorldAction` in Zod (`src/core/schema.ts`) and derive TypeScript types via `z.infer`.
- **Rationale:** Guarantees runtime validation at every trust boundary (JSON import, UI mutations, AI outputs) with zero schema/type drift.

## D-005: AI Provider Priority — OpenRouter `:free` (DeepSeek) + Gemini + Offline Fallback
- **Choice:** Target OpenRouter's OpenAI-compatible API (`:free` models such as DeepSeek) as the primary hosted free option alongside Gemini and a local deterministic rule fallback.
- **Rationale:** Zero mandatory paid dependencies while keeping WorldForge fully usable offline.

## D-006: Package Manager (`pnpm.cmd`)
- **Choice:** Standardize on `pnpm.cmd` on this Windows environment (where PowerShell execution policy restricts `.ps1` shims).
