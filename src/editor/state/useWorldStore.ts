import { create } from 'zustand';
import {
  WORLD_PRESETS,
  applyWorldActionBatch,
  createAlpineValleySpec,
  parseWorldSpecJson,
  serializeWorldSpec,
  validateWorldSpec,
  type CameraPreset,
  type GeneratedWorld,
  type QualityProfile,
  type RegionKind,
  type RegionSpec,
  type RiverSpec,
  type RoadSpec,
  type SelectedEntity,
  type SettlementSpec,
  type ViewportMode,
  type WorldSpec,
} from '../../core';
import { generateWorldAsync } from '../../generation';

const STORAGE_KEY = 'worldforge.currentSpec.v2';
const MAX_HISTORY = 50;

export interface TerrainSample {
  nx: number;
  nz: number;
  worldX: number;
  worldZ: number;
  elevationMeters: number;
  slopeDeg: number;
  moisturePct: number;
  waterDepthMeters: number;
  biomeLabel: string;
}

export interface StatusNotice {
  tone: 'info' | 'error';
  text: string;
}

interface WorldStoreState {
  spec: WorldSpec;
  /** Latest generated world, or null until the first generation finishes. */
  world: GeneratedWorld | null;
  /** Spec that `world` represents; lags behind `spec` while a new world is generating. */
  worldSpec: WorldSpec;
  past: WorldSpec[];
  future: WorldSpec[];
  selectedEntity: SelectedEntity;
  wireframe: boolean;
  showRegionOverlays: boolean;
  viewMode: ViewportMode;
  qualityProfile: QualityProfile;
  isGenerating: boolean;
  hoverSample: TerrainSample | null;
  statusNotice: StatusNotice | null;
  focusRequest: { nx: number; nz: number; nonce: number } | null;
  cameraPresetRequest: { preset: CameraPreset; nonce: number } | null;

  commitSpec: (nextSpec: WorldSpec, notice?: string, resetCamera?: boolean) => boolean;
  dispatchActions: (actions: readonly unknown[]) => boolean;
  undo: () => void;
  redo: () => void;
  loadPreset: (presetId: string) => void;
  randomizeSeed: () => void;
  regenerateRegion: (regionId: string) => void;
  importSpecFromJson: (rawJson: string) => boolean;
  exportSpecToJson: () => string;
  addRegion: (kind: RegionKind) => void;
  updateRegion: (id: string, patch: Partial<RegionSpec>) => void;
  addSettlement: (tier: SettlementSpec['tier']) => void;
  updateSettlement: (id: string, patch: Partial<SettlementSpec>) => void;
  addRiver: () => void;
  updateRiver: (id: string, patch: Partial<RiverSpec>) => void;
  updateRoad: (id: string, patch: Partial<RoadSpec>) => void;
  deleteSelectedEntity: () => void;
  setSelectedEntity: (entity: SelectedEntity) => void;
  setWireframe: (wireframe: boolean) => void;
  setShowRegionOverlays: (show: boolean) => void;
  setViewMode: (mode: ViewportMode) => void;
  setQualityProfile: (profile: QualityProfile) => void;
  setHoverSample: (sample: TerrainSample | null) => void;
  clearNotice: () => void;
  requestFocusOnNormalized: (nx: number, nz: number) => void;
  requestCameraPreset: (preset: CameraPreset) => void;
}

function loadInitialSpec(): WorldSpec {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = parseWorldSpecJson(saved);
        if (parsed.ok) return parsed.data;
      }
    }
  } catch {
    // Fall back cleanly if storage is unavailable
  }
  return createAlpineValleySpec();
}

function persistSpecDraft(spec: WorldSpec): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, serializeWorldSpec(spec));
    }
  } catch {
    // Ignore storage quota errors without breaking editing
  }
}

const initialSpec = loadInitialSpec();

/** Identifies everything that affects generation, leaving out presentation-only and bookkeeping fields. */
function generationKey(spec: WorldSpec): string {
  const { name: _name, createdAt: _created, updatedAt: _updated, environment: _env, ...inputs } = spec;
  return JSON.stringify(inputs);
}

