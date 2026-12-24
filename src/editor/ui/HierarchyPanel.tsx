import {
  Castle,
  Compass,
  Crosshair,
  Globe,
  Layers,
  Lock,
  Route,
  Unlock,
  Waves,
} from 'lucide-react';
import type { RegionKind, RegionSpec } from '../../core';
import { useGeneratedWorld, useWorldStore } from '../state/useWorldStore';

function getRegionCenter(region: RegionSpec): { nx: number; nz: number } {
  if (region.shape.type === 'circle') {
    return { nx: region.shape.cx, nz: region.shape.cz };
  }
  return {
    nx: (region.shape.minX + region.shape.maxX) * 0.5,
    nz: (region.shape.minZ + region.shape.maxZ) * 0.5,
  };
}

const ADD_REGION_OPTIONS: readonly { kind: RegionKind; label: string }[] = [
  { kind: 'mountain_range', label: 'Mountain Range' },
  { kind: 'valley', label: 'Valley' },
  { kind: 'lake_basin', label: 'Lake Basin' },
  { kind: 'forest', label: 'Forest' },
  { kind: 'desert', label: 'Desert' },
  { kind: 'plains', label: 'Plains' },
  { kind: 'tundra', label: 'Tundra' },
];

export function HierarchyPanel() {
  const spec = useWorldStore((s) => s.spec);
  const world = useGeneratedWorld();
  const selectedEntity = useWorldStore((s) => s.selectedEntity);
  const setSelectedEntity = useWorldStore((s) => s.setSelectedEntity);
  const addRegion = useWorldStore((s) => s.addRegion);
  const updateRegion = useWorldStore((s) => s.updateRegion);
  const addSettlement = useWorldStore((s) => s.addSettlement);
  const addRiver = useWorldStore((s) => s.addRiver);
  const requestFocusOnNormalized = useWorldStore((s) => s.requestFocusOnNormalized);

  const isSelected = (kind: typeof selectedEntity.kind, id: string) =>
    selectedEntity.kind === kind && selectedEntity.id === id;

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950 text-xs">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
        <span className="font-semibold uppercase tracking-wider text-[11px] text-zinc-400">
          Scene Hierarchy
        </span>
        <span className="font-mono text-[10px] text-zinc-500">v{spec.schemaVersion}</span>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-4">
        <div>
          <button
            type="button"
            onClick={() => setSelectedEntity({ kind: 'world', id: spec.id })}
            className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition ${
              isSelected('world', spec.id)
                ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/40'
                : 'text-zinc-200 hover:bg-zinc-900'
            }`}
          >
            <Globe className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="truncate font-medium">{spec.name}</span>
          </button>
        </div>

        <section>
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              <Compass className="h-3 w-3 text-emerald-400" />
              Geo Regions ({world.geoRegions.length})
            </span>
          </div>
          <div className="max-h-44 overflow-y-auto space-y-0.5 pr-0.5">
            {world.geoRegions.map((geo) => (
              <div
                key={geo.id}
                className="group flex items-center justify-between rounded px-2 py-1 text-zinc-300 hover:bg-zinc-900"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11px] text-zinc-200">
                    {geo.name}
                    {geo.isCore && (
                      <span className="ml-1 rounded bg-amber-500/15 px-1 text-[9px] text-amber-300">
                        core
                      </span>
                    )}
                  </div>
                  <div className="truncate text-[10px] text-zinc-500">
                    {geo.type.replace('_', ' ')}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => requestFocusOnNormalized(geo.nx, geo.nz)}
                  className="rounded p-0.5 text-zinc-500 opacity-70 group-hover:opacity-100 hover:bg-zinc-800 hover:text-zinc-100"
                  title={`Focus camera on ${geo.name}`}
                >
                  <Crosshair className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </section>

        <section>
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              <Layers className="h-3 w-3" />
              Custom Regions ({spec.regions.length})
            </span>
            <select
              aria-label="Add terrain region"
              value=""
              onChange={(e) => {
                if (e.target.value) addRegion(e.target.value as RegionKind);
              }}
              className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-300 hover:bg-amber-500/20 focus:outline-none"
            >
              <option value="" disabled>
                + Add
              </option>
              {ADD_REGION_OPTIONS.map((opt) => (
                <option key={opt.kind} value={opt.kind} className="bg-zinc-900 text-zinc-100">
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-0.5">
            {spec.regions.length === 0 ? (
              <div className="px-2 py-1.5 text-zinc-500">No regions defined.</div>
            ) : (
              spec.regions.map((region) => {
                const center = getRegionCenter(region);
                return (
                  <div
                    key={region.id}
                    className={`group flex items-center justify-between rounded px-2 py-1.5 ${
                      isSelected('region', region.id)
                        ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/40'
                        : 'text-zinc-300 hover:bg-zinc-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedEntity({ kind: 'region', id: region.id })}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <Compass className="h-3 w-3 shrink-0 text-sky-400" />
                      <span className="truncate">{region.name}</span>
                    </button>
                    <div className="flex items-center gap-0.5 opacity-70 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => requestFocusOnNormalized(center.nx, center.nz)}
                        className="rounded p-0.5 hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100"
                        title="Focus camera on region"
                      >
                        <Crosshair className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => updateRegion(region.id, { locked: !region.locked })}
                        className="rounded p-0.5 hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100"
                        title={region.locked ? 'Unlock region' : 'Lock region'}
                      >
                        {region.locked ? (
                          <Lock className="h-3 w-3 text-amber-400" />
                        ) : (
                          <Unlock className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <section>
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              <Castle className="h-3 w-3" />
              Settlements ({spec.settlements.length})
            </span>
            <button
              type="button"
              onClick={() => addSettlement('village')}
              className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-zinc-800"
              title="Add village"
            >
              + Add
            </button>
          </div>
          <div className="space-y-0.5">
            {spec.settlements.length === 0 ? (
              <div className="px-2 py-1 text-zinc-600">None in spec</div>
            ) : (
              spec.settlements.map((s) => {
                const gen = world.settlements.find((g) => g.id === s.id);
                const focusX = gen?.center.nx ?? s.position.x;
                const focusZ = gen?.center.nz ?? s.position.z;
                return (
                  <div
                    key={s.id}
                    className={`group flex items-center justify-between rounded px-2 py-1.5 ${
                      isSelected('settlement', s.id)
                        ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/40'
                        : 'text-zinc-300 hover:bg-zinc-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedEntity({ kind: 'settlement', id: s.id })}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <span className="truncate">{s.name}</span>
                      <span className="rounded bg-zinc-800 px-1 py-0.2 text-[10px] text-zinc-400">
                        {s.tier}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => requestFocusOnNormalized(focusX, focusZ)}
                      className="rounded p-0.5 text-zinc-500 opacity-70 group-hover:opacity-100 hover:bg-zinc-800 hover:text-zinc-100"
                      title="Focus camera"
                    >
                      <Crosshair className="h-3 w-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <section>
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              <Waves className="h-3 w-3" />
              Rivers ({spec.rivers.length})
            </span>
            <button
              type="button"
              onClick={addRiver}
              className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-zinc-800"
              title="Add river"
            >
              + Add
            </button>
          </div>
          <div className="space-y-0.5">
            {spec.rivers.map((r) => (
              <div
                key={r.id}
                className={`group flex items-center justify-between rounded px-2 py-1 ${
                  isSelected('river', r.id)
                    ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/40'
                    : 'text-zinc-300 hover:bg-zinc-900'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedEntity({ kind: 'river', id: r.id })}
                  className="min-w-0 flex-1 truncate text-left"
                >
                  {r.name}
                </button>
                <button
                  type="button"
                  onClick={() => requestFocusOnNormalized(r.source.x, r.source.z)}
                  className="rounded p-0.5 text-zinc-500 opacity-70 group-hover:opacity-100 hover:bg-zinc-800 hover:text-zinc-100"
                  title="Focus river source"
                >
                  <Crosshair className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </section>

        <section>
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              <Route className="h-3 w-3" />
              Roads ({spec.roads.length})
            </span>
          </div>
          <div className="space-y-0.5">
            {spec.roads.map((road) => (
              <button
                key={road.id}
                type="button"
                onClick={() => setSelectedEntity({ kind: 'road', id: road.id })}
                className={`flex w-full items-center justify-between rounded px-2 py-1 text-left ${
                  isSelected('road', road.id)
                    ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/40'
                    : 'text-zinc-300 hover:bg-zinc-900'
                }`}
              >
                <span className="truncate">{road.name}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </aside>
  );
}
