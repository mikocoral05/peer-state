# peer-state

[![CI](https://github.com/mikocoral05/peer-state/actions/workflows/ci.yml/badge.svg)](https://github.com/mikocoral05/peer-state/actions/workflows/ci.yml)

`peer-state` is a tiny React hook for serverless real-time state sync.

It gives you a `useState`-style API backed by WebRTC and Yjs, so browsers sync directly with each other instead of relaying state through your app server.

## Why it exists

Real-time collaboration usually means running WebSocket infrastructure, fan-out servers, and conflict resolution logic.

`peer-state` keeps the API small:

```tsx
const [state, setState] = usePeerState("roadmap-room", "board", initialBoard);
```

Under the hood it:

- discovers peers with `y-webrtc`
- syncs shared state with Yjs CRDTs
- reuses a single WebRTC room across hooks with the same config
- reconciles nested object state instead of blindly overwriting the whole value

## Installation

```bash
npm install peer-state
```

`react` is a peer dependency.

## Testing

```bash
npm test
```

The automated suite runs the hook in `jsdom` and uses a mocked `y-webrtc` transport to verify same-tab reuse, simulated cross-tab sync, timeout bootstrapping, nested CRDT-style merges, and provider option forwarding.

## Quick start

```tsx
import { usePeerState } from "peer-state";

type BoardState = {
  filter: "all" | "active" | "done";
  columns: Array<{
    id: string;
    title: string;
    cards: Array<{ id: string; text: string; done: boolean }>;
  }>;
};

const initialBoard: BoardState = {
  filter: "all",
  columns: [
    {
      id: "todo",
      title: "To do",
      cards: [{ id: "1", text: "Ship peer-state", done: false }],
    },
  ],
};

export function Board() {
  const [board, setBoard] = usePeerState(
    "acme-product-roadmap",
    "board",
    initialBoard,
  );

  return (
    <div>
      <p>Filter: {board.filter}</p>

      <button
        onClick={() => {
          setBoard((prev) => ({
            ...prev,
            filter: prev.filter === "all" ? "done" : "all",
          }));
        }}
      >
        Toggle filter
      </button>
    </div>
  );
}
```

Open the same app in two browser tabs or on two different devices using the same `roomName` and `key`, and updates will sync automatically.

## API

### `usePeerState(roomName, key, initialState, options?)`

Returns:

```ts
[state, setState];
```

Arguments:

- `roomName`: the shared collaboration room
- `key`: the state slot inside that room
- `initialState`: the initial value used when the key does not exist yet
- `options`: optional room/provider configuration

### `options`

```ts
type PeerStateOptions<T> = {
  mapName?: string;
  signaling?: string[];
  password?: string;
  maxConns?: number;
  filterBcConns?: boolean;
  peerOpts?: unknown;
  syncTimeoutMs?: number;
  clone?: (value: T) => T;
};
```

Notes:

- `mapName` lets you isolate multiple shared maps inside the same room.
- `signaling`, `password`, `maxConns`, `filterBcConns`, and `peerOpts` are forwarded to `y-webrtc`.
- `syncTimeoutMs` controls how long the hook waits for initial peer sync before seeding missing state locally.
- `clone` lets you override how values are copied before entering React state.

## How conflict resolution works

`peer-state` uses Yjs under the hood, but the merge behavior depends on the shape of your state:

- plain objects are reconciled field-by-field
- arrays are reconciled by index and splice best-effort
- primitives replace the previous value directly

For the best collaboration experience:

- split large app state into smaller keys
- keep hot collaborative fields granular
- avoid using one giant object as your entire app store

## Important caveat

This library is serverless for the data path, not for initial peer discovery.

WebRTC still needs a signaling layer so peers can find each other. By default, `y-webrtc` handles that part. If you need stronger guarantees or private infrastructure, pass your own signaling servers through `options.signaling`.

### Production signaling example

```tsx
const [board, setBoard] = usePeerState("acme-roadmap", "board", initialBoard, {
  signaling: ["wss://signal-1.acme.dev", "wss://signal-2.acme.dev"],
  password: "shared-room-secret",
  maxConns: 20,
});
```

For production, point `signaling` at infrastructure you control so discovery availability and privacy do not depend on public community endpoints.

## Good fits

- multiplayer dashboards
- collaborative kanban boards
- shared cursors and presence metadata
- live filters, selections, and room state
- internal tools that want real-time sync without a dedicated sync backend

## Not a fit

- durable long-term storage by itself
- rich-text editing that needs dedicated document modeling
- very large datasets that should be paginated or persisted on a backend

## Support

If you find this project helpful, please consider supporting my work:

- [Buy Me a Coffee ☕](https://buymeacoffee.com/mikaeltenshio)
- [Ko-fi ☕](https://ko-fi.com/mikaeltenshio)

## License

MIT
