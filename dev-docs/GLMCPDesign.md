# GripLab MCP Design

This note sketches an MCP-facing design for GripLab. The goal is to let Codex,
Claude Code, Gemini CLI, Cursor agents, and local model runners work through
GripLab collaborators without losing GripLab's session logs, routing, UI
visibility, or permission model.

It also covers the chat model needed when humans and agents collaborate across
several machines and workspaces.

## Position

GripLab should expose agent operations as a small, structured tool surface over
the hub and local-client protocol. The MCP layer should not replace the hub. It
should be the adapter that lets agent clients use GripLab primitives naturally.

Recommended shape:

```text
agent client
  -> griplab-mcp bridge
      -> GripLab hub websocket/API
          -> local clients on workstations, VMs, and workspaces
              -> terminal, file, patch, browser, chat, and session stores
```

The hub remains the collaboration control plane. The MCP bridge turns hub
operations into agent-native tools.

## Design Goals

- Keep every agent-visible action inspectable in the GripLab UI.
- Preserve the existing terminal/session log story instead of creating hidden
  agent side channels.
- Make remote workspace work feel close to local Codex work: read files, run
  commands, apply patches, inspect browser state, and report results.
- Keep command execution and browser execution on the target machine whenever
  possible.
- Separate user-facing chat from noisy agent transcripts.
- Allow a quick local dogfood path before building a hosted product surface.
- Leave room for hosted hub auth, backed-up database state, and permission
  gates.

## Non-Goals

- Do not teach every agent how to speak the GripLab websocket protocol.
- Do not make the MCP bridge a second hub.
- Do not stream every token from every agent into project chat.
- Do not depend on port tunnels as the only way to inspect web apps.
- Do not assume every collaborator is command-capable.

## Recommended MCP Topology

### Phase 1: Local Bridge

Run `griplab-mcp` on the same machine as the agent client.

```text
Codex desktop/CLI
  -> local griplab-mcp process
      -> configured GripLab hub
          -> selected target peer/workspace
```

This is the lowest-friction path for dogfooding. It lets Codex call structured
tools while all remote work still flows through the hub and target local client.

The local bridge should be mostly stateless:

- read hub URL and default project/workspace from local config or environment;
- connect to the hub;
- list available projects, collaborators, workspaces, and command targets;
- proxy tool calls to hub route requests/subscriptions;
- convert stream output into MCP tool responses and resources;
- create GripLab sessions for terminal, browser, and agent activity.

### Phase 2: Hosted Hub-Aware Bridge

When the hub becomes hosted and backed by a real database, the MCP bridge should
authenticate to the hosted hub and operate under a user/agent identity.

The hosted hub owns:

- project registry;
- collaborator, machine, workspace, and VM records;
- permission policies;
- chat and session indexes;
- audit events;
- backup and restore.

The MCP bridge still does not run commands itself. It asks the hub to route work
to a command-capable target.

### Phase 3: Managed Agent Runners

Later, GripLab can host or start agent runners directly inside workspaces or VMs.
At that point the MCP bridge is still useful for external clients, but GripLab
can also create managed agent sessions:

```text
GripLab UI
  -> start agent task
      -> target VM/workspace
          -> local Codex/Claude/Gemini/OpenHands/headless runner
```

This should be treated as a separate runtime feature. The first MCP version
should only expose GripLab primitives to existing agent clients.

## Tool Surface

Keep the first tool set small. The tools should map to existing GripLab concepts
and return links to GripLab sessions wherever possible.

### Discovery Tools

`griplab_list_projects`

Returns project records visible to the caller.

`griplab_list_targets`

Returns collaborators, workspaces, and command targets for a project. The result
must distinguish:

- human participant;
- agent participant;
- machine;
- workspace;
- command-capable target;
- browser-capable target.

`griplab_get_target`

Returns one target's identity, workspace root label, OS, shells, capabilities,
presence, branch/status summary, and permission state.

### Terminal Tools

`griplab_terminal_run`

Runs a command through a logged PTY session on one command-capable target.

