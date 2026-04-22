import * as Y from 'yjs';

const GLOBAL_STATE_KEY = '__peer_state_mock_webrtc__';
const REPLICATION_ORIGIN = Symbol('peer-state-mock-replication');

type SyncedListener = (event: { synced: boolean }) => void;

interface MockState {
  autoSync: boolean;
  instances: MockWebrtcProvider[];
  paused: boolean;
  pendingUpdates: Array<{ target: MockWebrtcProvider; update: Uint8Array }>;
  rooms: Map<string, Set<MockWebrtcProvider>>;
}

interface MockSnapshot {
  instances: Array<{
    options: Record<string, unknown>;
    roomName: string;
  }>;
}

function getMockState(): MockState {
  const globalScope = globalThis as typeof globalThis & {
    [GLOBAL_STATE_KEY]?: MockState;
  };

  if (!globalScope[GLOBAL_STATE_KEY]) {
    globalScope[GLOBAL_STATE_KEY] = {
      autoSync: true,
      instances: [],
      paused: false,
      pendingUpdates: [],
      rooms: new Map<string, Set<MockWebrtcProvider>>(),
    };
  }

  return globalScope[GLOBAL_STATE_KEY];
}

function registerProvider(provider: MockWebrtcProvider): void {
  const state = getMockState();
  const roomProviders = state.rooms.get(provider.roomName) ?? new Set();

  state.rooms.set(provider.roomName, roomProviders);
  roomProviders.add(provider);
  state.instances.push(provider);
}

function unregisterProvider(provider: MockWebrtcProvider): void {
  const state = getMockState();
  const roomProviders = state.rooms.get(provider.roomName);

  if (roomProviders) {
    roomProviders.delete(provider);

    if (roomProviders.size === 0) {
      state.rooms.delete(provider.roomName);
    }
  }

  state.instances = state.instances.filter((instance) => instance !== provider);
  state.pendingUpdates = state.pendingUpdates.filter(
    (pendingUpdate) => pendingUpdate.target !== provider,
  );
}

function deliverUpdate(target: MockWebrtcProvider, update: Uint8Array): void {
  Y.applyUpdate(target.doc, update, REPLICATION_ORIGIN);
}

function exchangeDocumentState(provider: MockWebrtcProvider): void {
  const roomProviders = getMockState().rooms.get(provider.roomName);

  if (!roomProviders) {
    return;
  }

  for (const peer of roomProviders) {
    if (peer === provider || peer.destroyed) {
      continue;
    }

    deliverUpdate(provider, Y.encodeStateAsUpdate(peer.doc));
    deliverUpdate(peer, Y.encodeStateAsUpdate(provider.doc));
  }
}

function broadcastUpdate(source: MockWebrtcProvider, update: Uint8Array): void {
  const state = getMockState();
  const roomProviders = state.rooms.get(source.roomName);

  if (!roomProviders) {
    return;
  }

  for (const peer of roomProviders) {
    if (peer === source || peer.destroyed) {
      continue;
    }

    const replicatedUpdate = update.slice();

    if (state.paused) {
      state.pendingUpdates.push({ target: peer, update: replicatedUpdate });
      continue;
    }

    deliverUpdate(peer, replicatedUpdate);
  }
}

export class MockWebrtcProvider {
  connected = true;
  destroyed = false;
  doc: Y.Doc;
  options: Record<string, unknown>;
  roomName: string;

  private readonly listeners = new Set<SyncedListener>();
  private readonly updateHandler: (update: Uint8Array, origin: unknown) => void;

  constructor(
    roomName: string,
    doc: Y.Doc,
    options: Record<string, unknown> = {},
  ) {
    this.roomName = roomName;
    this.doc = doc;
    this.options = options;
    this.updateHandler = (update, origin) => {
      if (origin === REPLICATION_ORIGIN || this.destroyed) {
        return;
      }

      broadcastUpdate(this, update);
    };

    this.doc.on('update', this.updateHandler);
    registerProvider(this);
    exchangeDocumentState(this);

    if (getMockState().autoSync) {
      window.setTimeout(() => {
        this.emitSynced(true);
      }, 0);
    }
  }

  connect(): void {
    this.connected = true;
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.doc.off('update', this.updateHandler);
    unregisterProvider(this);
  }

  disconnect(): void {
    this.connected = false;
  }

  emitSynced(synced: boolean): void {
    if (this.destroyed) {
      return;
    }

    for (const listener of this.listeners) {
      listener({ synced });
    }
  }

  off(eventName: 'synced', listener: SyncedListener): void {
    if (eventName === 'synced') {
      this.listeners.delete(listener);
    }
  }

  on(eventName: 'synced', listener: SyncedListener): void {
    if (eventName === 'synced') {
      this.listeners.add(listener);
    }
  }
}

export const WebrtcProvider = MockWebrtcProvider;

export function flushMockWebrtc(): void {
  const state = getMockState();
  const pendingUpdates = state.pendingUpdates.splice(0);

  for (const pendingUpdate of pendingUpdates) {
    if (!pendingUpdate.target.destroyed) {
      deliverUpdate(pendingUpdate.target, pendingUpdate.update);
    }
  }
}

export function getMockWebrtcSnapshot(): MockSnapshot {
  return {
    instances: getMockState().instances.map((instance) => ({
      options: { ...instance.options },
      roomName: instance.roomName,
    })),
  };
}

export function resetMockWebrtc(): void {
  const state = getMockState();

  for (const instance of [...state.instances]) {
    instance.destroy();
  }

  state.autoSync = true;
  state.instances = [];
  state.paused = false;
  state.pendingUpdates = [];
  state.rooms = new Map<string, Set<MockWebrtcProvider>>();
}

export function setMockWebrtcAutoSync(autoSync: boolean): void {
  getMockState().autoSync = autoSync;
}

export function setMockWebrtcPaused(paused: boolean): void {
  getMockState().paused = paused;
}
