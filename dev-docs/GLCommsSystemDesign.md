# GL Comms System Design

## Purpose

Grip Lab is an interactive collaboration tool. Its communication layer must
make terminal input, command output, file changes, diff updates, chat, presence,
and workspace status feel live across local and remote collaborators.

This document defines a communication system optimized first for latency and
second for throughput. The design keeps the first implementation simple, but it
names the protocol lanes, tracing model, backpressure rules, and migration path
so the project does not need another protocol rewrite when load increases.

Related documents:

- `dev-docs/GLServicesDesign.md`
- `dev-docs/GLSessionManagement.md`
- `dev-docs/GLDeltaFileProtocolLib.md`
- `dev-docs/GLCollaboratorBootstrapPlan.md`

## Constraints

- Python is the common denominator for services on collaborator machines.
- Supported development targets include macOS, Linux x86, Linux arm,
  Windows, and Windows WSL.
- Remote collaborators are reached through SSH forwarding. v1 should not
  require public inbound ports.
- Browser clients may run on:
  - the hub machine;
  - a remote collaborator machine;
  - another machine viewing a collaborator client through an SSH `-L` forward.
- Interactive terminal input has priority over all other traffic.
- Bulk streams must not block terminal input or terminal output.
- Tracing must be optional and cheap when disabled.
- Tracing must cross browser, hub, client service, PTY/ConPTY, and back.
- The first implementation should be small enough to land safely.

## Design Principles

### Async All The Way Down

No hot-path communication handler should wait on a request/response round trip
unless the caller genuinely needs the result before continuing.

Examples:

- `term.open`: request/response. The browser needs the `sessionId`.
- `term.input`: notify/fire-and-forget. The browser should not wait for an ack
  for every keypress.
- `term.resize`: notify/fire-and-forget, coalesced.
- `file.window.update`: notify or low-priority control, coalesced.
- `chat.post`: request/response. The browser needs authoritative message id and
  ordering.

### Latency Before Throughput

When a pipe is congested, terminal input/output wins over file tree, workspace
status, diff, and debug streams.

This means the protocol must distinguish message intent. If everything is just
"a WebSocket JSON message", the implementation cannot make correct scheduling
decisions.

### Backpressure Is Explicit

Every stream has bounded queues and a documented overflow policy:

- interactive input: bounded tiny queue, drop/coalesce only resize/activity;
  never silently drop input bytes after they are accepted;
- terminal output: append-oriented chunks; if a browser lags, it can catch up
  from transcript storage or receive a reset marker;
- file/tree/diff/workspace streams: coalesce, reset, or refresh;
- trace streams: sample and drop before they hurt production traffic.

### Trace Without Distorting The System

Tracing must not turn every message into a growing blob of timing metadata.
Envelopes carry a compact trace context. Processes emit detailed spans to a
local JSONL sink and optionally forward trace events to the hub.

## Current Problem

The current service protocol supports:

- request/response;
- request-with-`streamId` subscriptions;
- stream events;
- hub-routed requests and subscriptions.

This works for workspace views, but it is wrong for terminal input. Today a
browser sends `term.input` through a routed request:

```text
browser -> hub request -> target client request -> PTY write -> response ->
hub response -> browser
```

The response is not useful to the user on every keypress. The authoritative
result is the PTY output stream. The request path adds per-key pending state,
timeout bookkeeping, response traffic, and latency sensitivity to unrelated
router load.

## Target Architecture

```mermaid
flowchart LR
  B["Browser client"] -->|"control lane"| H["Hub service"]
  B -->|"interactive lane"| H
  B -->|"bulk lane"| H

  H -->|"control lane"| C["Collaborator client"]
  H -->|"interactive lane"| C
  H -->|"bulk lane"| C

  C -->|"PTY/ConPTY input"| T["Terminal process"]
  T -->|"PTY/ConPTY output"| C

  C -. "trace events" .-> H
  B -. "trace events" .-> H
```

Logical lanes:

| Lane | Purpose | Examples | Priority |
| --- | --- | --- | --- |
| interactive | User-visible low-latency events | `term.input`, terminal output chunks, resize, input activity | highest |
| control | Operations needing answers | `term.open`, `cmd.run`, `chat.post`, settings, peer health | medium |
| bulk | Large or coalescible updates | tree, workspace status, file windows, diff streams | low |
| trace | Diagnostics | timing spans, counters, queue depth | lowest/drop-first |

