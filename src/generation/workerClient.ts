import type { GeneratedWorld, WorldSpec } from '../core';
import { generateWorld } from './pipeline';
import type { WorkerRequestMessage, WorkerResponseMessage } from './worker';

interface GenerationJob {
  requestId: number;
  spec: WorldSpec;
  resolve: (world: GeneratedWorld) => void;
  reject: (err: Error) => void;
}

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
let activeJob: GenerationJob | null = null;
let queuedJob: GenerationJob | null = null;

function startJob(worker: Worker, job: GenerationJob): void {
  activeJob = job;
  const message: WorkerRequestMessage = { requestId: job.requestId, spec: job.spec };
  worker.postMessage(message);
}

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!sharedWorker) {
    try {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        const msg = event.data;
        const job = activeJob;
        if (!job || job.requestId !== msg.requestId) return;
        activeJob = null;
        if (queuedJob) {
          const next = queuedJob;
          queuedJob = null;
          startJob(worker, next);
        }
        if (msg.ok) {
          job.resolve(msg.world);
        } else {
          job.reject(new Error(msg.error));
        }
      };
      worker.onerror = (event) => {
        const err = new Error(event.message || 'Terrain worker crashed');
        const failed = [activeJob, queuedJob];
        activeJob = null;
        queuedJob = null;
        worker.terminate();
        sharedWorker = null;
        failed.forEach((job) => job?.reject(err));
      };
      sharedWorker = worker;
    } catch {
      return null;
    }
  }
  return sharedWorker;
}

/**
 * Generates a world off the main thread. At most one job runs and one waits: a newer request
 * replaces (and rejects) the waiting one, so rapid edits never build up a backlog of stale worlds.
 */
export function generateWorldAsync(spec: WorldSpec): Promise<GeneratedWorld> {
  const worker = getWorker();
  if (!worker) {
    return Promise.resolve().then(() => generateWorld(spec));
  }

  return new Promise<GeneratedWorld>((resolve, reject) => {
    const job: GenerationJob = { requestId: nextRequestId++, spec, resolve, reject };
    if (!activeJob) {
      startJob(worker, job);
      return;
    }
    queuedJob?.reject(new Error('Superseded by a newer generation request'));
    queuedJob = job;
  });
}
