import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('y-webrtc', async () => import('./mocks/y-webrtc'));

import {
  flushMockWebrtc,
  getMockWebrtcSnapshot,
  resetMockWebrtc,
  setMockWebrtcAutoSync,
  setMockWebrtcPaused,
} from './mocks/y-webrtc';

async function flushTimers(): Promise<void> {
  await act(async () => {
    vi.runAllTimers();
    await Promise.resolve();
  });
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

async function loadPeerStateModule() {
  return import('../src/index');
}

beforeEach(() => {
  vi.useFakeTimers();
  resetMockWebrtc();
});

afterEach(async () => {
  cleanup();

  await act(async () => {
    vi.runOnlyPendingTimers();
    await Promise.resolve();
  });

  resetMockWebrtc();
  vi.useRealTimers();
  vi.resetModules();
});

describe('usePeerState', () => {
  it('reuses one provider for sibling hooks in the same room', async () => {
    const { usePeerState } = await loadPeerStateModule();

    const first = renderHook(() =>
      usePeerState('same-tab-room', 'count', { value: 0 }),
    );
    const second = renderHook(() =>
      usePeerState('same-tab-room', 'count', { value: 999 }),
    );

    await flushTimers();

    expect(getMockWebrtcSnapshot().instances).toHaveLength(1);
    expect(first.result.current[0]).toEqual({ value: 0 });
    expect(second.result.current[0]).toEqual({ value: 0 });

    act(() => {
      first.result.current[1]({ value: 2 });
    });

    await flushMicrotasks();

    expect(second.result.current[0]).toEqual({ value: 2 });
  });

  it('syncs state across isolated module instances to simulate separate tabs', async () => {
    const moduleA = await loadPeerStateModule();

    const peerA = renderHook(() =>
      moduleA.usePeerState('cross-tab-room', 'board', {
        filter: 'all',
        stats: { closed: 0, open: 1 },
      }),
    );

    await flushTimers();

    act(() => {
      peerA.result.current[1]((prev) => ({
        ...prev,
        filter: 'done',
      }));
    });

    await flushMicrotasks();

    vi.resetModules();

    const moduleB = await loadPeerStateModule();
    const peerB = renderHook(() =>
      moduleB.usePeerState('cross-tab-room', 'board', {
        filter: 'stale',
        stats: { closed: 999, open: 999 },
      }),
    );

    await flushTimers();

    expect(peerB.result.current[0]).toEqual({
      filter: 'done',
      stats: { closed: 0, open: 1 },
    });

    act(() => {
      peerB.result.current[1]((prev) => ({
        ...prev,
        stats: {
          ...prev.stats,
          closed: prev.stats.closed + 1,
        },
      }));
    });

    await flushMicrotasks();

    expect(peerA.result.current[0]).toEqual({
      filter: 'done',
      stats: { closed: 1, open: 1 },
    });
  });

  it('seeds missing shared state after the sync timeout even if no synced event arrives', async () => {
    setMockWebrtcAutoSync(false);

    const { usePeerState } = await loadPeerStateModule();

    renderHook(() =>
      usePeerState(
        'timeout-room',
        'presence',
        { online: true },
        { syncTimeoutMs: 25 },
      ),
    );

    await act(async () => {
      vi.advanceTimersByTime(25);
      await Promise.resolve();
    });

    const second = renderHook(() =>
      usePeerState(
        'timeout-room',
        'presence',
        { online: false },
        { syncTimeoutMs: 25 },
      ),
    );

    await flushMicrotasks();

    expect(second.result.current[0]).toEqual({ online: true });
  });

  it('merges concurrent nested object updates from separate peers', async () => {
    const moduleA = await loadPeerStateModule();
    const peerA = renderHook(() =>
      moduleA.usePeerState('merge-room', 'board', {
        filter: 'all',
        stats: { closed: 0, open: 1 },
      }),
    );

    await flushTimers();

    vi.resetModules();

    const moduleB = await loadPeerStateModule();
    const peerB = renderHook(() =>
      moduleB.usePeerState('merge-room', 'board', {
        filter: 'all',
        stats: { closed: 0, open: 1 },
      }),
    );

    await flushTimers();
    setMockWebrtcPaused(true);

    act(() => {
      peerA.result.current[1]((prev) => ({
        ...prev,
        filter: 'done',
      }));

      peerB.result.current[1]((prev) => ({
        ...prev,
        stats: {
          ...prev.stats,
          closed: prev.stats.closed + 1,
        },
      }));
    });

    act(() => {
      flushMockWebrtc();
    });

    await flushMicrotasks();

    expect(peerA.result.current[0]).toEqual({
      filter: 'done',
      stats: { closed: 1, open: 1 },
    });
    expect(peerB.result.current[0]).toEqual({
      filter: 'done',
      stats: { closed: 1, open: 1 },
    });
  });

  it('forwards provider options like signaling and password to y-webrtc', async () => {
    const { usePeerState } = await loadPeerStateModule();

    renderHook(() =>
      usePeerState(
        'options-room',
        'filters',
        { search: 'open' },
        {
          filterBcConns: false,
          mapName: 'custom-map',
          maxConns: 5,
          password: 'top-secret',
          peerOpts: { trickle: false },
          signaling: ['wss://signal.example.test'],
        },
      ),
    );

    await flushTimers();

    const snapshot = getMockWebrtcSnapshot();

    expect(snapshot.instances).toHaveLength(1);
    expect(snapshot.instances[0]?.options).toEqual({
      filterBcConns: false,
      maxConns: 5,
      password: 'top-secret',
      peerOpts: { trickle: false },
      signaling: ['wss://signal.example.test'],
    });
  });
});
