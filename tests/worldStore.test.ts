import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeneratedWorld, WorldSpec } from '../src/core';

interface FakeWorker {
  posted: Array<{ requestId: number; spec: WorldSpec }>;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message: string }) => void) | null;
}

let worker: FakeWorker;

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** Answers the oldest unanswered-by-index request with a stub world tagged by seed. */
const finish = async (index: number) => {
  const { requestId, spec } = worker.posted[index]!;
  worker.onmessage!({ data: { requestId, ok: true, world: { seed: spec.seed } as GeneratedWorld } });
  await flush();
};

const loadStore = async () => {
  const { useWorldStore } = await import('../src/editor/state/useWorldStore');
  await flush();
  return useWorldStore;
};

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal(
    'Worker',
    class {
      posted: FakeWorker['posted'] = [];
      onmessage: FakeWorker['onmessage'] = null;
      onerror: FakeWorker['onerror'] = null;
      constructor() {
        worker = this;
      }
      postMessage(message: FakeWorker['posted'][number]) {
        this.posted.push(message);
      }
      terminate() {}
    },
  );
});

afterEach(() => vi.unstubAllGlobals());

describe('World store generation scheduling', () => {
  it('starts without a world and generates the first one in the worker', async () => {
    const store = await loadStore();
    expect(store.getState().world).toBeNull();
    expect(store.getState().isGenerating).toBe(true);
    await finish(0);
    expect(store.getState().world).not.toBeNull();
    expect(store.getState().isGenerating).toBe(false);
  });

  it('keeps worldSpec paired with its world until the new world arrives', async () => {
    const store = await loadStore();
    await finish(0);
    const before = store.getState();
    before.commitSpec({ ...before.spec, seed: 'next' });
    expect(store.getState().spec.seed).toBe('next');
    expect(store.getState().worldSpec).toBe(before.worldSpec);
    await finish(1);
    expect(store.getState().worldSpec.seed).toBe('next');
    expect(store.getState().world!.seed).toBe('next');
  });

  it('runs only the active and newest request during rapid edits', async () => {
    const store = await loadStore();
    await finish(0);
    for (const seed of ['a', 'b', 'c', 'd']) {
      store.getState().commitSpec({ ...store.getState().spec, seed });
    }
    await finish(1);
    expect(store.getState().isGenerating).toBe(true);
    await finish(2);
    expect(worker.posted.slice(1).map((m) => m.spec.seed)).toEqual(['a', 'd']);
    expect(store.getState().world!.seed).toBe('d');
    expect(store.getState().statusNotice).toBeNull();
  });

  it('applies lighting edits without regenerating, including mid-generation', async () => {
    const store = await loadStore();
    await finish(0);
    const world = store.getState().world;
    const setSun = (sunElevationDeg: number) => {
      const { spec, commitSpec } = store.getState();
      commitSpec({ ...spec, environment: { ...spec.environment, sunElevationDeg } });
    };
    setSun(20);
    expect(worker.posted).toHaveLength(1);
    expect(store.getState().world).toBe(world);
    expect(store.getState().worldSpec.environment.sunElevationDeg).toBe(20);

    store.getState().commitSpec({ ...store.getState().spec, seed: 'next' });
    setSun(60);
    await finish(1);
    expect(worker.posted).toHaveLength(2);
    expect(store.getState().worldSpec.environment.sunElevationDeg).toBe(60);
    expect(store.getState().isGenerating).toBe(false);
  });

  it('ignores a pending world after undo returns to the displayed one', async () => {
    const store = await loadStore();
    await finish(0);
    const world = store.getState().world;
    store.getState().commitSpec({ ...store.getState().spec, seed: 'next' });
    store.getState().undo();
    expect(store.getState().isGenerating).toBe(false);
    await finish(1);
    expect(store.getState().world).toBe(world);
  });

  it('frames the camera only once a loaded preset has arrived', async () => {
    const store = await loadStore();
    await finish(0);
    store.getState().loadPreset('desert_canyon');
    expect(store.getState().cameraPresetRequest).toBeNull();
    await finish(1);
    expect(store.getState().cameraPresetRequest?.preset).toBe('vista');
  });

  it('recovers after the worker crashes', async () => {
    const store = await loadStore();
    worker.onerror!({ message: 'boom' });
    await flush();
    expect(store.getState().isGenerating).toBe(false);
    expect(store.getState().statusNotice?.text).toBe('boom');
    store.getState().loadPreset('alpine_valley');
    await finish(0);
    expect(store.getState().world).not.toBeNull();
  });
});
