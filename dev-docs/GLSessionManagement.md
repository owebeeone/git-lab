# GL Session Management

## Purpose

Grip Lab sessions should be more than a command history list. They are shared
work surfaces for command output, interactive terminals, diagnostics, and chat
references. A session can be observed by multiple browser clients at the same
time, and an interactive terminal can receive input from more than one viewer.

This document defines the next session-management model and the protocol pieces
needed to make shared terminals feel immediate and understandable.

## Current Model

The service already has:

- `cmd.run` for command sessions;
- `term.open`, `term.input`, `term.resize`, and `term.close` for interactive
  terminal sessions;
- `sessions.subscribe` for the session list;
- `session.output.subscribe` for a selected session target output;
- durable session metadata and output logs under the workspace service state.

The browser treats command and terminal sessions similarly: a list entry on the
left, detail/output on the right, and chat links that can target sessions.

## Pain Points

### Keystroke Echo Latency

Command output streams are fast because PTY output is published as soon as the
reader sees chunks. Interactive keystrokes from a second browser can feel slower
because input currently takes this path:

1. browser sends `term.input` as a request;
2. hub routes the request to the target client when the terminal is remote;
3. target client writes to the PTY;
4. target client replies to the request;
5. PTY echo is read;
6. full output snapshot is published back to every subscriber.

The request/response leg is unnecessary for each keystroke once the terminal is
open. The full-output snapshot also gets more expensive as the terminal buffer
grows. The protocol should support low-latency input events and append-oriented
output events.

### Shared Input Visibility

When multiple browser clients are attached to the same terminal, each viewer
needs to know that somebody else is typing into the terminal. Otherwise remote
input looks like a delayed or unexplained echo.

### Restart Semantics

A terminal often needs to be restarted while keeping the useful context of the
previous terminal. Restart should not discard the old transcript. It should
create a new live terminal with the previous output visible above it or linked
as the prior generation.

## Concepts

### Session

A session is the durable logical item shown in the sessions list.

Fields:

- `sessionId`
- `peerId`
- `kind`: `command` or `terminal`
- `argv`
- `startedAt`
- `status`: `running`, `exited`, `detached`, `error`
- `generation`
- `targets`
- `hidden`

### Terminal Generation

A terminal session can have multiple generations. Restarting a terminal ends the
current generation and starts a new one under the same `sessionId`.

Fields:

- `generation`
- `startedAt`
- `endedAt`
- `exitCode`
- `argv`
- `cwd`
- `transcriptRef`

The UI renders prior generations as collapsed transcript blocks above the active
terminal by default. They can be expanded, copied, linked to chat, or hidden.

### Terminal Attachment

An attachment represents one browser view connected to one terminal session.

Fields:

- `attachmentId`
- `viewerPeerId`
- `viewerClientId`
- `sessionId`
- `generation`
- `attachedAt`
- `lastInputAt`
- `active`: whether the terminal is currently visible/focused in that browser.

The browser should generate a stable `viewerClientId` per tab/window and send it
when attaching to a terminal.

## UI Model

### Sessions Page

The top toolbar keeps collaborator selection and command launch.

The session detail header for a terminal should include:

- session title;
- owning collaborator avatar;
- terminal generation number;
- attached viewer avatars;
- restart button;
- close/detach button.

When a terminal is visible, attached collaborator avatars are shown in the
terminal header. Whenever input arrives from a viewer, that viewer's avatar
pulses briefly. If the input comes from the current browser, the pulse is subtle.
If it comes from another browser/client, the pulse is stronger and can include a
short "typing" state.

### Restart Terminal

`Restart` should:

1. close the current PTY generation if it is still running;
2. append an explicit transcript marker;
3. start a new PTY with the same `argv`, `cwd`, dimensions, and owning peer;
4. keep the same `sessionId`;
5. increment `generation`;
6. publish a session update and output update.

The UI should keep the old output above the new terminal. A restart is not a
new list item unless the user chooses "duplicate as new session".