The first implementation can run all lanes over one WebSocket connection, but
the protocol and client code should treat them as separate lanes. Later, each
lane can move to a separate WebSocket without changing method semantics.

## Deployment Topologies

### Hub Browser

The browser connects directly to the hub WebSocket:

```text
browser -> ws://127.0.0.1:<hub-port>/ws
```

### Remote Collaborator Browser

The browser opens the collaborator's local client UI on the remote host, but
the UI connects to the hub through the reverse SSH tunnel:

```text
browser on collaborator -> http://127.0.0.1:<client-port>/
browser websocket        -> ws://127.0.0.1:<remote-hub-forward>/ws
```

The browser must not connect only to the local client if the user is using the
collaborative app. Otherwise it sees only local state and local peers.

### Browser Through SSH Local Forward

The browser is on the hub/user machine and reaches a collaborator client UI
through an SSH `-L` forward:

```text
ssh user@collab -L <local-port>:127.0.0.1:<remote-client-port>
browser -> http://127.0.0.1:<local-port>/
browser websocket -> hub-side URL supplied by runtime config
```

Runtime config selection:

- direct remote host request: use `config.hub.url` through reverse tunnel;
- local forwarded request: use hub-side forwarded service URL;
- standalone/no hub: use same-origin `/ws`.

## Protocol Model

### Envelope v2

The protocol should evolve to this envelope shape while keeping compatibility
with the current v1 fields during migration:

```json
{
  "v": 2,
  "kind": "notify",
  "messageId": "n000123",
  "method": "term.input",
  "lane": "interactive",
  "route": {
    "to": "weftpi",
    "from": "me"
  },
  "streamId": null,
  "seq": 42,
  "payload": {},
  "trace": {
    "traceId": "tr-01HV...",
    "spanId": "sp-01HV...",
    "sampled": true,
    "flags": ["latency"]
  }
}
```

Kinds:

| Kind | Reply? | Use |
| --- | --- | --- |
| `request` | yes | Control operation needing a response |
| `response` | no | Response to request |
| `notify` | no | Fire-and-forget ordered event |
| `stream-open` | initial ack optional | Open a stream |
| `stream-event` | no | Event on stream |
| `stream-close` | optional | Close stream |
| `error` | no | Request error or connection error |

The first implementation can keep `request` with `streamId` for stream-open.
The important new primitive is `notify`.

### Lanes

Every envelope has a lane:

```ts
type Lane = "interactive" | "control" | "bulk" | "trace";
```

Default mapping:

| Method | Kind | Lane |
| --- | --- | --- |
| `term.input` | `notify` | interactive |
| `term.resize` | `notify` | interactive |
| `term.activity` | `notify` / `stream-event` | interactive |
| `session.output.subscribe` events | `stream-event` | interactive |
| `term.open` | `request` | control |
| `cmd.run` | `request` | control |
| `chat.post` | `request` | control |
| `peer.health.get` | `request` | control |
| `workspace.status.subscribe` events | `stream-event` | bulk |
| `tree.subscribe` events | `stream-event` | bulk |
| `file.subscribe` events | `stream-event` | bulk |
| `diff.subscribe` events | `stream-event` | bulk |
| trace span events | `notify` / file JSONL | trace |

### Notify Semantics

`notify` is ordered per WebSocket connection and best-effort across reconnects.

Rules:

- Sender does not wait for a response.
- Receiver validates and applies immediately.
- Receiver may emit an error event on a diagnostics stream, but not as a direct
  reply to the notify.
- Notify messages may include `seq` for producer-side ordering diagnostics.
- If a connection drops, unflushed notify messages are lost unless the sender
  has its own resend policy.

For terminal input:

- accepted bytes must be written to PTY/ConPTY in received order;
- the PTY output stream is authoritative;
- the browser does not assume local echo unless terminal mode explicitly allows
  prediction later.

### Route Notify

Hub-routed notify uses the same route model as routed requests but without
pending maps and timeout tasks.

```json
{
  "kind": "notify",
  "method": "hub.route.notify",
  "lane": "interactive",
  "payload": {
    "targetPeerId": "weftpi",
    "method": "term.input",
    "payload": {
      "sessionId": "sess-...",
      "data": "x",
      "viewerClientId": "browser-...",
      "inputSeq": 102
    }
  }
}
```

