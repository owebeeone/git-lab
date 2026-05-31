# GripLab Vision

This note is a working vision document for the next shape of GripLab. It
incorporates the current collaboration system, the VM manager proof of concept,
and the need for a more durable hosted hub.

## Product Direction

GripLab should become a collaboration control plane for software work across
many machines.

The desired experience:

- choose a project;
- see the humans, agents, workspaces, workstations, and VMs attached to it;
- inspect status and diffs across those workspaces;
- run commands only on targets that are allowed to execute commands;
- point-click initialize a project workspace on a VM;
- run builds and tests inside that VM;
- keep all command sessions, chat, references, and audit trails durable through
  a backed-up hub.

## Current Shape

Today the implementation has three related but separate pieces.

**GripLab app**

The React app gives users Workspace, Files, Diff, Sessions, Collaborators,
Settings, and Chat surfaces. It can run in mock mode, direct local-service mode,
or hub route mode.

**Local client and hub**

The Python local client serves one workspace. It owns workspace scanning, file
streams, command execution, terminal sessions, chat, and session logs. The hub
accepts peer registration, publishes presence, stores hub chat, routes requests,
routes subscriptions, and starts to own SSH bootstrap.

**VM manager**

The `griplab-vm` proof of concept explores managed project machines. It is not
yet integrated into the app as a first-class point-click workflow, and it still
needs a clear remote-host story. Its direction is useful: provider-neutral
machine records, profiles, local state, providers such as OrbStack, Lima, WSL2,
native-host, Multipass, and QEMU, and commands such as `create`, `exec`,
`info`, and `destroy`.

## Core Model Change

The current mental model mostly treats each workspace as a collaborator. That
works for early UI demos, but it will not hold.

GripLab needs to separate these concepts:

| Concept | Meaning |
| --- | --- |
| User | A human identity. |
| Agent | An AI or automation identity. |
| Collaborator | A participant in a project. Can be a user, agent, or service identity. |
| Machine | A physical host, VM, WSL distro, native host, or provider-managed machine. |
| Workstation | A machine endpoint allowed to execute commands. |
| Workspace | A project checkout served by a local client on a machine. |
| Command target | A workspace plus an execution capability and permission policy. |
| Project | A grouping of repos, workspaces, collaborators, machines, sessions, and chat. |
| Hub | The durable control plane and router. |

This distinction matters because some collaborators should not be command
targets. A human may participate in chat and review, while a workstation accepts
commands. A VM may be command-capable but not a human collaborator. An agent may
request commands but still need a destination permission gate.

## Command Capability

Command execution should become an explicit capability, not an assumption.

A target should advertise capabilities such as:

- `inspect.workspace`
- `read.files`
- `stream.diff`
- `run.command`
- `open.terminal`
- `manage.vm`
- `accept.agent`

Only workstations, managed VMs, and explicitly configured native hosts should
normally expose `run.command` or `open.terminal`.

The destination machine owns the permission gate. The hub can route requests and
store audit logs, but the target must enforce whether a command can run. Gate
forms can include:

- always deny;
- ask each time;
- allow trusted users;
- allow trusted agents for selected repos;
- allow only specific command profiles;
- allow only inside a managed VM.

## VM Workflow

The VM manager should become a first-class project workspace initializer for
local and remote machine hosts.

Target user flow:

1. Open a project in GripLab.
2. Click **New VM workspace**.
3. Choose a machine host, profile, provider, size, branch, and build recipe.
4. GripLab creates or reuses a VM/base through `griplab-vm` on that host.
5. GripLab clones or mounts the project workspace.
6. The local client starts inside the VM and registers with the hub.
7. The new VM appears as a command-capable workspace.
8. Builds, tests, and agents run inside that VM.

The first useful version does not need perfect provider coverage. It should
prove one smooth path, then add providers behind the same model.

Candidate provider priorities:

- macOS: OrbStack or Lima.
- Windows: WSL2 for low-friction Linux workspaces; Multipass for stronger VM
  isolation.
- Raspberry Pi Linux: native-host first, QEMU/KVM later when practical.
- Linux workstation: Lima, Multipass, then QEMU.

## Hosted Hub

The hub needs to move from local proof of concept to hosted durable service.

The hosted hub should provide:

- durable project registry;
- collaborator, machine, workspace, and VM records;
- presence and heartbeat history;
- command/session metadata;
- chat and reference index;
- route authorization and permission policy;
- audit trail for command requests, approvals, starts, stops, and results;
- backup and restore;
- local cache/sync for offline tolerance.