### Shared Terminal Input Indication

For every input event, the service publishes a lightweight activity event:

```json
{
  "event": "input",
  "sessionId": "sess-...",
  "generation": 2,
  "attachmentId": "att-...",
  "viewerPeerId": "weftpi",
  "viewerClientId": "browser-...",
  "byteLength": 1,
  "ts": 1780000000000
}
```

The browser does not display the raw input event as text. The PTY output stream
remains authoritative. The input event drives avatar pulse and "remote typing"
indicators.

## Protocol Additions

### `term.attach`

Attaches a browser view to a terminal session.

Request:

```json
{
  "sessionId": "sess-...",
  "viewerPeerId": "me",
  "viewerClientId": "browser-...",
  "active": true,
  "cols": 120,
  "rows": 30
}
```

Response:

```json
{
  "attachmentId": "att-...",
  "sessionId": "sess-...",
  "generation": 1
}
```

### `term.detach`

Detaches one browser view without closing the terminal.

Request:

```json
{ "attachmentId": "att-..." }
```

### `term.activity.subscribe`

Streams attachment and input activity for a terminal.

Events:

- `snapshot`: current attachments;
- `attached`;
- `detached`;
- `active`;
- `input`;
- `restarted`;
- `closed`.

### `term.input`

Keep the existing request form for compatibility, but add a stream/event mode
for high-frequency interactive input. The browser should be able to send input
with `attachmentId`, `viewerPeerId`, and `viewerClientId`. The service can ack
periodically or only report errors.

V1 optimization:

- batch keystrokes for no more than 8 ms;
- flush immediately on Enter, Escape, Ctrl sequences, paste boundaries, and
  bracketed paste end;
- publish activity events immediately, independently of PTY echo.

### `session.output.subscribe`

The current full-output snapshot is useful for initial attach and recovery, but
interactive terminals need append events.

Add output events:

- `snapshot`: full transcript for initial attach or resync;
- `append`: output bytes/text after a known offset;
- `truncate`: transcript retention boundary moved;
- `reset`: client must replace local transcript.

The browser should keep a local terminal buffer and apply append events. If it
misses an offset, it asks for a fresh snapshot.

### `term.restart`

Request:

```json
{
  "sessionId": "sess-...",
  "cols": 120,
  "rows": 30
}
```

Response:

```json
{
  "sessionId": "sess-...",
  "generation": 2,
  "previousGeneration": 1
}
```

## Output Storage

Use a generation-aware layout:

```text
sessions/<session-id>/metadata.json
sessions/<session-id>/events.jsonl
sessions/<session-id>/targets/<target-id>/generations/0001/output.log
sessions/<session-id>/targets/<target-id>/generations/0002/output.log
```

The service may maintain a compact `current/output.log` symlink or copy only if
needed for compatibility. The protocol should not depend on it.

## Ignore Filter Relationship

File ignore settings are not a session feature, but they affect session and chat
reference palettes because noisy generated files should not dominate draggable
references. The client applies file visibility filtering by default, while the
settings page can disable the filter for deep inspection.

## Roll-Build Steps

1. Add terminal attachment identity and activity stream.
2. Add avatar activity header in the terminal UI.
3. Add append-oriented terminal output events while keeping snapshot fallback.
4. Add `term.restart` with generation metadata and old transcript rendering.
5. Convert `term.input` to low-latency event/batched mode for attached
   terminals.
6. Add tests for two browser clients attached to one terminal:
   remote input activity is visible, output appears in both clients, restart
   preserves the previous generation, and append resync falls back to snapshot.

## Open Questions

- Whether a remote viewer can be granted read-only attachment to a terminal.
- Whether input attribution should identify browser tab only, collaborator only,
  or both.
- Transcript retention policy for very long interactive sessions.
- Whether terminal restart should preserve environment changes from the prior
  shell. V1 should not attempt this; it restarts from the configured `cwd` and
  `argv`.
