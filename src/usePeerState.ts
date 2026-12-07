import { useEffect, useRef, useState } from 'react';
import { WebrtcProvider, type ProviderOptions } from 'y-webrtc';
import * as Y from 'yjs';

type PeerStatePrimitive = string | number | boolean | null;

export type PeerStateValue =
  | PeerStatePrimitive
  | Uint8Array
  | PeerStateValue[]
  | { [key: string]: PeerStateValue };

type SharedPeerStateValue =
  | PeerStatePrimitive
  | Uint8Array
  | Y.Array<SharedPeerStateValue>
  | Y.Map<SharedPeerStateValue>;

export type PeerStateSetter<T extends PeerStateValue> = (
  value: T | ((prev: T) => T),
) => void;

export interface PeerStateRoomOptions
  extends Pick<
    ProviderOptions,
    'filterBcConns' | 'maxConns' | 'password' | 'peerOpts' | 'signaling'
  > {
  mapName?: string;
}

export interface PeerStateOptions<T extends PeerStateValue = PeerStateValue>
  extends PeerStateRoomOptions {
  syncTimeoutMs?: number;
  clone?: (value: T) => T;
}

interface RoomStore {
  cacheKey: string;
  destroyTimer: number | null;
  doc: Y.Doc;
  handleSynced: (event: { synced: boolean }) => void;
  map: Y.Map<SharedPeerStateValue>;
  provider: WebrtcProvider;
  refCount: number;
  synced: boolean;
}

const DEFAULT_MAP_NAME = 'peer-state';
const DEFAULT_SYNC_TIMEOUT_MS = 1_200;
const ROOM_STORE_GRACE_PERIOD_MS = 2_000;
const roomStores = new Map<string, RoomStore>();

function isPlainObject(value: unknown): value is { [key: string]: PeerStateValue } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  if (value instanceof Uint8Array) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function clonePeerStateValue<T extends PeerStateValue>(value: T): T {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (value instanceof Uint8Array) {
    return new Uint8Array(value) as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => clonePeerStateValue(item)) as T;
  }

  if (isPlainObject(value)) {
    const clone: { [key: string]: PeerStateValue } = {};

    for (const [key, nestedValue] of Object.entries(value)) {
      Object.defineProperty(clone, key, { value: clonePeerStateValue(nestedValue), enumerable: true, configurable: true, writable: true });
    }

    return clone as T;
  }

  throw new TypeError(
    'peer-state only supports JSON-like values and Uint8Array. Use plain objects, arrays, strings, numbers, booleans, null, or Uint8Array.',
  );
}

function arePeerStateValuesEqual(
  left: PeerStateValue,
  right: PeerStateValue,
): boolean {
  if (Object.is(left, right)) {
    return true;
  }

  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    if (left.length !== right.length) {
      return false;
    }

    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) {
        return false;
      }
    }

    return true;
  }

  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      return false;
    }

    for (let index = 0; index < left.length; index += 1) {
      if (!arePeerStateValuesEqual(left[index], right[index])) {
        return false;
      }
    }

    return true;
  }

  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);

    if (leftKeys.length !== rightKeys.length) {
      return false;
    }

    for (const key of leftKeys) {
      if (!Object.prototype.hasOwnProperty.call(right, key) || !arePeerStateValuesEqual(left[key], right[key])) {
        return false;
      }
    }

    return true;
  }

  return false;
}

function materializePeerStateValue(value: unknown): PeerStateValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }

  if (value instanceof Y.Array) {
    return value.toArray().map((item) => materializePeerStateValue(item));
  }

  if (value instanceof Y.Map) {
    const objectValue: { [key: string]: PeerStateValue } = {};

    for (const [key, nestedValue] of value.entries()) {
      Object.defineProperty(objectValue, key, { value: materializePeerStateValue(nestedValue), enumerable: true, configurable: true, writable: true });
    }

    return objectValue;
  }

  if (Array.isArray(value)) {
    return value.map((item) => materializePeerStateValue(item));
  }

  if (isPlainObject(value)) {
    const objectValue: { [key: string]: PeerStateValue } = {};

    for (const [key, nestedValue] of Object.entries(value)) {
      Object.defineProperty(objectValue, key, { value: materializePeerStateValue(nestedValue), enumerable: true, configurable: true, writable: true });
    }

    return objectValue;
  }

  throw new TypeError(
    'peer-state received a value that cannot be converted back into plain state.',
  );
}

