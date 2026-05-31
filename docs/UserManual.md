# GripLab User Manual

GripLab is a collaborative software-development workbench. It lets humans and
agents inspect workspaces, run commands, share terminal/session output, compare
files, and discuss work through chat links that point back into the app.

The current implementation supports a local service workflow and an early hub
workflow. The long-term direction is a hub-hosted collaboration system where
workstations, remote machines, VMs, and agents can all participate with clear
permissions.

## Core Concepts

**Workspace**

A workspace is the root directory served by a GripLab local client. GripLab is
designed for any root git repository with submodules. Repositories are shown by
their path relative to the workspace root.

**Collaborator**

A collaborator is an identity shown in the app. Today that usually maps to one
workspace service, such as `me` or a remote peer. Collaborators can be humans,
agents, or named workspaces. Future versions should separate human/agent
identity from machines and workspaces more explicitly.

**Local Client**

The local client is the Python service that runs next to a workspace. It owns
workspace scanning, file reading, file watching, command execution, interactive
terminals, command-session persistence, and local chat storage when no hub is
used.

**Hub**

The hub is the routing point for multi-collaborator work. It accepts client
registration, publishes presence, stores hub chat, routes requests and
subscriptions, and can attempt SSH bootstrap for configured collaborators.

**Session**

A session is a stored command or terminal run. Sessions record the command,
target repositories, output, exit status, timing, and events. Session output is
written under `.grip-lab/sessions/` inside the served workspace.

**State Link**

A state link captures app state such as the current view, selected file, diff
endpoints, selected collaborator, and focused line. Chat links use this to make
references clickable.

**VM Manager**

`griplab-vm` is a proof-of-concept command for managing project machines and
VM-like targets. It can list providers, inspect profiles, track local machine
state, and run early provider workflows for targets such as OrbStack, WSL2, and
native-host.

## Running GripLab

Install dependencies from the repo root:

```bash
npm install
```

The main launcher is:

```bash
python scripts/start_griplab.py
```

This starts the local Python service and the Vite UI in service mode. Open the
URL printed by the command.

Useful variants:

```bash
# Mock UI only. No Python service is started.
python scripts/start_griplab.py --mock

# Run a build first, then start service dev mode.
python scripts/start_griplab.py --build

# Build the app and serve it from the Python client service.
python scripts/start_griplab.py --prod

# Start the hub beside the local client and route UI calls through the hub.
python scripts/start_griplab.py --with-hub

# Start only the hub.
python scripts/start_griplab.py --hub-only

# Start only the local Python client service.
python scripts/start_griplab.py --no-ui
```

By default the launcher uses:

```text
$GRIPLAB_HOME
```

or, when that is unset:

```text
$HOME/.griplab
```

The launcher creates private `client.json`, `hub.json`, and runtime files under
that config root. It also stops the previous recorded GripLab runtime before
starting a new one.

## Main Views

### Workspace

The Workspace view shows repository status for the selected collaborator. It
lists each repo, branch, short HEAD, ahead/behind counts, clean/dirty state, and
changed files.

Use the layout switch to choose:

- **Tiles:** dense repo cards with changed-file summaries.
- **Graph:** dependency graph view for the workspace.

Changed files can be opened in the Files view or dragged into chat as
references.

### Files

The Files view is a split editor and file explorer for the selected
collaborator. The explorer streams the workspace tree from the service. Opening
a file subscribes to a line-window stream, so large files can be viewed without
loading the whole file.

Each editor column can view:

- `working`: the current working tree file.
- `head`: the file content at `HEAD`.

Files and individual lines can be dragged into chat.

### Diff

The Diff view compares one file between two endpoints. Each endpoint is a
collaborator plus a ref, currently `working` or `HEAD`.

Use this view to compare:

- one collaborator's working tree against their `HEAD`;
- your workspace against another collaborator's workspace;
- two collaborators' versions of the same file.

Diff line links can be dragged into chat and later clicked to reopen the same
diff state.

### Sessions

The Sessions view runs commands and opens interactive terminals on the selected
collaborator.

Command runs select one or more repositories from that collaborator's workspace.
GripLab records one target per selected repo and streams output into the
session. Completed sessions can be searched, filtered, hidden, purged, edited,
or run again.

Interactive terminals use the local platform PTY support. On POSIX systems this
uses a PTY; on Windows it uses `pywinpty` when available.