export const useWorldStore = create<WorldStoreState>((set, get) => {
  let activeGenToken = 0;
  let worldKey: string | null = null;
  let inFlightKey: string | null = null;
  let vistaOnArrival = false;

  const showWorld = (patch: Partial<WorldStoreState>) => {
    const resetCamera = vistaOnArrival;
    vistaOnArrival = false;
    set((s) => ({
      ...patch,
      worldSpec: s.spec,
      isGenerating: false,
      ...(resetCamera && {
        cameraPresetRequest: {
          preset: 'vista' as const,
          nonce: (s.cameraPresetRequest?.nonce ?? 0) + 1,
        },
      }),
    }));
  };

  /** Brings the displayed world up to date with `spec`, generating only when its inputs changed. */
  const syncWorld = (spec: WorldSpec, resetCamera = false) => {
    if (resetCamera) vistaOnArrival = true;
    const key = generationKey(spec);

    if (key === worldKey) {
      activeGenToken++;
      inFlightKey = null;
      showWorld({});
      return;
    }
    if (key === inFlightKey) return;

    const token = ++activeGenToken;
    inFlightKey = key;
    set({ isGenerating: true });

    generateWorldAsync(spec)
      .then((nextWorld) => {
        if (token !== activeGenToken) return;
        worldKey = key;
        inFlightKey = null;
        showWorld({ world: nextWorld });
      })
      .catch((err) => {
        if (token !== activeGenToken) return;
        inFlightKey = null;
        vistaOnArrival = false;
        set({
          isGenerating: false,
          statusNotice: {
            tone: 'error',
            text: err instanceof Error ? err.message : 'Generation failed',
          },
        });
      });
  };

  // Deferred so the initial state below is in place before generation reports back
  queueMicrotask(() => syncWorld(get().spec));

  return {
    spec: initialSpec,
    world: null,
    worldSpec: initialSpec,
    past: [],
    future: [],
    selectedEntity: { kind: 'world', id: initialSpec.id },
    wireframe: false,
    showRegionOverlays: false,
    viewMode: 'shaded',
    qualityProfile: 'balanced',
    isGenerating: true,
    hoverSample: null,
    statusNotice: null,
    focusRequest: null,
    cameraPresetRequest: null,

    commitSpec: (candidate, notice, resetCamera) => {
      const stamped: WorldSpec = { ...candidate, updatedAt: new Date().toISOString() };
      const validated = validateWorldSpec(stamped);
      if (!validated.ok) {
        const summary = validated.issues.map((i) => `${i.path}: ${i.message}`).join(' | ');
        set({ statusNotice: { tone: 'error', text: `Spec rejected: ${summary}` } });
        return false;
      }

      const current = get().spec;
      persistSpecDraft(validated.data);

      set((state) => ({
        spec: validated.data,
        past: [...state.past.slice(-(MAX_HISTORY - 1)), current],
        future: [],
        statusNotice: notice ? { tone: 'info', text: notice } : null,
      }));
      syncWorld(validated.data, resetCamera);
      return true;
    },

    dispatchActions: (actions) => {
      const current = get().spec;
      const result = applyWorldActionBatch(current, actions);
      if (!result.ok) {
        const reason = result.rejected.map((r) => `${r.type}: ${r.reason}`).join(' | ');
        set({ statusNotice: { tone: 'error', text: reason } });
        return false;
      }

      persistSpecDraft(result.spec);
      set((state) => ({
        spec: result.spec,
        past: [...state.past.slice(-(MAX_HISTORY - 1)), current],
        future: [],
        statusNotice: {
          tone: 'info',
          text: result.appliedSummaries.join('; ') || 'World updated',
        },
      }));
      syncWorld(result.spec);
      return true;
    },

    undo: () => {
      const { past, spec, future } = get();
      if (past.length === 0) return;
      const previous = past[past.length - 1]!;
      persistSpecDraft(previous);
      set({
        spec: previous,
        past: past.slice(0, -1),
        future: [spec, ...future.slice(0, MAX_HISTORY - 1)],
        selectedEntity: { kind: 'world', id: previous.id },
        statusNotice: { tone: 'info', text: 'Undid last change' },
      });
      syncWorld(previous);
    },

    redo: () => {
      const { past, spec, future } = get();
      if (future.length === 0) return;
      const next = future[0]!;
      persistSpecDraft(next);
      set({
        spec: next,
        past: [...past.slice(-(MAX_HISTORY - 1)), spec],
        future: future.slice(1),
        selectedEntity: { kind: 'world', id: next.id },
        statusNotice: { tone: 'info', text: 'Redid change' },
      });
      syncWorld(next);
    },

    loadPreset: (presetId) => {
      const preset = WORLD_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      const nextSpec = preset.create();
      const ok = get().commitSpec(nextSpec, `Loaded "${preset.label}"`, true);
      if (ok) {
        set({ selectedEntity: { kind: 'world', id: nextSpec.id } });
      }
    },

    randomizeSeed: () => {
      const { spec, commitSpec } = get();
      const rand = Math.floor(Math.random() * 900000 + 100000);
      const nextSeed = `wf-${rand}`;
      commitSpec({ ...spec, seed: nextSeed }, `Generated new seed "${nextSeed}"`);
    },

    regenerateRegion: (regionId) => {
      const salt = `reroll-${Math.floor(Math.random() * 90000 + 10000)}`;
      get().dispatchActions([{ type: 'REGENERATE_REGION', regionId, newSalt: salt }]);
    },

    importSpecFromJson: (rawJson) => {
      const parsed = parseWorldSpecJson(rawJson);
      if (!parsed.ok) {
        const msg = parsed.issues.map((i) => `${i.path}: ${i.message}`).join(' | ');
        set({ statusNotice: { tone: 'error', text: `Failed to load project: ${msg}` } });
        return false;
      }
      const ok = get().commitSpec(parsed.data, `Loaded "${parsed.data.name}"`, true);
      if (ok) {
        set({ selectedEntity: { kind: 'world', id: parsed.data.id } });
      }
      return ok;
    },

    exportSpecToJson: () => serializeWorldSpec(get().spec),

    addRegion: (kind) => {
      const { spec, dispatchActions } = get();
      const suffix = (spec.regions.length + 1).toString().padStart(2, '0');
      const id = `reg_${kind}_${suffix}_${Date.now().toString(36).slice(-4)}`;
      const defaults: Record<
        RegionKind,
        { label: string; delta: number; biome?: RegionSpec['biomeOverride'] }
      > = {
        mountain_range: { label: 'Mountain Range', delta: 0.24 },
        forest: { label: 'Woodland', delta: 0.02, biome: 'forest' },
        valley: { label: 'Valley Basin', delta: -0.14 },
        plains: { label: 'Meadow', delta: 0.01, biome: 'plains' },
        desert: { label: 'Sandstone Mesa', delta: 0.08, biome: 'desert' },
        tundra: { label: 'Alpine Heath', delta: 0.08, biome: 'tundra' },
        coast: { label: 'Coastal Shelf', delta: -0.06, biome: 'beach' },
        lake_basin: { label: 'Lake Basin', delta: -0.18 },
      };
      const cfg = defaults[kind];
      const region: RegionSpec = {
        id,
        name: `${cfg.label} ${suffix}`,
        kind,
        shape: { type: 'circle', cx: 0.5, cz: 0.5, radius: 0.2, falloff: 0.5 },
        elevationDelta: cfg.delta,
        biomeOverride: cfg.biome,
        vegetationDensity: kind === 'forest' ? 0.85 : 0.35,
        locked: false,
      };

      if (dispatchActions([{ type: 'CREATE_REGION', region }])) {
        set({ selectedEntity: { kind: 'region', id }, showRegionOverlays: true });
      }
    },

    updateRegion: (id, patch) => {
      const { spec, commitSpec } = get();
      const nextRegions = spec.regions.map((r) => (r.id === id ? { ...r, ...patch } : r));
      commitSpec({ ...spec, regions: nextRegions });
    },

    addSettlement: (tier) => {
      const { spec, dispatchActions } = get();
      const suffix = (spec.settlements.length + 1).toString().padStart(2, '0');
      const id = `set_${tier}_${suffix}_${Date.now().toString(36).slice(-4)}`;
      const settlement: SettlementSpec = {
        id,
        name: `${tier.charAt(0).toUpperCase() + tier.slice(1)} ${suffix}`,
        tier,
        position: { x: 0.5, z: 0.5 },
        radiusMeters: tier === 'capital' ? 95 : tier === 'town' ? 65 : tier === 'village' ? 42 : 28,
        fortified: tier === 'capital',
        locked: false,
      };
      if (dispatchActions([{ type: 'PLACE_SETTLEMENT', settlement }])) {
        set({ selectedEntity: { kind: 'settlement', id } });
      }
    },

    updateSettlement: (id, patch) => {
      const { spec, commitSpec } = get();
      const nextSettlements = spec.settlements.map((s) => (s.id === id ? { ...s, ...patch } : s));
      commitSpec({ ...spec, settlements: nextSettlements });
    },

    addRiver: () => {
      const { spec, dispatchActions } = get();
      const suffix = (spec.rivers.length + 1).toString().padStart(2, '0');
      const id = `riv_${suffix}_${Date.now().toString(36).slice(-4)}`;
      const river: RiverSpec = {
        id,
        name: `River ${suffix}`,
        source: { x: 0.55, z: 0.3 },
        widthMeters: 16,
        depthMeters: 4.5,
        locked: false,
      };
      if (dispatchActions([{ type: 'CREATE_RIVER', river }])) {
        set({ selectedEntity: { kind: 'river', id } });
      }
    },

    updateRiver: (id, patch) => {
      const { spec, commitSpec } = get();
      const nextRivers = spec.rivers.map((r) => (r.id === id ? { ...r, ...patch } : r));
      commitSpec({ ...spec, rivers: nextRivers });
    },

    updateRoad: (id, patch) => {
      const { spec, commitSpec } = get();
      const nextRoads = spec.roads.map((r) => (r.id === id ? { ...r, ...patch } : r));
      commitSpec({ ...spec, roads: nextRoads });
    },

    deleteSelectedEntity: () => {
      const { selectedEntity, spec, dispatchActions } = get();
      if (selectedEntity.kind === 'world') return;
      const ok = dispatchActions([
        {
          type: 'DELETE_ENTITY',
          entityKind: selectedEntity.kind,
          entityId: selectedEntity.id,
        },
      ]);
      if (ok) {
        set({ selectedEntity: { kind: 'world', id: spec.id } });
      }
    },

    setSelectedEntity: (selectedEntity) => set({ selectedEntity }),
    setWireframe: (wireframe) => set({ wireframe }),
    setShowRegionOverlays: (showRegionOverlays) => set({ showRegionOverlays }),
    setViewMode: (viewMode) => set({ viewMode }),
    setQualityProfile: (qualityProfile) => set({ qualityProfile }),
    setHoverSample: (hoverSample) => set({ hoverSample }),
    clearNotice: () => set({ statusNotice: null }),
    requestFocusOnNormalized: (nx, nz) =>
      set((s) => ({ focusRequest: { nx, nz, nonce: (s.focusRequest?.nonce ?? 0) + 1 } })),
    requestCameraPreset: (preset) =>
      set((s) => ({
        cameraPresetRequest: { preset, nonce: (s.cameraPresetRequest?.nonce ?? 0) + 1 },
      })),
  };
});

/** The generated world, for components mounted only after the first generation has finished. */
export function useGeneratedWorld(): GeneratedWorld {
  const world = useWorldStore((s) => s.world);
  if (!world) throw new Error('useGeneratedWorld requires a generated world');
  return world;
}