The hub validates the target and forwards the inner notify to the target
connection. If the target is offline, the hub records a trace/drop event and may
publish a terminal diagnostics event. It does not send a per-key reply.

## Transport Implementation

### Simple v1.5: One WebSocket, Priority Writer

The first implementation should keep one WebSocket per browser and one
WebSocket per local client registration, but replace direct writes with a small
writer queue:

```text
send(envelope) -> priority queue -> writer task -> websocket
```

Queue policy:

| Lane | Queue | Overflow |
| --- | --- | --- |
| interactive | small, strict order | disconnect or mark terminal degraded; do not silently drop input |
| control | bounded | fail requests if queue is full |
| bulk | bounded/coalescing | drop older events and send reset |
| trace | bounded/drop | drop oldest or sample out |

The writer always drains interactive before control, control before bulk, bulk
before trace.

This keeps the code small while removing avoidable latency from hot paths.

### v2: Multiple WebSocket Lanes

If one socket still causes head-of-line blocking because a large bulk frame is
already being written, move lanes to separate connections:

```text
/ws/control
/ws/interactive
/ws/bulk
/ws/trace
```

The protocol does not change; only connection binding changes. This is why the
lane field exists from the beginning.

### Frame Size

Bulk messages should stay below a configurable frame target, initially 64 KiB
to 256 KiB. Larger snapshots are chunked or served by a stream reset/snapshot
protocol.

Interactive frames should be tiny:

- terminal input: raw data chunk, usually 1 to 64 bytes;
- terminal output: append chunk, target under 8 KiB per event;
- resize: final coalesced size.

### Serialization

JSON remains acceptable for v1.5. It is easy to inspect and works consistently
across Python and TypeScript.

Binary payloads continue to use explicit base64 fields where needed. Later, a
binary WebSocket subprotocol can be added for terminal/file payloads without
changing envelope semantics.

## Terminal Data Path

### Input

Browser input should call a non-awaiting API:

```ts
serviceClient.notify("hub.route.notify", {
  targetPeerId,
  method: "term.input",
  payload: { sessionId, data, viewerClientId, inputSeq }
}, { lane: "interactive" });
```

The terminal UI should not await this call. It may update a local
last-sent-input counter for diagnostics.

### Resize

Resize should be coalesced:

- send immediately on first resize after focus;
- coalesce repeated resize events for 25 to 50 ms;
- only latest size matters;
- use `notify`.

### Output

PTY/ConPTY output should be append-first:

```json
{
  "event": "append",
  "sessionId": "sess-...",
  "targetId": "t000001",
  "offset": 12345,
  "data": "base64:...",
  "encodingHint": "utf-8"
}
```

The current full-output snapshot approach is useful for reconnect and history,
but live terminal rendering should be append-oriented to avoid repeatedly
sending the whole buffer.

Recovery:

- browser reconnects;
- subscribes to output from known offset;
- service sends missed chunks if retained;
- otherwise sends reset with a transcript snapshot.

### Shared Input Activity

Every accepted input notify should publish a lightweight activity stream event:

```json
{
  "event": "input",
  "sessionId": "sess-...",
  "viewerPeerId": "weftpi",
  "viewerClientId": "browser-...",
  "inputSeq": 102,
  "byteLength": 1
}
```

The browser uses this for avatar pulse/typing indication. It does not display
input activity as terminal text.

## Hub Routing

### Fast Path

For direct registered clients:

```text
browser -> hub -> target client
```

The hub should not open an extra WebSocket per routed operation. It forwards on
the already registered client connection.

### Tunnel Fallback

If a peer is reachable only through an HTTP tunnel record, route through the
tunnel. This is acceptable for control and bulk, but poor for terminal input if
it creates a new connection per request.

Rule:

- interactive lane requires a persistent target connection;
- if only a per-request tunnel exists, establish or reuse a persistent tunnel
  connection before enabling interactive terminal input.

### Routing State

The hub maintains:

- peer id to connection;
- stream route table;
- optional notify route counters;
- route health and latency estimates;
- per-peer lane queue depth.

## Python Service Concurrency

Python services use `asyncio` as the portability layer.

Rules:

- WebSocket receive loop never performs blocking filesystem, git, subprocess,
  or PTY operations directly.
- Blocking work uses `asyncio.to_thread`, async subprocess APIs, or dedicated
  reader/writer tasks.
- Every WebSocket connection has one writer task. Handlers enqueue outbound
  envelopes; they do not write directly to the socket on hot paths.
