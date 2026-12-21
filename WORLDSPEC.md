# WorldSpec Schema (`v1.0.0`)

`WorldSpec` is the canonical, machine-readable source of truth for a WorldForge project. Source of truth in code: [`src/core/schema.ts`](src/core/schema.ts).

## Versioning

- `schemaVersion`: Exact semver literal (`"1.0.0"`). Breaking structural changes increment major version and introduce explicit migrations.
- `generatorVersion`: Tracks procedural algorithm version (`"0.1.0"`) so deterministic reproducibility is explicit.

## Coordinate Conventions

- All region shapes, river endpoints, road waypoints, and settlement anchors use **normalized coordinates `[0, 1]`** on `(x, z)` where `(0, 0)` is the North-West corner and `(1, 1)` is South-East.
- Changing `dimensions.resolution` (`129 | 257 | 513`) or `dimensions.sizeMeters` never invalidates semantic placements.
- `dimensions.resolution` is constrained to Unity `TerrainData`-compatible `2^n + 1` sizes (`129`, `257`, `513`).

## Top-Level Fields

| Field | Type | Purpose |
| :--- | :--- | :--- |
| `id`, `name`, `seed` | `string` | Stable project identity and deterministic PRNG root seed. |
| `dimensions` | Object | `sizeMeters` (256–4096), `resolution` (`129 \| 257 \| 513`), `maxElevationMeters` (40–1000), `seaLevelNormalized` (0.02–0.70). |
| `geography` | Object | `archetype` (`island \| continent \| valley \| archipelago`), `roughness`, `noiseFrequency`, `octaves`, `erosionIterations`, `moistureBias`, `temperatureBias`. |
| `regions[]` | `RegionSpec[]` | Stable-ID semantic zones (`circle` or `rect` shape with smoothstep `falloff`), optional `elevationDelta`, `biomeOverride`, `vegetationDensity`, `seedSalt`, and `locked` protection. |
| `rivers[]` | `RiverSpec[]` | Semantic river source/target anchors, width/depth metadata, and `locked` flag. |
| `settlements[]` | `SettlementSpec[]` | Named settlements (`hamlet \| village \| town \| capital`), normalized position, radius, `fortified`, spatial constraints, and `locked` flag. |
| `roads[]` | `RoadSpec[]` | Connections between distinct existing `settlements[].id`, road class, optional waypoints, and `locked` flag. |
| `environment` | Object | Sun azimuth/elevation angles, fog density, and `#RRGGBB` water tint. |

## Validation Rules

1. Strict runtime Zod validation on every load, store edit, action batch, and generation entry.
2. Duplicate entity IDs within `regions`, `rivers`, `settlements`, or `roads` are rejected.
3. Every `road` must reference two distinct existing `settlements[].id` entries.
4. `rect` regions must satisfy `minX < maxX` and `minZ < maxZ`.
5. `locked: true` entities cannot be moved, deleted, biome-overridden, or regenerated via `WorldAction`.