### Collaborators

The Collaborators view lists known peers and their connection state. In service
mode, adding a collaborator writes a durable collaborator record and lets the hub
attempt bootstrap when the hub is running.

A collaborator record includes:

- display name;
- SSH address;
- workspace location;
- optional identity/known-hosts settings in local config.

Use **health** to view configured, bootstrap, connection, and payload checks for
a collaborator.

### Chat

Chat is a persistent right-side panel. Messages can include text, fenced code,
and structured links. Drag files, repos, peers, sessions, and state links into
the composer to attach them.

In service mode, chat messages are persisted as JSON files under the active
config root or workspace `.grip-lab/chat/` path, depending on how the service is
started.

### Settings

Settings currently controls theme and UI scale.

## Collaboration Workflows

### Inspect Another Workspace

1. Start GripLab with the hub:

   ```bash
   python scripts/start_griplab.py --with-hub
   ```

2. Add a collaborator in the Collaborators view or with:

   ```bash
   python scripts/add_collaborator.py \
     --name "Alice" \
     --ssh-address "alice@example.com:22" \
     --location "~/work/project"
   ```

3. Watch the collaborator's presence and health in the Collaborators view.
4. Select the collaborator in Workspace, Files, Diff, or Sessions.

### Run A Command Across Repositories

1. Open Sessions.
2. Select the target collaborator.
3. Click **Run a command**.
4. Select one or more repos.
5. Enter a program and arguments, such as:

   ```bash
   uv run pytest -q
   ```

6. Run it and watch per-repo output.

The command runner executes a program argv, not an arbitrary shell line. Use an
explicit shell command only when shell behavior is required.

### Share Context In Chat

1. Drag a file, changed file, diff line, peer, repo, or session into the chat
   composer.
2. Add a message.
3. Send it.
4. Another user can click the link to open the referenced view.

### Compare Two Workspaces

1. Open Diff.
2. Pick a file from the file picker.
3. Set the left endpoint to one collaborator/ref.
4. Set the right endpoint to another collaborator/ref.
5. Drag any important line into chat for discussion.

## VM Manager

The VM manager is available through the `griplab-vm` entry point:

```bash
griplab-vm --help
```

During prototype work it can also be run directly:

```bash
PYTHONPATH=services/griplab_service/src python -m griplab_service.vm_manger.griplab_vm --help
```

Project VM config is expected at:

```text
vm_manage/glvm.toml
```

Local VM state is not committed. Use `--state-file` to point at a local state
file when experimenting.

Useful commands:

```bash
griplab-vm providers
griplab-vm doctor
griplab-vm aliases
griplab-vm profiles
griplab-vm image list
griplab-vm list
```

The current VM manager is a proof of concept, not the main GripLab runtime. Its
purpose is to explore repeatable project machines and eventually let users
initialize a project workspace on a VM and run build commands there.

## Persistence And Files

GripLab separates committed project files from local runtime state.

Committed project files include source code, docs, tests, and optional
project-relative VM config such as `vm_manage/glvm.toml`.

Local runtime state includes:

- `$GRIPLAB_HOME/client.json`
- `$GRIPLAB_HOME/hub.json`
- `$GRIPLAB_HOME/collaborators.json`
- `$GRIPLAB_HOME/runtime.json`
- `.grip-lab/sessions/`
- `.grip-lab/chat/`
- local VM manager state selected by `--state-file` or the user config default.

Do not commit machine-specific absolute paths, local config roots, private key
paths, logs, session output, or generated runtime files.

## Verification Commands

Frontend checks:

```bash
npm run build
npm run lint
npm test
npm run test:unit
```

Python service checks:

```bash
uv run \
  --with pytest \
  --with-editable services/filedelta \
  --with-editable services/diffstream \
  --with-editable services/griplab_service \
  pytest services/griplab_service/tests -q
```

Run package test directories separately when needed because some Python test
files share names.

## Current Limitations

- Security and permission gates are still early. Treat connected collaborators
  as trusted.
- The hub is currently a local service, not yet a hosted control plane with a
  durable backed-up database.
- Collaborator identity, workspace identity, and command-capable machine
  identity are not fully separated yet.
- VM management is a proof of concept and should be treated as experimental.
- Collaborator lists are flat today; future versions need grouping, tags, and
  saved views.
