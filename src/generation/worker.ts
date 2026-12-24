import type { GeneratedWorld, WorldSpec } from '../core';
import { generateWorld } from './pipeline';

export interface WorkerRequestMessage {
  requestId: number;
  spec: WorldSpec;
}

export type WorkerResponseMessage =
  | { requestId: number; ok: true; world: GeneratedWorld }
  | { requestId: number; ok: false; error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequestMessage>) => void) | null;
  postMessage: (message: WorkerResponseMessage, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerScope;

workerScope.onmessage = (event: MessageEvent<WorkerRequestMessage>) => {
  const { requestId, spec } = event.data;
  try {
    const world = generateWorld(spec);
    const t = world.terrain;
    const s = world.scatter;
    const transferables: Transferable[] = [
      t.heights.buffer,
      t.slopes.buffer,
      t.waterLevel.buffer,
      t.waterDepth.buffer,
      t.flowAccumulation.buffer,
      t.moisture.buffer,
      t.temperature.buffer,
      t.biomes.buffer,
      s.kinds.buffer,
      s.nx.buffer,
      s.nz.buffer,
      s.yNorm.buffer,
      s.scale.buffer,
      s.rotationY.buffer,
    ];
    workerScope.postMessage({ requestId, ok: true, world }, transferables);
  } catch (err) {
    workerScope.postMessage({
      requestId,
      ok: false,
      error: err instanceof Error ? err.message : 'World generation failed in worker',
    });
  }
};