Inputs:

- target id;
- workspace id or repo path;
- command string or argv;
- session name;
- timeout;
- environment profile, if needed later.

Outputs:

- session id;
- exit status;
- output tail or full output when bounded;
- GripLab state link to the session.

This is the MCP equivalent of `griplab-terminal`. It should create sessions that
look normal in the Sessions tab.

`griplab_terminal_open`

Creates an interactive terminal and returns a session id. The agent may not need
this often, but it is useful for long-running dev servers and interactive tools.

`griplab_session_output`

Reads or subscribes to output from an existing session. MCP clients vary in how
well they handle long streams, so the tool should support bounded reads:

- from start;
- from byte offset;
- last N bytes;
- since event id;
- follow until exit or timeout.

### File Tools

`griplab_read_file`

Reads a file from the target workspace using repo-relative paths. It should
support full-file reads and line windows.

`griplab_list_files`

Lists files under a repo-relative path with ignore rules applied.

`griplab_search`

Runs workspace search using the target's local tooling or index. Prefer this
over forcing agents to run ad hoc `rg` commands for every search, while still
allowing terminal commands when appropriate.

`griplab_apply_patch`

Applies a unified patch on the target workspace and records the operation as an
audited edit event. This is the critical tool for high-quality remote coding.
Agent clients normally edit by applying patches, not by typing into editors.

The target local client should validate:

- paths are inside the workspace;
- paths are repo-relative;
- patch hunks apply cleanly;
- binary files are rejected unless an explicit binary artifact path is used;
- generated files obey project policy.

`griplab_write_file`

Optional. Useful for generated artifacts, but less safe than patch application.
Prefer patch application for normal code edits.

### Browser Tools

Browser control should run on the target machine, not through a local port
tunnel, when possible.

`griplab_browser_open`

Starts or attaches to a target-side Playwright/Chromium session.

Inputs:

- target id;
- workspace id or repo path;
- URL;
- browser profile name;
- viewport;
- session name.

Outputs:

- browser session id;
- screenshot artifact link;
- console/network summary;
- GripLab state link.

`griplab_browser_screenshot`

Returns a screenshot from the remote browser session.

`griplab_browser_accessibility_tree`

Returns a bounded accessibility tree for the current page.

`griplab_browser_click`

Clicks by selector, accessibility target, or coordinates.

`griplab_browser_type`

Types into a selector or focused element.

`griplab_browser_key`

Sends a key or key combination.

`griplab_browser_evaluate`

Evaluates bounded JavaScript for inspection and test assistance. This should be
permissioned separately because it can expose page data.

Remote browser sessions should be shown in GripLab like terminal sessions:
target, workspace, URL, screenshots, actions, console errors, network errors,
and timestamps.

### Chat Tools

`griplab_list_conversations`

Lists conversations visible to the caller, with purpose, participants, unread
state, and linked project/workspace/session.

`griplab_read_conversation`

Reads bounded messages from one conversation.

`griplab_post_message`

Posts a message to a conversation. Agent posts should be explicit and sparse.

`griplab_create_conversation`

Creates a task, session, project, or ad hoc conversation.

`griplab_link_artifact`

Adds a file, diff, session, browser, state, or external reference to a
conversation without turning it into a long prose message.

## MCP Resources

Where MCP resources are available, expose stable read-only references for:

- project records;
- target records;
- session metadata;
- session output logs;
- file snapshots;
- diff snapshots;
- browser screenshots;
- conversation messages;
- agent task summaries.

Resources should be addressable through GripLab ids and repo-relative paths, not
through machine-specific absolute paths.

Example resource names:

```text
griplab://project/<project-id>
griplab://target/<target-id>
griplab://session/<session-id>
griplab://conversation/<conversation-id>
griplab://file/<target-id>/<repo-path>/<path>
```

The exact URI shape can change, but the principle should hold: the URI names a
GripLab object, not a local disk path.

## Permissions

GripLab should treat MCP callers as agent identities, not as anonymous local
tools.

