import type { GeneratedWorld, WorldSpec } from '../core';
import { generateWorld } from './pipeline';
import type { WorkerRequestMessage, WorkerResponseMessage } from './worker';

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<
  number,
  { resolve: (world: GeneratedWorld) => void; reject: (err: Error) => void }
>();

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!sharedWorker) {
    try {
      sharedWorker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      sharedWorker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        const msg = event.data;
        const entry = pending.get(msg.requestId);
        if (!entry) return;
        pending.delete(msg.requestId);
        if (msg.ok) {
          entry.resolve(msg.world);
        } else {
          entry.reject(new Error(msg.error));
        }
      };
      sharedWorker.onerror = (event) => {
        const err = new Error(event.message || 'Terrain worker crashed');
        pending.forEach((entry) => entry.reject(err));
        pending.clear();
        sharedWorker?.terminate();
        sharedWorker = null;
      };
    } catch {
      return null;
    }
  }
  return sharedWorker;
}

export function generateWorldAsync(spec: WorldSpec): Promise<GeneratedWorld> {
  const worker = getWorker();
  if (!worker) {
    return Promise.resolve().then(() => generateWorld(spec));
  }

  const requestId = nextRequestId++;
  return new Promise<GeneratedWorld>((resolve, reject) => {
    pending.set(requestId, { resolve, reject });
    const message: WorkerRequestMessage = { requestId, spec };
    worker.postMessage(message);
  });
}