Use a real database for hub state. PostgreSQL is the obvious first candidate
unless there is a strong reason to choose otherwise. Large command output and
artifacts can remain file/object-storage backed, with metadata in the database.

The hosted hub should not require inbound access to every collaborator machine.
Local clients should connect out to the hub or through explicit SSH tunnels.

## Grouping And Tags

A flat list of VMs or collaborators will not scale.

GripLab should support tags and saved views across machines, workspaces, users,
agents, and sessions.

Useful tag dimensions:

- project;
- owner;
- host class: `mac`, `linux`, `windows`, `wsl`, `rpi`;
- provider: `orbstack`, `lima`, `wsl2`, `native-host`, `multipass`, `qemu`;
- role: `developer`, `reviewer`, `builder`, `agent-runner`, `test-target`;
- trust level;
- command capability;
- architecture;
- branch;
- status: `online`, `offline`, `bootstrapping`, `dirty`, `stale`;
- cost/lifetime: `persistent`, `ephemeral`, `spot`, `keepalive`;
- environment: `dev`, `ci`, `release`, `audit`.

Saved views could include:

- all workstations for a project;
- all VMs running a branch;
- all command-capable targets;
- all dirty workspaces;
- all machines owned by one user;
- all agent workspaces.

## Data Model Sketch

Initial hosted data model:

- `projects`
- `users`
- `agents`
- `collaborators`
- `machines`
- `workspaces`
- `workspace_repos`
- `vm_profiles`
- `vm_instances`
- `capabilities`
- `permission_policies`
- `permission_decisions`
- `sessions`
- `session_targets`
- `chat_messages`
- `chat_links`
- `tags`
- `taggings`
- `audit_events`

The important constraint is that command targets should be derived from
workspace plus machine capability plus permission policy. They should not be
implied by a collaborator row.

## Architecture Direction

The durable hub should be the source of truth for project collaboration data.
Local config can still bootstrap development mode, hold secrets, and cache
state, but it should not be the only database for collaboration records.

Proposed service boundaries:

- **Hosted hub:** database, auth, routing, permission policy, audit, chat index,
  workspace/machine registry.
- **Local client:** workspace scanner, file server, command runner, terminal
  host, permission enforcement.
- **VM manager service:** provider adapter layer for creating, starting,
  stopping, inspecting, and executing inside managed machines.
- **Browser UI:** GRIP-based control surface over hub and local-client streams.

## Roadmap

### Phase 1: Model Cleanup

- Separate collaborator, machine, workspace, and command target in protocol and
  UI.
- Show command capability explicitly.
- Disable command buttons for non-command-capable collaborators.
- Record why a target is not commandable.

### Phase 2: Tags And Saved Views

- Add tags to collaborators, machines, workspaces, and VM records.
- Replace flat collaborator/VM lists with grouped views.
- Add filters for commandable, online, project, provider, branch, and owner.

### Phase 3: VM Workspace Flow

- Expose `griplab-vm` profiles in the UI.
- Create a VM workspace from a project profile.
- Start a local client inside the VM.
- Register the VM workspace with the hub.
- Run build/test sessions inside the VM.

### Phase 4: Hosted Hub

- Move hub state to a real database.
- Add backup/restore.
- Add project registry and durable route identity.
- Store chat, session metadata, command audit, and permission decisions.

### Phase 5: Permission Gates

- Implement destination-owned command gates.
- Support persistent allow/deny policies.
- Add approval UI.
- Ensure agents can request commands without bypassing workstation policy.

## Open Questions

- Should a workspace have exactly one active local client, or can several
  service instances represent the same checkout?
- Is a "collaborator" always a project participant, or should the UI switch to
  "participants" for humans/agents and "targets" for machines/workspaces?
- What is the minimum hosted-hub deployment: single-user cloud VM, local NAS,
  or managed service?
- Which session data belongs in the database, and which belongs in file/object
  storage?
- How should VM lifecycle be represented in chat and audit logs?
- What is the default permission policy for an AI agent targeting a human
  workstation?
- Should command policies be attached to the user, machine, workspace, project,
  or all four?
- Are tags enough, or do projects need hierarchical groups as well?
- Should VM profiles be committed per repo, stored in the hub, or both?

## Near-Term Brainstorming Prompts

- Define the exact difference between collaborator, participant, workspace, and
  command target in UI language.
- Design the first command-gate prompt and persistent setting.
- Pick the first point-click VM workflow and one provider to make excellent.
- Decide what the hosted hub must back up on day one.
- Sketch the list/group/tag UI before adding more VM records.