- PTY/ConPTY has separate input and output tasks.
- Windows ConPTY/pywinpty integrations may need thread-backed reads/writes;
  they still report into the same async queues.

Cross-platform notes:

| Platform | Terminal input/output strategy |
| --- | --- |
| macOS | `pty` with nonblocking/read task |
| Linux x86/arm | `pty` with nonblocking/read task |
| Windows | ConPTY/pywinpty when available; fallback reports terminal unsupported |
| Windows WSL | Treat as Linux inside WSL, but paths and launch shell are WSL-specific |

## Backpressure And Coalescing

### Interactive

Terminal input queue is intentionally small. If it fills, something is badly
wrong. The service should mark the terminal degraded and publish diagnostics
rather than silently lose bytes.

Terminal resize is coalescible; only the latest size matters.

Terminal activity indicators are coalescible; pulse events can be dropped.

### Control

Control requests have bounded pending maps and clear timeouts. Timeout should
include trace id and target peer id.

### Bulk

Bulk stream producers should coalesce:

- tree: combine filesystem bursts into one snapshot/delta;
- workspace status: coalesce git refreshes;
- file window: coalesce window updates; latest window wins;
- diff: coalesce source updates and recompute latest.

If a consumer falls behind, producer sends `reset` or closes/reopens the stream.

## Tracing System

### Goals

Tracing should answer:

- Did the browser send the event promptly?
- Did the hub receive it promptly?
- Did hub routing wait behind other work?
- Did the target client receive it promptly?
- Did PTY/ConPTY write block?
- Did PTY/ConPTY output return promptly?
- Did hub forwarding delay output?
- Did browser rendering delay output?

### Trace Context

Every envelope may carry:

```json
{
  "trace": {
    "traceId": "tr-01HV...",
    "spanId": "sp-01HV...",
    "parentSpanId": "sp-01HU...",
    "sampled": true,
    "flags": ["latency", "terminal"]
  }
}
```

`traceId` follows the user action. For terminal input, one trace id may cover a
small batch of input bytes or a benchmark token rather than every key by
default.

### Trace Events

Trace events are JSONL records:

```json
{
  "tsWallMs": 1780000000000,
  "tsMonoMs": 123456.78,
  "traceId": "tr-...",
  "spanId": "sp-...",
  "parentSpanId": "sp-...",
  "processRole": "hub",
  "peerId": "hub",
  "event": "hub.route.notify.forwarded",
  "lane": "interactive",
  "method": "term.input",
  "messageId": "n000123",
  "streamId": null,
  "durationMs": 0.42,
  "queueDepth": 0,
  "targetPeerId": "weftpi"
}
```

Required fields:

- wall time for log correlation;
- monotonic time for local duration;
- trace id;
- process role (`browser`, `hub`, `client`, `pty`);
- lane;
- method/event name;
- duration or point-in-time event.

Clock skew rule:

- never compute cross-machine duration from wall timestamps alone;
- compute local hop durations inside each process;
- use causal order and trace id to stitch the path together.

### Trace Controls

Environment/config:

- `GRIPLAB_TRACE_COMMS=1`: enable comms trace.
- `GRIPLAB_TRACE_FILE=<path>`: write JSONL trace locally.
- `GRIPLAB_TRACE_SAMPLE_RATE=0.01`: sample normal traffic.
- `GRIPLAB_TRACE_INTERACTIVE=1`: trace terminal input/output.
- browser runtime config: `traceComms`, `traceSampleRate`, `traceInteractive`.

Trace should be runtime-toggleable from Settings once the settings channel is
stable.

### Trace Transport

Initial implementation:

- each process writes local JSONL when enabled;
- browser keeps an in-memory ring buffer and can export/copy it;
- hub exposes `debug.trace.get` for its local trace ring.

Next implementation:

- clients forward sampled trace events to hub over trace lane;
- hub merges by trace id;
- UI can inspect one trace as an X-ray timeline.

Trace lane drops first under pressure.

## Latency Benchmarks

### Terminal Echo Test

Open a terminal running `cat`, send unique tokens, and measure time until the
token appears in output.

Cases:

- browser -> local client;
- browser -> hub -> local client;
- browser -> hub -> Linux arm collaborator;
- browser -> hub -> Windows collaborator;
- browser -> hub -> WSL collaborator.

Metrics:

