import { Lock, RefreshCw, Trash2, Unlock } from 'lucide-react';
import {
  BIOME_IDS,
  REGION_KINDS,
  WORLD_ARCHETYPES,
  type BiomeId,
  type RegionKind,
  type RegionSpec,
  type WorldArchetype,
} from '../../core';
import { useWorldStore } from '../state/useWorldStore';

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  display,
  disabled,
  onChange,
}: SliderRowProps) {
  return (
    <label className="block space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-zinc-400">{label}</span>
        <span className="font-mono text-zinc-200">{display ?? value.toFixed(2)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full cursor-pointer disabled:opacity-40"
      />
    </label>
  );
}

function RegionInspector({ region }: { region: RegionSpec }) {
  const updateRegion = useWorldStore((s) => s.updateRegion);
  const regenerateRegion = useWorldStore((s) => s.regenerateRegion);
  const deleteSelectedEntity = useWorldStore((s) => s.deleteSelectedEntity);

  const shape = region.shape;

  const toggleShapeType = (nextType: 'circle' | 'rect') => {
    if (shape.type === nextType) return;
    if (shape.type === 'rect') {
      const cx = (shape.minX + shape.maxX) * 0.5;
      const cz = (shape.minZ + shape.maxZ) * 0.5;
      const radius = Math.max(0.05, Math.min(0.45, (shape.maxX - shape.minX) * 0.5));
      updateRegion(region.id, {
        shape: { type: 'circle', cx, cz, radius, falloff: shape.falloff },
      });
    } else {
      const { cx, cz, radius, falloff } = shape;
      const minX = Math.max(0, cx - radius);
      const maxX = Math.min(1, Math.max(minX + 0.04, cx + radius));
      const minZ = Math.max(0, cz - radius);
      const maxZ = Math.min(1, Math.max(minZ + 0.04, cz + radius));
      updateRegion(region.id, {
        shape: { type: 'rect', minX, minZ, maxX, maxZ, falloff },
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-1">
        <span className="truncate font-mono text-[10px] text-zinc-500">{region.id}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={region.locked}
            onClick={() => regenerateRegion(region.id)}
            className="rounded border border-zinc-800 bg-zinc-900 p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35"
            title="Regenerate region detail seed"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => updateRegion(region.id, { locked: !region.locked })}
            className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
          >
            {region.locked ? (
              <>
                <Lock className="h-3 w-3 text-amber-400" /> Locked
              </>
            ) : (
              <>
                <Unlock className="h-3 w-3" /> Unlocked
              </>
            )}
          </button>
          <button
            type="button"
            disabled={region.locked}
            onClick={deleteSelectedEntity}
            className="rounded border border-red-500/30 bg-red-500/10 p-1 text-red-300 hover:bg-red-500/20 disabled:opacity-35"
            title="Delete region"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <label className="block space-y-1">
        <span className="text-[11px] text-zinc-400">Name</span>
        <input
          type="text"
          disabled={region.locked}
          value={region.name}
          onChange={(e) => updateRegion(region.id, { name: e.target.value })}
          className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100 focus:border-amber-500 focus:outline-none disabled:opacity-40"
        />
      </label>

      <div className="grid grid-cols-2 gap-2">
        <label className="block space-y-1">
          <span className="text-[11px] text-zinc-400">Kind</span>
          <select
            disabled={region.locked}
            value={region.kind}
            onChange={(e) => updateRegion(region.id, { kind: e.target.value as RegionKind })}
            className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100 disabled:opacity-40"
          >
            {REGION_KINDS.map((k) => (
              <option key={k} value={k}>
                {k.replace('_', ' ')}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] text-zinc-400">Shape</span>
          <select
            disabled={region.locked}
            value={shape.type}
            onChange={(e) => toggleShapeType(e.target.value as 'circle' | 'rect')}
            className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100 disabled:opacity-40"
          >
            <option value="circle">Circle</option>
            <option value="rect">Rectangle</option>
          </select>
        </label>
      </div>

      <label className="block space-y-1">
        <span className="text-[11px] text-zinc-400">Biome Override</span>
        <select
          disabled={region.locked}
          value={region.biomeOverride ?? ''}
          onChange={(e) =>
            updateRegion(region.id, {
              biomeOverride: e.target.value ? (e.target.value as BiomeId) : undefined,
            })
          }
          className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100 disabled:opacity-40"
        >
          <option value="">Automatic (elevation/climate)</option>
          {BIOME_IDS.map((b) => (
            <option key={b} value={b}>
              {b.replace('_', ' ')}
            </option>
          ))}
        </select>
      </label>

      <SliderRow
        label="Elevation Delta"
        value={region.elevationDelta ?? 0}
        min={-0.55}
        max={0.55}
        step={0.01}
        disabled={region.locked}
        display={`${(region.elevationDelta ?? 0) >= 0 ? '+' : ''}${(region.elevationDelta ?? 0).toFixed(2)}`}
        onChange={(v) => updateRegion(region.id, { elevationDelta: v })}
      />

      {shape.type === 'circle' ? (
        <div className="space-y-3 border-t border-zinc-800 pt-3">
          <SliderRow
            label="Center X"
            value={shape.cx}
            min={0.05}
            max={0.95}
            step={0.01}
            disabled={region.locked}
            onChange={(cx) => updateRegion(region.id, { shape: { ...shape, cx } })}
          />
          <SliderRow
            label="Center Z"
            value={shape.cz}
            min={0.05}
            max={0.95}
            step={0.01}
            disabled={region.locked}
            onChange={(cz) => updateRegion(region.id, { shape: { ...shape, cz } })}
          />
          <SliderRow
            label="Radius"
            value={shape.radius}
            min={0.04}
            max={0.65}
            step={0.01}
            disabled={region.locked}
            onChange={(radius) => updateRegion(region.id, { shape: { ...shape, radius } })}
          />
          <SliderRow
            label="Edge Falloff"
            value={shape.falloff}
            min={0.05}
            max={1}
            step={0.02}
            disabled={region.locked}
            onChange={(falloff) => updateRegion(region.id, { shape: { ...shape, falloff } })}
          />
        </div>
      ) : (
        <div className="space-y-3 border-t border-zinc-800 pt-3">
          <SliderRow
            label="Min X"
            value={shape.minX}
            min={0}
            max={Math.max(0.02, shape.maxX - 0.04)}
            step={0.01}
            disabled={region.locked}
            onChange={(minX) => updateRegion(region.id, { shape: { ...shape, minX } })}
          />
          <SliderRow
            label="Max X"
            value={shape.maxX}
            min={Math.min(0.98, shape.minX + 0.04)}
            max={1}
            step={0.01}
            disabled={region.locked}
            onChange={(maxX) => updateRegion(region.id, { shape: { ...shape, maxX } })}
          />
          <SliderRow
            label="Min Z"
            value={shape.minZ}
            min={0}
            max={Math.max(0.02, shape.maxZ - 0.04)}
            step={0.01}
            disabled={region.locked}
            onChange={(minZ) => updateRegion(region.id, { shape: { ...shape, minZ } })}
          />
          <SliderRow
            label="Max Z"
            value={shape.maxZ}
            min={Math.min(0.98, shape.minZ + 0.04)}
            max={1}
            step={0.01}
            disabled={region.locked}
            onChange={(maxZ) => updateRegion(region.id, { shape: { ...shape, maxZ } })}
          />
          <SliderRow
            label="Edge Falloff"
            value={shape.falloff}
            min={0.05}
            max={1}
            step={0.02}
            disabled={region.locked}
            onChange={(falloff) => updateRegion(region.id, { shape: { ...shape, falloff } })}
          />
        </div>
      )}
    </div>
  );
}

export function InspectorPanel() {
  const spec = useWorldStore((s) => s.spec);
  const selectedEntity = useWorldStore((s) => s.selectedEntity);
  const commitSpec = useWorldStore((s) => s.commitSpec);

  const selectedRegion =
    selectedEntity.kind === 'region'
      ? spec.regions.find((r) => r.id === selectedEntity.id)
      : undefined;
  const selectedSettlement =
    selectedEntity.kind === 'settlement'
      ? spec.settlements.find((s) => s.id === selectedEntity.id)
      : undefined;
  const selectedRiver =
    selectedEntity.kind === 'river'
      ? spec.rivers.find((r) => r.id === selectedEntity.id)
      : undefined;
  const selectedRoad =
    selectedEntity.kind === 'road'
      ? spec.roads.find((r) => r.id === selectedEntity.id)
      : undefined;

  return (
    <aside className="flex w-76 shrink-0 flex-col border-l border-zinc-800 bg-zinc-950 text-xs">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
        <span className="font-semibold uppercase tracking-wider text-[11px] text-zinc-400">
          Inspector
        </span>
        <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] uppercase text-zinc-400">
          {selectedEntity.kind}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-5">
        {selectedRegion ? (
          <RegionInspector region={selectedRegion} />
        ) : selectedSettlement ? (
          <div className="space-y-3">
            <div className="font-medium text-zinc-100">{selectedSettlement.name}</div>
            <div className="rounded border border-zinc-800 bg-zinc-900/60 p-2.5 space-y-1 text-zinc-400">
              <div>Tier: {selectedSettlement.tier}</div>
              <div>Fortified: {selectedSettlement.fortified ? 'Yes' : 'No'}</div>
              <div>Radius: {selectedSettlement.radiusMeters} m</div>
              <div>
                Anchor: ({selectedSettlement.position.x.toFixed(2)},{' '}
                {selectedSettlement.position.z.toFixed(2)})
              </div>
            </div>
            <p className="text-[11px] text-zinc-500">
              Terrain flattening pads & procedural settlement buildings arrive in Phase 3.
            </p>
          </div>
        ) : selectedRiver ? (
          <div className="space-y-3">
            <div className="font-medium text-zinc-100">{selectedRiver.name}</div>
            <div className="rounded border border-zinc-800 bg-zinc-900/60 p-2.5 space-y-1 text-zinc-400">
              <div>Width: {selectedRiver.widthMeters} m</div>
              <div>Depth: {selectedRiver.depthMeters} m</div>
              <div>
                Source: ({selectedRiver.source.x.toFixed(2)}, {selectedRiver.source.z.toFixed(2)})
              </div>
            </div>
            <p className="text-[11px] text-zinc-500">
              Natural valley flow accumulation is active; river channel carving & ribbon geometry arrive in Phase 3.
            </p>
          </div>
        ) : selectedRoad ? (
          <div className="space-y-3">
            <div className="font-medium text-zinc-100">{selectedRoad.name}</div>
            <div className="rounded border border-zinc-800 bg-zinc-900/60 p-2.5 space-y-1 text-zinc-400">
              <div>Type: {selectedRoad.kind.replace('_', ' ')}</div>
              <div>From: {selectedRoad.fromSettlementId}</div>
              <div>To: {selectedRoad.toSettlementId}</div>
            </div>
            <p className="text-[11px] text-zinc-500">
              Least-cost A* road pathfinding & terrain projection arrive in Phase 3.
            </p>
          </div>
        ) : (
          <>
            <section className="space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                World Identity
              </div>
              <label className="block space-y-1">
                <span className="text-[11px] text-zinc-400">Project Name</span>
                <input
                  type="text"
                  value={spec.name}
                  onChange={(e) => {
                    if (e.target.value.trim()) commitSpec({ ...spec, name: e.target.value });
                  }}
                  className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100 focus:border-amber-500 focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-zinc-400">Deterministic Seed</span>
                <input
                  type="text"
                  value={spec.seed}
                  onChange={(e) => {
                    if (e.target.value.trim()) commitSpec({ ...spec, seed: e.target.value });
                  }}
                  className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-zinc-100 focus:border-amber-500 focus:outline-none"
                />
              </label>
            </section>

            <section className="space-y-3 border-t border-zinc-800 pt-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Dimensions & Grid
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-zinc-400">Archetype</span>
                  <select
                    value={spec.geography.archetype}
                    onChange={(e) =>
                      commitSpec({
                        ...spec,
                        geography: {
                          ...spec.geography,
                          archetype: e.target.value as WorldArchetype,
                        },
                      })
                    }
                    className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100"
                  >
                    {WORLD_ARCHETYPES.map((arch) => (
                      <option key={arch} value={arch}>
                        {arch}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] text-zinc-400">Heightmap Grid</span>
                  <select
                    value={spec.dimensions.resolution}
                    onChange={(e) =>
                      commitSpec({
                        ...spec,
                        dimensions: {
                          ...spec.dimensions,
                          resolution: Number(e.target.value) as 129 | 257 | 513,
                        },
                      })
                    }
                    className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-zinc-100"
                  >
                    <option value={129}>129×129 (Fast)</option>
                    <option value={257}>257×257 (Default)</option>
                    <option value={513}>513×513 (High)</option>
                  </select>
                </label>
              </div>

              <SliderRow
                label="World Size"
                value={spec.dimensions.sizeMeters}
                min={512}
                max={2048}
                step={128}
                display={`${spec.dimensions.sizeMeters} m`}
                onChange={(sizeMeters) =>
                  commitSpec({ ...spec, dimensions: { ...spec.dimensions, sizeMeters } })
                }
              />

              <SliderRow
                label="Max Elevation"
                value={spec.dimensions.maxElevationMeters}
                min={80}
                max={600}
                step={10}
                display={`${spec.dimensions.maxElevationMeters} m`}
                onChange={(maxElevationMeters) =>
                  commitSpec({ ...spec, dimensions: { ...spec.dimensions, maxElevationMeters } })
                }
              />

              <SliderRow
                label="Sea Level"
                value={spec.dimensions.seaLevelNormalized}
                min={0.05}
                max={0.55}
                step={0.01}
                display={`${(spec.dimensions.seaLevelNormalized * 100).toFixed(0)}%`}
                onChange={(seaLevelNormalized) =>
                  commitSpec({ ...spec, dimensions: { ...spec.dimensions, seaLevelNormalized } })
                }
              />
            </section>

            <section className="space-y-3 border-t border-zinc-800 pt-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Terrain & Erosion
              </div>
              <SliderRow
                label="Roughness"
                value={spec.geography.roughness}
                min={0.1}
                max={0.95}
                step={0.02}
                onChange={(roughness) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, roughness } })
                }
              />
              <SliderRow
                label="Noise Frequency"
                value={spec.geography.noiseFrequency}
                min={1.0}
                max={6.5}
                step={0.1}
                onChange={(noiseFrequency) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, noiseFrequency } })
                }
              />
              <SliderRow
                label="Octaves"
                value={spec.geography.octaves}
                min={2}
                max={7}
                step={1}
                display={String(spec.geography.octaves)}
                onChange={(octaves) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, octaves } })
                }
              />
              <SliderRow
                label="Erosion Iterations"
                value={spec.geography.erosionIterations}
                min={0}
                max={30}
                step={1}
                display={String(spec.geography.erosionIterations)}
                onChange={(erosionIterations) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, erosionIterations } })
                }
              />
              <SliderRow
                label="Moisture Bias"
                value={spec.geography.moistureBias}
                min={-0.4}
                max={0.4}
                step={0.02}
                onChange={(moistureBias) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, moistureBias } })
                }
              />
              <SliderRow
                label="Temperature Bias"
                value={spec.geography.temperatureBias}
                min={-0.4}
                max={0.4}
                step={0.02}
                onChange={(temperatureBias) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, temperatureBias } })
                }
              />
            </section>

            <section className="space-y-3 border-t border-zinc-800 pt-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Environment & Water
              </div>
              <SliderRow
                label="Sun Azimuth"
                value={spec.environment.sunAzimuthDeg}
                min={0}
                max={360}
                step={5}
                display={`${spec.environment.sunAzimuthDeg}°`}
                onChange={(sunAzimuthDeg) =>
                  commitSpec({
                    ...spec,
                    environment: { ...spec.environment, sunAzimuthDeg },
                  })
                }
              />
              <SliderRow
                label="Sun Elevation"
                value={spec.environment.sunElevationDeg}
                min={10}
                max={80}
                step={2}
                display={`${spec.environment.sunElevationDeg}°`}
                onChange={(sunElevationDeg) =>
                  commitSpec({
                    ...spec,
                    environment: { ...spec.environment, sunElevationDeg },
                  })
                }
              />
              <label className="flex items-center justify-between pt-1">
                <span className="text-[11px] text-zinc-400">Water Tint</span>
                <input
                  type="color"
                  value={spec.environment.waterTintHex}
                  onChange={(e) =>
                    commitSpec({
                      ...spec,
                      environment: { ...spec.environment, waterTintHex: e.target.value },
                    })
                  }
                  className="h-6 w-12 cursor-pointer rounded border border-zinc-700 bg-zinc-900"
                />
              </label>
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
