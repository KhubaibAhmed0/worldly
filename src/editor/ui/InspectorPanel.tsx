import { useEffect, useState } from 'react';
import { Lock, RefreshCw, Trash2, Unlock } from 'lucide-react';
import {
  BIOME_IDS,
  LANDSCAPE_CATEGORIES,
  MOUNTAIN_STYLES,
  REGION_KINDS,
  ROAD_KINDS,
  SETTLEMENT_TIERS,
  WORLD_SIZE_MAX_METERS,
  WORLD_SIZE_MIN_METERS,
  WORLD_SIZE_PRESETS,
  WORLD_SIZE_STEP_METERS,
  computeWorldScaleMetrics,
  getWorldSizeTier,
  type BiomeId,
  type LandscapeCategory,
  type MountainStyle,
  type RegionKind,
  type RegionSpec,
  type RoadKind,
  type SettlementTier,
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
  commitOnRelease?: boolean;
  onPreviewChange?: (value: number) => void;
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
  commitOnRelease = false,
  onPreviewChange,
  onChange,
}: SliderRowProps) {
  const [draft, setDraft] = useState(value);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) setDraft(value);
  }, [value, dragging]);

  const activeVal = commitOnRelease ? draft : value;

  const commitDraft = (nextVal: number) => {
    setDragging(false);
    if (nextVal !== value) onChange(nextVal);
  };

  useEffect(() => {
    if (!commitOnRelease || !dragging) return;
    const handleGlobalPointerUp = () => {
      commitDraft(draft);
    };
    window.addEventListener('pointerup', handleGlobalPointerUp);
    return () => window.removeEventListener('pointerup', handleGlobalPointerUp);
  }, [commitOnRelease, dragging, draft, value]);

  return (
    <label className="block space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-zinc-400">{label}</span>
        <span className="font-mono text-zinc-200">{display ?? activeVal.toFixed(2)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={activeVal}
        disabled={disabled}
        onPointerDown={() => commitOnRelease && setDragging(true)}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (commitOnRelease) {
            setDraft(next);
            onPreviewChange?.(next);
            if (!dragging) onChange(next);
          } else {
            onChange(next);
          }
        }}
        onKeyUp={(e) => {
          if (commitOnRelease) commitDraft(Number((e.target as HTMLInputElement).value));
        }}
        onBlur={(e) => {
          if (commitOnRelease && dragging) commitDraft(Number(e.target.value));
        }}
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
  const world = useWorldStore((s) => s.world);
  const selectedEntity = useWorldStore((s) => s.selectedEntity);
  const commitSpec = useWorldStore((s) => s.commitSpec);
  const updateSettlement = useWorldStore((s) => s.updateSettlement);
  const updateRiver = useWorldStore((s) => s.updateRiver);
  const updateRoad = useWorldStore((s) => s.updateRoad);
  const deleteSelectedEntity = useWorldStore((s) => s.deleteSelectedEntity);

  const [previewSizeMeters, setPreviewSizeMeters] = useState<number | null>(null);
  const shownSize = previewSizeMeters ?? spec.dimensions.sizeMeters;
  const shownMetrics = computeWorldScaleMetrics(shownSize);
  const activeTier = getWorldSizeTier(shownSize);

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
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] text-zinc-500">{selectedSettlement.id}</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    updateSettlement(selectedSettlement.id, { locked: !selectedSettlement.locked })
                  }
                  className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
                >
                  {selectedSettlement.locked ? (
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
                  disabled={selectedSettlement.locked}
                  onClick={deleteSelectedEntity}
                  className="rounded border border-red-500/30 bg-red-500/10 p-1 text-red-300 hover:bg-red-500/20 disabled:opacity-35"
                  title="Delete settlement"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] text-zinc-400">Name</span>
              <input
                type="text"
                disabled={selectedSettlement.locked}
                value={selectedSettlement.name}
                onChange={(e) =>
                  updateSettlement(selectedSettlement.id, { name: e.target.value })
                }
                className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100 disabled:opacity-40"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span className="text-[11px] text-zinc-400">Tier</span>
                <select
                  disabled={selectedSettlement.locked}
                  value={selectedSettlement.tier}
                  onChange={(e) =>
                    updateSettlement(selectedSettlement.id, {
                      tier: e.target.value as SettlementTier,
                    })
                  }
                  className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100 disabled:opacity-40"
                >
                  {SETTLEMENT_TIERS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-end gap-2 pb-1 text-zinc-300">
                <input
                  type="checkbox"
                  disabled={selectedSettlement.locked}
                  checked={selectedSettlement.fortified}
                  onChange={(e) =>
                    updateSettlement(selectedSettlement.id, { fortified: e.target.checked })
                  }
                  className="accent-amber-500"
                />
                <span>Fortified</span>
              </label>
            </div>

            <SliderRow
              label="Radius"
              value={selectedSettlement.radiusMeters}
              min={20}
              max={180}
              step={5}
              display={`${selectedSettlement.radiusMeters} m`}
              disabled={selectedSettlement.locked}
              onChange={(radiusMeters) =>
                updateSettlement(selectedSettlement.id, { radiusMeters })
              }
            />
            <SliderRow
              label="Anchor X"
              value={selectedSettlement.position.x}
              min={0.08}
              max={0.92}
              step={0.01}
              disabled={selectedSettlement.locked}
              onChange={(x) =>
                updateSettlement(selectedSettlement.id, {
                  position: { ...selectedSettlement.position, x },
                })
              }
            />
            <SliderRow
              label="Anchor Z"
              value={selectedSettlement.position.z}
              min={0.08}
              max={0.92}
              step={0.01}
              disabled={selectedSettlement.locked}
              onChange={(z) =>
                updateSettlement(selectedSettlement.id, {
                  position: { ...selectedSettlement.position, z },
                })
              }
            />
            <div className="rounded border border-zinc-800 bg-zinc-900/60 p-2 text-[11px] text-zinc-400">
              Generated structures:{' '}
              <span className="font-mono text-zinc-200">
                {world.settlements.find((s) => s.id === selectedSettlement.id)?.buildings.length ?? 0}
              </span>
            </div>
          </div>
        ) : selectedRiver ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] text-zinc-500">{selectedRiver.id}</span>
              <button
                type="button"
                disabled={selectedRiver.locked}
                onClick={deleteSelectedEntity}
                className="rounded border border-red-500/30 bg-red-500/10 p-1 text-red-300 hover:bg-red-500/20 disabled:opacity-35"
                title="Delete river"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-[11px] text-zinc-400">Name</span>
              <input
                type="text"
                disabled={selectedRiver.locked}
                value={selectedRiver.name}
                onChange={(e) => updateRiver(selectedRiver.id, { name: e.target.value })}
                className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100"
              />
            </label>
            <SliderRow
              label="Channel Width"
              value={selectedRiver.widthMeters}
              min={4}
              max={50}
              step={1}
              display={`${selectedRiver.widthMeters} m`}
              disabled={selectedRiver.locked}
              onChange={(widthMeters) => updateRiver(selectedRiver.id, { widthMeters })}
            />
            <SliderRow
              label="Carve Depth"
              value={selectedRiver.depthMeters}
              min={1}
              max={18}
              step={0.5}
              display={`${selectedRiver.depthMeters.toFixed(1)} m`}
              disabled={selectedRiver.locked}
              onChange={(depthMeters) => updateRiver(selectedRiver.id, { depthMeters })}
            />
            <SliderRow
              label="Source X"
              value={selectedRiver.source.x}
              min={0.05}
              max={0.95}
              step={0.01}
              disabled={selectedRiver.locked}
              onChange={(x) =>
                updateRiver(selectedRiver.id, { source: { ...selectedRiver.source, x } })
              }
            />
            <SliderRow
              label="Source Z"
              value={selectedRiver.source.z}
              min={0.05}
              max={0.95}
              step={0.01}
              disabled={selectedRiver.locked}
              onChange={(z) =>
                updateRiver(selectedRiver.id, { source: { ...selectedRiver.source, z } })
              }
            />
          </div>
        ) : selectedRoad ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] text-zinc-500">{selectedRoad.id}</span>
              <button
                type="button"
                disabled={selectedRoad.locked}
                onClick={deleteSelectedEntity}
                className="rounded border border-red-500/30 bg-red-500/10 p-1 text-red-300 hover:bg-red-500/20 disabled:opacity-35"
                title="Delete road"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-[11px] text-zinc-400">Road Class</span>
              <select
                disabled={selectedRoad.locked}
                value={selectedRoad.kind}
                onChange={(e) =>
                  updateRoad(selectedRoad.id, { kind: e.target.value as RoadKind })
                }
                className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100"
              >
                {ROAD_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k.replace('_', ' ')}
                  </option>
                ))}
              </select>
            </label>
            <div className="rounded border border-zinc-800 bg-zinc-900/60 p-2.5 space-y-1 text-zinc-400">
              <div>From: {selectedRoad.fromSettlementId}</div>
              <div>To: {selectedRoad.toSettlementId}</div>
              <div>
                A* Waypoints:{' '}
                <span className="font-mono text-zinc-200">
                  {world.roads.find((r) => r.id === selectedRoad.id)?.points.length ?? 0}
                </span>
              </div>
            </div>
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
                Landscape & Grid
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-zinc-400">Category</span>
                  <select
                    value={spec.geography.category}
                    onChange={(e) => {
                      const category = e.target.value as LandscapeCategory;
                      commitSpec({
                        ...spec,
                        geography: {
                          ...spec.geography,
                          category,
                          archetype:
                            category === 'island'
                              ? 'island'
                              : category === 'desert'
                                ? 'continent'
                                : 'valley',
                        },
                      });
                    }}
                    className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100"
                  >
                    {LANDSCAPE_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] text-zinc-400">Mountain Style</span>
                  <select
                    value={spec.geography.mountainStyle}
                    onChange={(e) =>
                      commitSpec({
                        ...spec,
                        geography: {
                          ...spec.geography,
                          mountainStyle: e.target.value as MountainStyle,
                        },
                      })
                    }
                    className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100"
                  >
                    {MOUNTAIN_STYLES.map((style) => (
                      <option key={style} value={style}>
                        {style.replace('_', ' ')}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-zinc-400">Resolution</span>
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

                <label className="flex items-end gap-2 pb-1 text-zinc-200">
                  <input
                    type="checkbox"
                    checked={spec.geography.waterEnabled}
                    onChange={(e) =>
                      commitSpec({
                        ...spec,
                        geography: {
                          ...spec.geography,
                          waterEnabled: e.target.checked,
                        },
                      })
                    }
                    className="accent-sky-400"
                  />
                  <span>Enable Water</span>
                </label>
              </div>

              <div className="space-y-2 rounded border border-zinc-800/80 bg-zinc-900/40 p-2">
                <SliderRow
                  label="World Size"
                  value={spec.dimensions.sizeMeters}
                  min={WORLD_SIZE_MIN_METERS}
                  max={WORLD_SIZE_MAX_METERS}
                  step={WORLD_SIZE_STEP_METERS}
                  commitOnRelease
                  display={`${shownSize} m · ${shownMetrics.tierLabel}`}
                  onPreviewChange={(v) => setPreviewSizeMeters(v)}
                  onChange={(sizeMeters) => {
                    setPreviewSizeMeters(null);
                    commitSpec(
                      { ...spec, dimensions: { ...spec.dimensions, sizeMeters } },
                      `World size set to ${sizeMeters}×${sizeMeters} m (${computeWorldScaleMetrics(sizeMeters).tierLabel})`,
                    );
                  }}
                />
                <div className="grid grid-cols-4 gap-1" role="group" aria-label="World size presets">
                  {WORLD_SIZE_PRESETS.map((preset) => {
                    const isActive = activeTier === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setPreviewSizeMeters(null);
                          commitSpec(
                            {
                              ...spec,
                              dimensions: { ...spec.dimensions, sizeMeters: preset.sizeMeters },
                            },
                            `World size: ${preset.label} (${preset.sizeMeters}×${preset.sizeMeters} m)`,
                          );
                        }}
                        title={`${preset.label} (${preset.sizeMeters}×${preset.sizeMeters} m) — ${preset.description}`}
                        className={`rounded border px-1 py-1 text-[10px] font-medium transition ${
                          isActive
                            ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                            : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                        }`}
                      >
                        {preset.shortLabel} · {(preset.sizeMeters / 1000).toFixed(1)}k
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-1 border-t border-zinc-800/80 pt-1.5 font-mono text-[10px] text-zinc-400">
                  <span>
                    Area:{' '}
                    <strong className="text-zinc-200">{shownMetrics.areaKm2.toFixed(2)} km²</strong>
                  </span>
                  <span>
                    Regions:{' '}
                    <strong className="text-emerald-300">
                      {previewSizeMeters !== null
                        ? `~${shownMetrics.estimatedRegionCount}`
                        : world.stats.geoRegionCount}
                    </strong>
                  </span>
                  <span>
                    Ranges: <strong className="text-zinc-200">{world.stats.mountainRangeCount}</strong>
                  </span>
                  <span>
                    Rivers/Lakes:{' '}
                    <strong className="text-sky-300">
                      {world.stats.riverCount}/{world.stats.lakeCount}
                    </strong>
                  </span>
                </div>
              </div>

              <SliderRow
                label="Elevation Range"
                value={spec.dimensions.maxElevationMeters}
                min={100}
                max={700}
                step={10}
                display={`${spec.dimensions.maxElevationMeters} m`}
                onChange={(maxElevationMeters) =>
                  commitSpec({ ...spec, dimensions: { ...spec.dimensions, maxElevationMeters } })
                }
              />

              {spec.geography.waterEnabled && (
                <SliderRow
                  label="Sea / Basin Level"
                  value={spec.dimensions.seaLevelNormalized}
                  min={0.04}
                  max={0.48}
                  step={0.01}
                  display={`${(spec.dimensions.seaLevelNormalized * 100).toFixed(0)}%`}
                  onChange={(seaLevelNormalized) =>
                    commitSpec({ ...spec, dimensions: { ...spec.dimensions, seaLevelNormalized } })
                  }
                />
              )}
            </section>

            <section className="space-y-3 border-t border-zinc-800 pt-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Mountains, Erosion & Detail
              </div>
              <SliderRow
                label="Mountain Intensity"
                value={spec.geography.mountainIntensity}
                min={0.1}
                max={1.0}
                step={0.02}
                onChange={(mountainIntensity) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, mountainIntensity } })
                }
              />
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
                label="Erosion Intensity"
                value={spec.geography.erosionIterations}
                min={0}
                max={40}
                step={1}
                display={String(spec.geography.erosionIterations)}
                onChange={(erosionIterations) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, erosionIterations } })
                }
              />
              <SliderRow
                label="Surface Detail"
                value={spec.geography.surfaceDetail}
                min={0}
                max={1}
                step={0.02}
                onChange={(surfaceDetail) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, surfaceDetail } })
                }
              />
              <SliderRow
                label="Material Variation"
                value={spec.geography.materialVariation}
                min={0}
                max={1}
                step={0.02}
                onChange={(materialVariation) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, materialVariation } })
                }
              />
              <SliderRow
                label="Snow Coverage"
                value={spec.geography.snowCoverage}
                min={0}
                max={1}
                step={0.02}
                display={`${(spec.geography.snowCoverage * 100).toFixed(0)}%`}
                onChange={(snowCoverage) =>
                  commitSpec({ ...spec, geography: { ...spec.geography, snowCoverage } })
                }
              />
            </section>

            <section className="space-y-3 border-t border-zinc-800 pt-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Lighting & Atmosphere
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
                min={8}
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
              <SliderRow
                label="Atmospheric Haze"
                value={spec.environment.fogDensity}
                min={0.00005}
                max={0.0008}
                step={0.00002}
                display={`${(spec.environment.fogDensity * 10000).toFixed(1)}`}
                onChange={(fogDensity) =>
                  commitSpec({
                    ...spec,
                    environment: { ...spec.environment, fogDensity },
                  })
                }
              />
              {spec.geography.waterEnabled && (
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
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