Permission checks should happen at the hub and destination local client:

- hub checks caller identity, project access, and target routing permission;
- target local client checks command/file/browser capability and local policy;
- all decisions are logged as audit events.

Suggested policy levels:

- inspect only: list targets, read status, read selected files;
- edit allowed: read files and apply patches;
- command allowed: run commands in selected workspaces;
- browser allowed: launch and control browser sessions;
- privileged command allowed: opt-in for risky commands or broader shell access.

Agents should have named identities:

```text
codex:<user-or-device>
claude-code:<user-or-device>
gemini-cli:<user-or-device>
local-model:<model-or-runner>
```

The exact string format is less important than making the actor visible in
sessions, chat, and audit logs.

## Session Metadata

Every MCP operation that creates work should carry:

- caller identity;
- target id;
- project id;
- workspace id;
- repo path;
- purpose;
- originating tool name;
- conversation id, when invoked from chat;
- parent session id, when a command/browser action belongs to a task.

This lets the Sessions tab answer:

- who asked for this;
- where it ran;
- why it ran;
- which chat/task it belongs to;
- which files or browser artifacts it touched.

## Error Model

MCP tools should return structured errors that preserve GripLab routing details:

- target offline;
- target not command-capable;
- permission denied;
- command timed out;
- shell unavailable;
- patch failed;
- file outside workspace;
- browser launch failed;
- hub unavailable;
- route interrupted.

The user-facing message should be short, but the error payload should include a
GripLab diagnostic link when one exists.

## Chat System Direction

The chat system should not be a single global log. Once multiple agents are
running, a global log will become unusable.

Recommended model:

```text
Project
  -> conversations
      -> messages
      -> links
      -> participants
      -> related sessions
      -> related files/diffs/browser artifacts
  -> activity events
      -> command started/exited
      -> patch applied
      -> browser screenshot captured
      -> VM started/stopped
      -> permission approved/denied
```

Chat messages are intentional communication. Activity events are factual system
events. Agent transcripts are session artifacts. These should be connected, but
not collapsed into the same feed.

## Conversation Types

GripLab should support several conversation scopes:

| Scope | Purpose |
| --- | --- |
| Project | Human planning, general coordination, durable project notes. |
| Task | One bug, feature, review, or investigation. |
| Session | Discussion attached to a terminal/browser/agent session. |
| File or diff | Discussion attached to one file, line, hunk, or comparison. |
| Direct | Short human-to-human or human-to-agent exchange. |
| System | Curated announcements and important automation events. |

These do not need to be implemented as separate UI views at first. They can be
records with a `scope` object and a small set of saved filters.

## Side Panel And Chats Panel

The UI should have both a side panel and a full chats panel.

### Side Panel

The side panel should show the conversation relevant to the current work
surface:

- selected file;
- selected diff;
- selected terminal session;
- selected browser session;
- selected task;
- selected collaborator or target.

It should behave like contextual comments. The side panel should not attempt to
show everything.

Good defaults:

- show messages for the current object;
- show linked task/project messages when there is no object-specific thread;
- show compact activity markers for important related events;
- hide raw session output unless explicitly opened.

### Full Chats Panel

The full chats panel should be the inbox and archive:

- all conversations the user participates in;
- task conversations;
- project conversations;
- agent task summaries;
- unread/mentioned filters;
- saved filters by project, target, agent, status, and tag.

It should also show conversations without forcing the user into a file/session
context.

## Agent Chat Behavior

Agents should not dump their full reasoning or command transcript into chat.

Recommended rules:

- Agents post only when asked, mentioned, assigned, blocked, or finished.
- Agent command output stays in session logs.
- Agent browser details stay in browser session artifacts.
- Agent file edits appear as patch/diff links.
- Long-running agents post periodic summaries only at meaningful checkpoints.
- Failed runs post a short failure summary plus links to the relevant session.

Agent messages should usually have one of these shapes:

- plan accepted or task started;
- blocker needing human input;
- finding worth discussing;
- patch ready for review;
- verification result;
- final handoff summary.

