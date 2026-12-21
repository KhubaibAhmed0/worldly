import { create } from 'zustand';
import {
  WORLD_PRESETS,
  applyWorldActionBatch,
  createMedievalIslandSpec,
  parseWorldSpecJson,
  serializeWorldSpec,
  validateWorldSpec,
  type GeneratedWorld,
  type RegionKind,
  type RegionSpec,
  type SelectedEntity,
  type ViewportMode,
  type WorldSpec,
} from '../../core';
import { generateWorld, generateWorldAsync } from '../../generation';

const STORAGE_KEY = 'worldforge.currentSpec.v1';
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
  world: GeneratedWorld;
  past: WorldSpec[];
  future: WorldSpec[];
  selectedEntity: SelectedEntity;
  wireframe: boolean;
  showRegionOverlays: boolean;
  viewMode: ViewportMode;
  isGenerating: boolean;
  hoverSample: TerrainSample | null;
  statusNotice: StatusNotice | null;
  focusRequest: { nx: number; nz: number; nonce: number } | null;
  resetCameraNonce: number;

  commitSpec: (nextSpec: WorldSpec, notice?: string) => boolean;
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
  deleteSelectedEntity: () => void;
  setSelectedEntity: (entity: SelectedEntity) => void;
  setWireframe: (wireframe: boolean) => void;
  setShowRegionOverlays: (show: boolean) => void;
  setViewMode: (mode: ViewportMode) => void;
  setHoverSample: (sample: TerrainSample | null) => void;
  clearNotice: () => void;
  requestFocusOnNormalized: (nx: number, nz: number) => void;
  requestCameraReset: () => void;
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
  return createMedievalIslandSpec();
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
const initialWorld = generateWorld(initialSpec);
let activeGenToken = 0;

export const useWorldStore = create<WorldStoreState>((set, get) => {
  const triggerAsyncGeneration = (spec: WorldSpec) => {
    const token = ++activeGenToken;
    set({ isGenerating: true });

    generateWorldAsync(spec)
      .then((nextWorld) => {
        if (token !== activeGenToken) return;
        set({ world: nextWorld, isGenerating: false });
      })
      .catch((err) => {
        if (token !== activeGenToken) return;
        set({
          isGenerating: false,
          statusNotice: {
            tone: 'error',
            text: err instanceof Error ? err.message : 'Generation failed',
          },
        });
      });
  };

  return {
    spec: initialSpec,
    world: initialWorld,
    past: [],
    future: [],
    selectedEntity: { kind: 'world', id: initialSpec.id },
    wireframe: false,
    showRegionOverlays: true,
    viewMode: 'shaded',
    isGenerating: false,
    hoverSample: null,
    statusNotice: null,
    focusRequest: null,
    resetCameraNonce: 0,

    commitSpec: (candidate, notice) => {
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
      triggerAsyncGeneration(validated.data);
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
      triggerAsyncGeneration(result.spec);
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
      triggerAsyncGeneration(previous);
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
      triggerAsyncGeneration(next);
    },

    loadPreset: (presetId) => {
      const preset = WORLD_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      const nextSpec = preset.create();
      const ok = get().commitSpec(nextSpec, `Loaded preset "${preset.label}"`);
      if (ok) {
        set((s) => ({
          selectedEntity: { kind: 'world', id: nextSpec.id },
          resetCameraNonce: s.resetCameraNonce + 1,
        }));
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
      const ok = get().commitSpec(parsed.data, `Loaded "${parsed.data.name}"`);
      if (ok) {
        set((s) => ({
          selectedEntity: { kind: 'world', id: parsed.data.id },
          resetCameraNonce: s.resetCameraNonce + 1,
        }));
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
        mountain_range: { label: 'Mountain Range', delta: 0.28 },
        forest: { label: 'Woodland', delta: 0.03, biome: 'forest' },
        valley: { label: 'River Valley', delta: -0.14 },
        plains: { label: 'Open Plains', delta: 0.02, biome: 'plains' },
        desert: { label: 'Arid Basin', delta: 0.05, biome: 'desert' },
        tundra: { label: 'Frozen Steppe', delta: 0.08, biome: 'tundra' },
        coast: { label: 'Coastal Shelf', delta: -0.06, biome: 'beach' },
        lake_basin: { label: 'Lake Basin', delta: -0.24 },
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
        set({ selectedEntity: { kind: 'region', id } });
      }
    },

    updateRegion: (id, patch) => {
      const { spec, commitSpec } = get();
      const nextRegions = spec.regions.map((r) => (r.id === id ? { ...r, ...patch } : r));
      commitSpec({ ...spec, regions: nextRegions });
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
    setHoverSample: (hoverSample) => set({ hoverSample }),
    clearNotice: () => set({ statusNotice: null }),
    requestFocusOnNormalized: (nx, nz) =>
      set((s) => ({ focusRequest: { nx, nz, nonce: (s.focusRequest?.nonce ?? 0) + 1 } })),
    requestCameraReset: () => set((s) => ({ resetCameraNonce: s.resetCameraNonce + 1 })),
  };
});
