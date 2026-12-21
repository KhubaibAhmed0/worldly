import { useRef } from 'react';
import {
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Grid,
  Loader2,
  Mountain,
  Redo2,
  RotateCcw,
  Shuffle,
  Undo2,
} from 'lucide-react';
import { WORLD_PRESETS, type ViewportMode } from '../../core';
import { useWorldStore } from '../state/useWorldStore';

const VIEW_MODES: readonly { id: ViewportMode; label: string }[] = [
  { id: 'shaded', label: 'Shaded' },
  { id: 'elevation', label: 'Elev' },
  { id: 'moisture', label: 'Moist' },
  { id: 'slope', label: 'Slope' },
];

export function TopBar() {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const spec = useWorldStore((s) => s.spec);
  const world = useWorldStore((s) => s.world);
  const pastCount = useWorldStore((s) => s.past.length);
  const futureCount = useWorldStore((s) => s.future.length);
  const wireframe = useWorldStore((s) => s.wireframe);
  const showRegionOverlays = useWorldStore((s) => s.showRegionOverlays);
  const viewMode = useWorldStore((s) => s.viewMode);
  const isGenerating = useWorldStore((s) => s.isGenerating);

  const undo = useWorldStore((s) => s.undo);
  const redo = useWorldStore((s) => s.redo);
  const loadPreset = useWorldStore((s) => s.loadPreset);
  const randomizeSeed = useWorldStore((s) => s.randomizeSeed);
  const importSpecFromJson = useWorldStore((s) => s.importSpecFromJson);
  const exportSpecToJson = useWorldStore((s) => s.exportSpecToJson);
  const setWireframe = useWorldStore((s) => s.setWireframe);
  const setShowRegionOverlays = useWorldStore((s) => s.setShowRegionOverlays);
  const setViewMode = useWorldStore((s) => s.setViewMode);
  const requestCameraReset = useWorldStore((s) => s.requestCameraReset);

  const handleSaveJson = () => {
    const json = exportSpecToJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    link.href = url;
    link.download = `${safeName || 'world'}.worldforge.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleOpenFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    importSpecFromJson(text);
    event.target.value = '';
  };

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950 px-3 text-xs">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex shrink-0 items-center gap-2 pr-2 border-r border-zinc-800">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-amber-500/15 text-amber-400 border border-amber-500/30">
            <Mountain className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <div className="font-semibold tracking-tight text-zinc-100">WorldForge</div>
            <div className="text-[10px] text-zinc-500">v0.2 Terrain</div>
          </div>
        </div>

        <select
          aria-label="Load world preset"
          className="max-w-44 truncate rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-200 focus:border-amber-500 focus:outline-none"
          value=""
          onChange={(e) => {
            if (e.target.value) loadPreset(e.target.value);
          }}
        >
          <option value="" disabled>
            {spec.name}
          </option>
          {WORLD_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </select>

        <div className="flex items-center gap-1 border-l border-zinc-800 pl-2.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800"
            title="Open WorldSpec JSON"
          >
            <FolderOpen className="h-3.5 w-3.5 text-zinc-400" />
            <span className="hidden xl:inline">Load</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.worldforge.json"
            onChange={handleOpenFile}
            className="hidden"
          />

          <button
            type="button"
            onClick={handleSaveJson}
            className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800"
            title="Save WorldSpec JSON"
          >
            <Download className="h-3.5 w-3.5 text-zinc-400" />
            <span className="hidden xl:inline">Save</span>
          </button>
        </div>

        <div className="flex items-center gap-1 border-l border-zinc-800 pl-2.5">
          <button
            type="button"
            onClick={undo}
            disabled={pastCount === 0}
            className="rounded border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35 disabled:hover:bg-zinc-900"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={futureCount === 0}
            className="rounded border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35 disabled:hover:bg-zinc-900"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={randomizeSeed}
            className="ml-0.5 flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-300 hover:bg-amber-500/20"
            title="Generate with a new deterministic seed"
          >
            <Shuffle className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Seed</span>
          </button>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <div className="hidden xl:flex items-center gap-2.5 rounded border border-zinc-800/80 bg-zinc-900/70 px-2.5 py-1 font-mono text-[11px] text-zinc-400">
          {isGenerating && <Loader2 className="h-3 w-3 animate-spin text-amber-400" />}
          <span>{world.terrain.resolution}²</span>
          <span>Land {(world.stats.landFraction * 100).toFixed(0)}%</span>
          {world.stats.lakeFraction > 0.001 && (
            <span className="text-sky-400">
              Lakes {(world.stats.lakeFraction * 100).toFixed(1)}%
            </span>
          )}
          <span>{world.stats.generationTimeMs.toFixed(0)} ms</span>
        </div>

        <div
          className="flex items-center rounded border border-zinc-800 bg-zinc-900 p-0.5"
          role="group"
          aria-label="Viewport visualization mode"
        >
          {VIEW_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setViewMode(m.id)}
              className={`rounded px-2 py-0.5 text-[11px] transition ${
                viewMode === m.id
                  ? 'bg-amber-500/20 text-amber-300 font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setShowRegionOverlays(!showRegionOverlays)}
          className={`flex items-center gap-1 rounded border px-2 py-1 ${
            showRegionOverlays
              ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
              : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:bg-zinc-800'
          }`}
          title="Toggle Region Overlays"
        >
          {showRegionOverlays ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          onClick={() => setWireframe(!wireframe)}
          className={`flex items-center gap-1 rounded border px-2 py-1 ${
            wireframe
              ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
              : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:bg-zinc-800'
          }`}
          title="Toggle Terrain Wireframe"
        >
          <Grid className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={requestCameraReset}
          className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 hover:bg-zinc-800"
          title="Reset Camera"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