## Activity Digest

Instead of dumping every event into chat, GripLab should maintain activity
digests.

Examples:

- "Codex ran 4 commands on magenta; 1 failed."
- "Claude applied 2 patches to grip-react-demo."
- "Browser session captured 3 screenshots and 2 console errors."
- "VM workspace created, bootstrapped, and registered."

Digests can appear in chat as collapsible activity cards or in a separate
activity lane. The full event log remains available for audit and debugging.

## Conversation Data Model Sketch

Initial records:

- `conversations`
- `conversation_participants`
- `conversation_messages`
- `conversation_links`
- `conversation_reads`
- `activity_events`
- `agent_tasks`
- `agent_task_summaries`

Suggested conversation fields:

- `conversationId`
- `projectId`
- `title`
- `scope`
- `createdBy`
- `createdAt`
- `updatedAt`
- `status`
- `pinned`
- `tags`

Suggested message fields:

- `messageId`
- `conversationId`
- `senderId`
- `senderKind`
- `createdAt`
- `body`
- `links`
- `replyTo`
- `visibility`

Suggested link targets:

- state link;
- file;
- diff;
- session;
- browser session;
- command output range;
- patch;
- workspace;
- target;
- VM;
- external URL.

## Chat And MCP

The MCP bridge should be allowed to read chat only through explicit tools and
bounded windows. A coding agent should not automatically receive every
conversation in the project.

Good defaults:

- agent receives the task conversation it was invoked from;
- agent can search/list conversations only when the tool is called;
- agent can post to the task conversation and link artifacts;
- agent cannot post to broad project chat without permission or explicit tool
  call;
- user can inspect all agent-visible chat context in GripLab.

This keeps chat useful as a collaboration surface while still allowing agents to
participate in discussion.

## Implementation Roadmap

### Step 1: MCP Bridge Prototype

- Add `griplab-mcp` as a local bridge process.
- Expose discovery and `griplab_terminal_run`.
- Route through the existing hub/local-client websocket.
- Preserve session names and metadata.
- Verify with a command on a remote collaborator.

### Step 2: Remote File Editing

- Add `griplab_read_file`.
- Add `griplab_apply_patch`.
- Record patch operations in audit/session metadata.
- Make patch links visible in chat and sessions.

### Step 3: Browser Sessions

- Add target-side Playwright/Chromium service support.
- Expose open, screenshot, accessibility tree, click, type, key, and evaluate
  tools.
- Store screenshots and console/network summaries as browser session artifacts.

### Step 4: Conversation Model

- Split chat into conversations and activity events.
- Add contextual side panel behavior.
- Add full chats panel filters.
- Add agent summary posting rules.

### Step 5: Hosted Hub Integration

- Move MCP identity and permissions to hosted hub records.
- Add durable audit events and backups.
- Add policy controls for command, file edit, browser, and chat access.

## Open Questions

- Should MCP tools live in the existing Python service package or a separate
  package?
- Should the MCP bridge connect to the hub only, or optionally to a direct local
  client for single-machine development?
- What is the minimum identity model before hosted auth exists?
- Should `griplab_apply_patch` create a session, an audit event, or both?
- How much browser action history belongs in the Sessions tab versus a new
  Browser tab?
- Should conversations be explicitly created by users, or auto-created for each
  agent task/session?
- What is the right retention policy for screenshots, terminal output, browser
  traces, and agent task summaries?
- Which chat scopes should ship first: project, task, session, or file/diff?

## Recommendation

Build the MCP bridge before building managed in-GripLab agents. It is the
fastest way to make Codex and other tools use GripLab's existing collaboration
infrastructure.

The first useful public story is not "GripLab is another coding agent." It is:

```text
GripLab gives coding agents and humans a shared, inspectable control plane for
remote workspaces.
```

That story needs four primitives to feel real:

- terminal sessions;
- remote file read and patch;
- remote browser sessions;
- scoped conversations with links and summaries.

The chat system should become the coordination layer around those primitives,
not the storage place for every detail they produce.