function createSharedValue(value: PeerStateValue): SharedPeerStateValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }

  if (Array.isArray(value)) {
    const arrayValue = new Y.Array<SharedPeerStateValue>();

    if (value.length > 0) {
      arrayValue.insert(
        0,
        value.map((item) => createSharedValue(item)),
      );
    }

    return arrayValue;
  }

  if (isPlainObject(value)) {
    const mapValue = new Y.Map<SharedPeerStateValue>();

    for (const [key, nestedValue] of Object.entries(value)) {
      mapValue.set(key, createSharedValue(nestedValue));
    }

    return mapValue;
  }

  throw new TypeError(
    'peer-state only supports JSON-like values and Uint8Array. Use plain objects, arrays, strings, numbers, booleans, null, or Uint8Array.',
  );
}

function sharedValueMatches(currentValue: unknown, nextValue: PeerStateValue): boolean {
  if (currentValue === undefined) {
    return false;
  }

  return arePeerStateValuesEqual(
    materializePeerStateValue(currentValue),
    nextValue,
  );
}

function syncSharedArray(
  target: Y.Array<SharedPeerStateValue>,
  nextValue: PeerStateValue[],
): void {
  if (target.length === nextValue.length) {
    for (let index = nextValue.length - 1; index >= 0; index -= 1) {
      const currentValue = target.get(index);
      const nextItem = nextValue[index];

      if (Array.isArray(nextItem) && currentValue instanceof Y.Array) {
        syncSharedArray(currentValue, nextItem);
        continue;
      }

      if (isPlainObject(nextItem) && currentValue instanceof Y.Map) {
        syncSharedMap(currentValue, nextItem);
        continue;
      }

      if (!sharedValueMatches(currentValue, nextItem)) {
        target.delete(index, 1);
        target.insert(index, [createSharedValue(nextItem)]);
      }
    }

    return;
  }

  let prefix = 0;

  while (
    prefix < target.length &&
    prefix < nextValue.length &&
    sharedValueMatches(target.get(prefix), nextValue[prefix])
  ) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < target.length - prefix &&
    suffix < nextValue.length - prefix &&
    sharedValueMatches(
      target.get(target.length - 1 - suffix),
      nextValue[nextValue.length - 1 - suffix],
    )
  ) {
    suffix += 1;
  }

  const deleteCount = target.length - prefix - suffix;

  if (deleteCount > 0) {
    target.delete(prefix, deleteCount);
  }

  const insertItems = nextValue
    .slice(prefix, nextValue.length - suffix)
    .map((item) => createSharedValue(item));

  if (insertItems.length > 0) {
    target.insert(prefix, insertItems);
  }
}

function syncSharedMap(
  target: Y.Map<SharedPeerStateValue>,
  nextValue: { [key: string]: PeerStateValue },
): void {
  const nextKeys = new Set(Object.keys(nextValue));

  for (const key of Array.from(target.keys())) {
    if (!nextKeys.has(key)) {
      target.delete(key);
    }
  }

  for (const [key, nestedValue] of Object.entries(nextValue)) {
    setSharedMapValue(target, key, nestedValue);
  }
}

function setSharedMapValue(
  target: Y.Map<SharedPeerStateValue>,
  key: string,
  nextValue: PeerStateValue,
): void {
  const currentValue = target.get(key);

  if (Array.isArray(nextValue)) {
    if (currentValue instanceof Y.Array) {
      syncSharedArray(currentValue, nextValue);
      return;
    }

    target.set(key, createSharedValue(nextValue));
    return;
  }

  if (isPlainObject(nextValue)) {
    if (currentValue instanceof Y.Map) {
      syncSharedMap(currentValue, nextValue);
      return;
    }

    target.set(key, createSharedValue(nextValue));
    return;
  }

  if (!sharedValueMatches(currentValue, nextValue)) {
    target.set(key, createSharedValue(nextValue));
  }
}

