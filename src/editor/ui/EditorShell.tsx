import { useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { useWorldStore } from '../state/useWorldStore';
import { HierarchyPanel } from './HierarchyPanel';
import { InspectorPanel } from './InspectorPanel';
import { TopBar } from './TopBar';
import { ViewportCanvas } from './ViewportCanvas';

function StartupScreen() {
  const isGenerating = useWorldStore((s) => s.isGenerating);
  const statusNotice = useWorldStore((s) => s.statusNotice);
  const loadPreset = useWorldStore((s) => s.loadPreset);

  return (
    <div className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-zinc-950 text-xs text-zinc-300">
      {isGenerating ? (
        <div role="status" className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
          <span>Generating world...</span>
        </div>
      ) : (
        <>
          <span role="alert" className="text-red-300">
            {statusNotice?.text ?? 'World generation failed'}
          </span>
          <button
            type="button"
            onClick={() => loadPreset('alpine_valley')}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            Load default world
          </button>
        </>
      )}
    </div>
  );
}

export function EditorShell() {
  const hasWorld = useWorldStore((s) => s.world !== null);
  const undo = useWorldStore((s) => s.undo);
  const redo = useWorldStore((s) => s.redo);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isSlider = target instanceof HTMLInputElement && target.type === 'range';
      if (target && !isSlider && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo]);

  if (!hasWorld) return <StartupScreen />;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      <TopBar />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <HierarchyPanel />
        <ViewportCanvas />
        <InspectorPanel />
      </div>
    </div>
  );
}