- p50, p95, p99, max;
- dropped notify count;
- input queue depth max;
- output queue depth max;
- routed notify duration;
- PTY write duration;
- PTY read-to-browser duration.

Targets for LAN development:

| Path | p95 target |
| --- | --- |
| local browser to local PTY echo | <= 40 ms |
| hub-routed same machine | <= 60 ms |
| LAN remote Linux/macOS | <= 100 ms |
| LAN remote Windows/WSL | <= 150 ms |

These are targets, not hard correctness gates. Regressions should be visible.

### Bulk Interference Test

While terminal echo test is running:

- subscribe to large file tree;
- open diff stream;
- trigger workspace status refresh;
- resize editor windows.

Terminal p95 should not degrade beyond a configured factor, initially 2x.

## Error Model

Notify does not have a direct response, so errors surface through:

- session output diagnostics;
- terminal activity/error stream;
- connection status;
- trace events;
- optional aggregate ack/status counters.

Examples:

- target peer offline: hub publishes terminal/session diagnostic and trace drop;
- terminal missing: client publishes terminal error event;
- input queue full: client marks session degraded and emits diagnostic;
- invalid session id: client emits terminal error event.

## Security And Trust

The current system assumes trusted collaborators. The comms design should still
reserve fields for future permission checks:

- route source peer id;
- viewer client id;
- method/lane;
- target resource ids;
- trace id for audit correlation.

Permission checks can later happen at hub route time and target client apply
time without changing the envelope shape.

## Migration Plan

### Phase 1: Trace Context And Local JSONL

- Add optional `trace` object to Python and TS envelopes.
- Add trace utilities in browser, hub, and local client.
- Log send/receive/handler/route/PTY write/output points.
- No behavior change.

Exit criteria:

- terminal input request path has trace records across browser, hub, client,
  and PTY;
- tracing disabled has negligible overhead.

### Phase 2: Notify Envelope

- Add `kind: "notify"` to Python protocol models and TS parser.
- Add `ServiceClient.notify(...)`.
- Add local client notify handler.
- Add hub `hub.route.notify`.
- Keep request compatibility for existing methods.

Exit criteria:

- unit tests cover notify parsing/routing;
- unknown notify method produces diagnostics, not request response waits.

### Phase 3: Convert Terminal Input/Resize

- Convert browser `term.input` to notify.
- Convert browser `term.resize` to coalesced notify.
- Keep request path as compatibility fallback.
- Add input activity events.

Exit criteria:

- terminal works locally and through hub route;
- no per-key pending request is allocated;
- trace shows input path without response leg.

### Phase 4: Append-Oriented Terminal Output

- Add output append chunks with offsets.
- Retain transcript snapshot for reconnect.
- Browser applies append chunks to xterm.

Exit criteria:

- terminal output no longer resends full buffer for each chunk;
- reconnect can recover from transcript.

### Phase 5: Priority Writer Queue

- Replace direct `send_json` calls with lane-aware writer queues.
- Add queue depth trace events.
- Bulk overflow sends reset/coalesced events.

Exit criteria:

- terminal echo benchmark remains stable during bulk stream load.

### Phase 6: Optional Multi-Socket Lanes

- Add `/ws/interactive` and `/ws/bulk` if benchmarks prove one socket is not
  enough.
- Keep envelope semantics unchanged.

Exit criteria:

- no UI protocol changes required;
- lane split is a transport configuration.

## First Implementation Recommendation

Start with the smallest useful slice:

1. Add trace context and local trace JSONL.
2. Add `notify` and `hub.route.notify`.
3. Convert only `term.input` to notify.
4. Add a terminal echo latency benchmark.

Do not start by splitting sockets. A single WebSocket with clear lanes and a
notify hot path is enough to prove whether request/response was the main cause.
If not, the trace data will show whether the delay is in hub routing, client
queueing, PTY write/read, output stream shape, or browser rendering.

## Open Decisions

- Whether terminal output append chunks should be base64 bytes from day one or
  UTF-8 text with bytes reserved for later.
- Whether browser should send one notify per keypress or coalesce small input
  bursts per animation frame. Default recommendation: send immediately for
  normal keypresses; coalesce paste.
- Whether a dropped interactive notify should close/degrade the terminal or
  only emit diagnostics. Default recommendation: degrade terminal and require
  explicit recovery if accepted input may have been lost.
- How much trace forwarding to hub should be enabled by default. Default
  recommendation: local JSONL only unless debug mode is enabled.