function resolveInitialState<T extends PeerStateValue>(
  initialState: T | (() => T),
): T {
  if (typeof initialState === 'function') {
    return (initialState as () => T)();
  }

  return initialState;
}

function buildProviderOptions(options: PeerStateRoomOptions): ProviderOptions {
  const providerOptions: ProviderOptions = {};

  if (options.filterBcConns !== undefined) {
    providerOptions.filterBcConns = options.filterBcConns;
  }

  if (options.maxConns !== undefined) {
    providerOptions.maxConns = options.maxConns;
  }

  if (options.password !== undefined) {
    providerOptions.password = options.password;
  }

  if (options.peerOpts !== undefined) {
    providerOptions.peerOpts = options.peerOpts;
  }

  if (options.signaling !== undefined) {
    providerOptions.signaling = options.signaling;
  }

  return providerOptions;
}

function normalizeRoomOptions(options?: PeerStateRoomOptions): PeerStateRoomOptions & {
  mapName: string;
} {
  return {
    filterBcConns: options?.filterBcConns,
    mapName: options?.mapName ?? DEFAULT_MAP_NAME,
    maxConns: options?.maxConns,
    password: options?.password,
    peerOpts: options?.peerOpts,
    signaling: options?.signaling,
  };
}

function createRoomCacheKey(
  roomName: string,
  options: PeerStateRoomOptions & { mapName: string },
): string {
  return JSON.stringify({
    filterBcConns: options.filterBcConns ?? null,
    mapName: options.mapName,
    maxConns: options.maxConns ?? null,
    password: options.password ?? null,
    peerOpts: options.peerOpts ?? null,
    roomName,
    signaling: options.signaling ?? null,
  });
}

function acquireRoomStore(
  roomName: string,
  options: PeerStateRoomOptions & { mapName: string },
): RoomStore {
  const cacheKey = createRoomCacheKey(roomName, options);
  const existingStore = roomStores.get(cacheKey);

  if (existingStore) {
    if (existingStore.destroyTimer !== null) {
      window.clearTimeout(existingStore.destroyTimer);
      existingStore.destroyTimer = null;
    }

    existingStore.refCount += 1;
    return existingStore;
  }

  const doc = new Y.Doc();
  const provider = new WebrtcProvider(
    roomName,
    doc,
    buildProviderOptions(options),
  );
  const store: RoomStore = {
    cacheKey,
    destroyTimer: null,
    doc,
    handleSynced: ({ synced }: { synced: boolean }) => {
      store.synced = synced;
    },
    map: doc.getMap<SharedPeerStateValue>(options.mapName),
    provider,
    refCount: 1,
    synced: false,
  };

  provider.on('synced', store.handleSynced);
  roomStores.set(cacheKey, store);

  return store;
}

function releaseRoomStore(store: RoomStore): void {
  store.refCount = Math.max(0, store.refCount - 1);

  if (store.refCount > 0 || store.destroyTimer !== null) {
    return;
  }

  store.destroyTimer = window.setTimeout(() => {
    if (store.refCount > 0) {
      store.destroyTimer = null;
      return;
    }

    store.provider.off('synced', store.handleSynced);
    store.provider.destroy();
    store.doc.destroy();
    roomStores.delete(store.cacheKey);
  }, ROOM_STORE_GRACE_PERIOD_MS);
}

function didKeyChange(
  rootMap: Y.Map<SharedPeerStateValue>,
  key: string,
  events: Array<Y.YEvent<any>>,
): boolean {
  return events.some((event) => {
    if (event.target === rootMap) {
      return (event as Y.YMapEvent<SharedPeerStateValue>).keysChanged.has(key);
    }

    return event.path[0] === key;
  });
}

