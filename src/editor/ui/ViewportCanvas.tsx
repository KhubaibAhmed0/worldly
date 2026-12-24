import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { useGeneratedWorld, useWorldStore } from '../state/useWorldStore';
import { ViewportController } from '../viewport/ViewportController';

export function ViewportCanvas() {
  const containerRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<ViewportController | null>(null);

  // Render the spec the world was generated from, not the edited spec still being generated
  const worldSpec = useWorldStore((s) => s.worldSpec);
  const world = useGeneratedWorld();
  const selectedEntity = useWorldStore((s) => s.selectedEntity);
  const wireframe = useWorldStore((s) => s.wireframe);
  const showRegionOverlays = useWorldStore((s) => s.showRegionOverlays);
  const viewMode = useWorldStore((s) => s.viewMode);
  const qualityProfile = useWorldStore((s) => s.qualityProfile);
  const isGenerating = useWorldStore((s) => s.isGenerating);
  const hoverSample = useWorldStore((s) => s.hoverSample);
  const statusNotice = useWorldStore((s) => s.statusNotice);
  const focusRequest = useWorldStore((s) => s.focusRequest);
  const cameraPresetRequest = useWorldStore((s) => s.cameraPresetRequest);

  const setHoverSample = useWorldStore((s) => s.setHoverSample);
  const setSelectedEntity = useWorldStore((s) => s.setSelectedEntity);
  const clearNotice = useWorldStore((s) => s.clearNotice);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const controller = new ViewportController(el, {
      onHoverSample: setHoverSample,
      onSelectEntity: setSelectedEntity,
    });
    controllerRef.current = controller;
    const state = useWorldStore.getState();
    controller.setQualityProfile(state.qualityProfile);
    controller.setViewMode(state.viewMode);
    controller.setShowOverlays(state.showRegionOverlays);

    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, [setHoverSample, setSelectedEntity]);

  useEffect(() => {
    controllerRef.current?.setWorld(worldSpec, world, selectedEntity);
  }, [worldSpec, world]);

  useEffect(() => {
    controllerRef.current?.setSelection(selectedEntity);
  }, [selectedEntity]);

  useEffect(() => {
    controllerRef.current?.setWireframe(wireframe);
  }, [wireframe]);

  useEffect(() => {
    controllerRef.current?.setShowOverlays(showRegionOverlays);
  }, [showRegionOverlays]);

  useEffect(() => {
    controllerRef.current?.setViewMode(viewMode);
  }, [viewMode]);

  useEffect(() => {
    controllerRef.current?.setQualityProfile(qualityProfile);
  }, [qualityProfile]);

  useEffect(() => {
    if (focusRequest) {
      controllerRef.current?.focusNormalizedPoint(focusRequest.nx, focusRequest.nz);
    }
  }, [focusRequest]);

  useEffect(() => {
    if (cameraPresetRequest) {
      controllerRef.current?.applyCameraPreset(cameraPresetRequest.preset);
    }
  }, [cameraPresetRequest]);

  return (
    <main className="relative flex flex-1 flex-col overflow-hidden bg-zinc-950">
      <div ref={containerRef} className="relative flex-1 cursor-grab active:cursor-grabbing" />

      {isGenerating && (
        <div className="pointer-events-none absolute top-3 right-3 flex items-center gap-1.5 rounded border border-amber-500/30 bg-zinc-950/85 px-2.5 py-1 text-[11px] text-amber-300 backdrop-blur">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>Synthesizing...</span>
        </div>
      )}

      {statusNotice && (
        <div
          className={`absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-3 rounded-md border px-3 py-1.5 text-xs shadow-lg backdrop-blur ${
            statusNotice.tone === 'error'
              ? 'border-red-500/40 bg-red-950/90 text-red-200'
              : 'border-zinc-700 bg-zinc-900/90 text-zinc-200'
          }`}
        >
          <span>{statusNotice.text}</span>
          <button
            type="button"
            onClick={clearNotice}
            className="text-zinc-400 hover:text-zinc-100"
            aria-label="Dismiss notification"
          >
            ✕
          </button>
        </div>
      )}

      <footer className="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-zinc-800 bg-zinc-950/95 px-3 font-mono text-[11px] text-zinc-400">
        <div className="flex min-w-0 items-center gap-3 overflow-hidden whitespace-nowrap">
          {hoverSample ? (
            <>
              <span>
                UV ({hoverSample.nx.toFixed(2)}, {hoverSample.nz.toFixed(2)})
              </span>
              <span>Elev {hoverSample.elevationMeters.toFixed(1)} m</span>
              <span>Slope {hoverSample.slopeDeg.toFixed(0)}°</span>
              <span>Moist {hoverSample.moisturePct.toFixed(0)}%</span>
              {hoverSample.waterDepthMeters > 0.4 && (
                <span className="text-sky-400">
                  Depth {hoverSample.waterDepthMeters.toFixed(1)} m
                </span>
              )}
              <span className="truncate text-amber-300">{hoverSample.biomeLabel}</span>
            </>
          ) : (
            <span className="truncate text-zinc-500">
              LMB: orbit · RMB: pan · Scroll: zoom · Click: select region
            </span>
          )}
        </div>
        <div className="hidden lg:flex shrink-0 items-center gap-3 whitespace-nowrap text-zinc-500">
          <span>
            {world.terrain.sizeMeters}m ({world.stats.worldAreaKm2.toFixed(2)} km²)
          </span>
          <span className="text-emerald-400/90">{world.stats.geoRegionCount} regions</span>
          {world.stats.waterfallCount > 0 && (
            <span className="text-sky-400">{world.stats.waterfallCount} falls</span>
          )}
          <span>
            Elev {world.stats.minElevationMeters.toFixed(0)}–{world.stats.maxElevationMeters.toFixed(0)} m
          </span>
        </div>
      </footer>
    </main>
  );
}