export function usePeerState<T extends PeerStateValue>(
  roomName: string,
  key: string,
  initialState: T | (() => T),
  options: PeerStateOptions<T> = {},
): [T, PeerStateSetter<T>] {
  const clone = options.clone ?? clonePeerStateValue<T>;
  const syncTimeoutMs = options.syncTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
  const roomOptions = normalizeRoomOptions(options);
  const roomCacheKey = createRoomCacheKey(roomName, roomOptions);
  const subscriptionKey = `${roomCacheKey}::${key}`;

  const [state, setState] = useState<T>(() =>
    clone(resolveInitialState(initialState)),
  );

  const activeRoomRef = useRef<RoomStore | null>(null);
  const initialStateRef = useRef(initialState);
  const latestCloneRef = useRef(clone);
  const latestRoomOptionsRef = useRef(roomOptions);
  const originRef = useRef({});
  const previousSubscriptionKeyRef = useRef(subscriptionKey);
  const stateRef = useRef(state);

  initialStateRef.current = initialState;
  latestCloneRef.current = clone;
  latestRoomOptionsRef.current = roomOptions;

  const applyState = (nextState: T) => {
    stateRef.current = nextState;
    setState(nextState);
  };

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const didSubscriptionChange =
      previousSubscriptionKeyRef.current !== subscriptionKey;

    previousSubscriptionKeyRef.current = subscriptionKey;

    if (didSubscriptionChange) {
      applyState(
        latestCloneRef.current(resolveInitialState(initialStateRef.current)),
      );
    }

    let cancelled = false;
    let timeoutId: number | null = null;
    let bootstrapped = false;

    const room = acquireRoomStore(roomName, latestRoomOptionsRef.current);
    activeRoomRef.current = room;

    const syncFromRoom = () => {
      const sharedValue = room.map.get(key);

      if (sharedValue === undefined) {
        return;
      }

      const nextState = materializePeerStateValue(sharedValue) as T;

      if (!arePeerStateValuesEqual(stateRef.current, nextState)) {
        applyState(nextState);
      }
    };

    const bootstrap = () => {
      if (cancelled || bootstrapped) {
        return;
      }

      bootstrapped = true;

      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }

      if (room.map.has(key)) {
        syncFromRoom();
        return;
      }

      room.doc.transact(() => {
        setSharedMapValue(room.map, key, stateRef.current);
      }, originRef.current);
    };

    const handleSynced = ({ synced }: { synced: boolean }) => {
      if (synced) {
        bootstrap();
      }
    };

    const handleDeepChange = (
      events: Array<Y.YEvent<any>>,
      transaction: Y.Transaction,
    ) => {
      if (
        cancelled ||
        transaction.origin === originRef.current ||
        !didKeyChange(room.map, key, events)
      ) {
        return;
      }

      const sharedValue = room.map.get(key);

      if (sharedValue === undefined) {
        applyState(
          latestCloneRef.current(resolveInitialState(initialStateRef.current)),
        );
        return;
      }

      const nextState = materializePeerStateValue(sharedValue) as T;

      if (!arePeerStateValuesEqual(stateRef.current, nextState)) {
        applyState(nextState);
      }
    };

    room.map.observeDeep(handleDeepChange);
    room.provider.on('synced', handleSynced);

    if (room.map.has(key)) {
      syncFromRoom();
    }

    if (room.synced) {
      bootstrap();
    } else {
      timeoutId = window.setTimeout(bootstrap, syncTimeoutMs);
    }

    return () => {
      cancelled = true;

      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }

      room.map.unobserveDeep(handleDeepChange);
      room.provider.off('synced', handleSynced);
      releaseRoomStore(room);

      if (activeRoomRef.current === room) {
        activeRoomRef.current = null;
      }
    };
  }, [key, roomName, roomCacheKey, subscriptionKey, syncTimeoutMs]);

  const setPeerState: PeerStateSetter<T> = (value) => {
    const previousState = stateRef.current;
    const rawNextState =
      typeof value === 'function'
        ? (value as (prev: T) => T)(previousState)
        : value;
    const nextState = latestCloneRef.current(rawNextState);

    applyState(nextState);

    const room = activeRoomRef.current;

    if (room === null) {
      return;
    }

    room.doc.transact(() => {
      setSharedMapValue(room.map, key, nextState);
    }, originRef.current);
  };

  return [state, setPeerState];
}
