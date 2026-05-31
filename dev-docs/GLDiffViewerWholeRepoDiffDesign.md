# GL Diff Viewer Whole-Repo Difference Design

## Purpose

The diff viewer needs a fast whole-repo file index so a user can tell which
files differ before opening a file diff. The same index should work for:

- one collaborator comparing `HEAD` to `working`;
- two collaborators comparing `HEAD` to `HEAD`;
- two collaborators comparing either side's working tree;
- file picker colors in the Diff view;
- later repo-wide diff summaries.

The design should lean on git where git already has the right answer, and only
fall back to direct file checksums when a file is outside the tracked object
graph or has working-tree content that must be compared.

## Current Baseline

The file explorer already has per-peer workspace streams:

- `workspace.status.subscribe` publishes repo status and changed files.
- `tree.subscribe` publishes tree entries.
- `diff.open` opens a structured diff stream for a single file.

The Diff view currently picks a single file from a flat file list. It does not
have a repo-wide manifest that can answer "is this path the same on the left and
right endpoints?"

## Endpoint Model

A diff endpoint is:

```ts
interface DiffEndpoint {
  peerId: string;
  ref: "head" | "working";
}
```

A whole-repo file comparison is always between two endpoints:

```ts
interface DiffIndexRequest {
  left: DiffEndpoint;
  right: DiffEndpoint;
  repoPath?: string | null;
}
```

`repoPath` is optional. If omitted, the service returns all known repos under the
workspace.

## Manifest Model

Each peer can publish a cheap manifest for a selected endpoint:

```ts
type ManifestRef = "head" | "working";
type ChecksumKind = "git-object" | "git-hash-object" | "blake2b-128" | "none";
type ManifestFileStatus =
  | "same"
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"
  | "ignored"
  | "missing"
  | "error";

interface RepoFileDigest {
  repoPath: string;
  path: string;
  kind: "file" | "symlink" | "submodule" | "missing";
  status: ManifestFileStatus;
  size: number | null;
  mtimeMs: number | null;
  gitObjectId: string | null;
  checksum: string | null;
  checksumKind: ChecksumKind;
  error?: string | null;
}

interface RepoDigestManifest {
  peerId: string;
  ref: ManifestRef;
  repoPath: string;
  repoHead: string | null;
  objectFormat: "sha1" | "sha256" | "unknown";
  generatedAt: number;
  version: string;
  truncated: boolean;
  files: RepoFileDigest[];
  errors: string[];
}
```

For `HEAD`, the manifest should prefer git object ids and avoid reading file
contents. For `working`, the manifest should reuse git status first and compute
content ids only for files that are relevant to comparisons.

## Git Strategy

### HEAD Manifest

Use git object metadata:

- `git rev-parse --show-object-format` to record object format.
- `git rev-parse HEAD` for repo head.
- `git ls-tree -r -z --full-tree HEAD` to enumerate tracked paths and blob ids.

The blob id is the checksum for tracked files at `HEAD`.

### Working Manifest

Use git status as the first pass:

- `git status --porcelain=v1 -z --ignored=matching` for tracked changes,
  untracked files, deleted files, renamed files, and ignored files.
- `git ls-files -z -s` for tracked working tree paths and index object ids.
- `git ls-files -z --others --exclude-standard` for untracked files when a
  faster explicit untracked pass is useful.

For clean tracked files, the `HEAD` blob id is good enough when the status says
the file is clean. For modified, added, untracked, or ignored files, compute a
content checksum only when the file is likely to be shown or compared:

- prefer `git hash-object --path <path> <path>` for files inside the worktree so
  git attributes and filters are applied consistently;
- fall back to Python `hashlib.blake2b(digest_size=16)` for non-git paths,
  ignored files that git refuses to hash, or service hardening paths where a
  direct filesystem checksum is simpler.

Deleted files are represented as `kind: "missing"` and have no checksum.

### Large Files

The manifest has a size cap per file checksum. Files over the cap should still
appear in the manifest but may use:

```ts
checksumKind: "none";
checksum: null;
status: "modified" | "untracked" | "ignored" | "error";
```

The diff picker can still color these files by git status. Whole-repo equality is
reported as unknown until a direct file diff is opened or a background checksum
job completes.

## Cross-Collaborator Comparison

The hub should not read remote files directly. It requests manifests from each
endpoint peer, then joins them by:

```ts
repoPath + "\0" + path
```

The joined index is:

```ts
type DiffFileCompareState =
  | "same"
  | "different"
  | "left-only"
  | "right-only"
  | "unknown"
  | "error";

interface DiffFileIndexEntry {
  repoPath: string;
  path: string;
  left: RepoFileDigest | null;
  right: RepoFileDigest | null;
  state: DiffFileCompareState;
  displayStatus:
    | "clean"
    | "different"
    | "dirty"
    | "untracked"
    | "ignored"
    | "error";
}

interface DiffFileIndex {
  left: DiffEndpoint;
  right: DiffEndpoint;
  generatedAt: number;
  version: string;
  entries: DiffFileIndexEntry[];
  errors: string[];
}
```

Comparison rules:

- If both sides are missing, omit the path.
- If one side is missing, mark `left-only` or `right-only`.
- If both sides have checksums and they match, mark `same`.
- If both sides have checksums and they differ, mark `different`.
- If either side has no checksum, mark `unknown`.
- If either side reports an error, mark `error`.

Git blob ids may be compared directly even when object formats differ only when
the checksum kind and object format match. If they do not match, ask the peer for
a `git-hash-object` checksum or fall back to `blake2b-128`.

## UI Color Semantics

The Diff picker should use one compact color vocabulary:

- normal text: clean or same;
- cyan/blue: content differs across the selected endpoints;
- amber: dirty tracked working-tree content;
- red: untracked or one-sided file;
- blue: ignored;
- red/error styling: manifest or checksum error.

When more than one state applies, use this precedence:

```text
error > untracked/one-sided > dirty > different > ignored > clean
```

This lets git status remain visible while still showing cross-collaborator
differences when both sides are otherwise clean.

## Protocol Additions

### Request: `repo.manifest.get`

Returns one manifest snapshot for a peer endpoint.

```json
{
  "method": "repo.manifest.get",
  "params": {
    "peerId": "weftpi",
    "ref": "working",
    "repoPath": "grip-lab"
  }
}
```

### Stream: `repo.manifest.subscribe`

Streams an initial manifest and changed manifests when git status or tree
watchers detect relevant changes. The stream should debounce filesystem events
and coalesce rapid edits.

### Request: `diff.index.get`

Hub-level request that joins two peer manifests and returns `DiffFileIndex`.

### Stream: `diff.index.subscribe`

Hub-level stream for the current left/right endpoints. This is the preferred UI
source for the Diff picker.

## Service Layout

Suggested modules:

```text
services/griplab_service/src/griplab_service/local_client/git_manifest.py
services/griplab_service/src/griplab_service/local_client/manifest_cache.py
services/griplab_service/src/griplab_service/hub/diff_index.py
services/griplab_service/tests/test_git_manifest.py
services/griplab_service/tests/test_diff_index.py
```

The local client owns manifest generation and caching. The hub owns cross-peer
joining.

## Caching

Local manifest cache key:

```text
peerId/ref/repoPath/head/statusVersion/treeVersion
```

The local client should invalidate:

- immediately on git status stream changes;
- immediately on tree watcher create/delete/rename events;
- lazily on file modify events, with debounce;
- when the diff endpoint changes from `HEAD` to `working`.

The hub should cache joined indexes by:

```text
leftPeer/leftRef/rightPeer/rightRef/repoPath/leftManifestVersion/rightManifestVersion
```

## Background Checksum Policy

The first implementation should be fast and bounded:

- calculate git blob ids for `HEAD`;
- calculate working checksums only for changed, untracked, ignored, or opened
  files;
- return `unknown` for large files or uncached clean working files when needed;
- schedule background checksum jobs only after the initial picker is usable.

This keeps the picker responsive and avoids making collaborator switches wait on
full workspace hashing.

## Tests

Python service tests:

- clean repo: `HEAD` and `working` manifests match;
- modified tracked file: working checksum differs from `HEAD`;
- added tracked file;
- deleted tracked file;
- untracked file;
- ignored file;
- renamed file from git porcelain;
- large file over cap returns `checksumKind: "none"`;
- manifest cache invalidates on simulated tree/status version changes;
- cross-peer join reports `same`, `different`, left-only, right-only, unknown,
  and error.

TypeScript UI tests:

- picker state reducer maps manifest entries to explorer tree nodes;
- color precedence is stable;
- selected file remains selected when a manifest update arrives;
- endpoint changes request a new index without clearing the current picker until
  the replacement arrives.

Integration tests:

- two fixture peers with the same repo show no blue/cyan files;
- edit one collaborator's file and observe the picker turning that path
  different;
- delete one collaborator's file and observe one-sided red;
- ignored file appears blue when included by policy;
- opening a highlighted file starts the normal `diff.open` stream.

## Roll-Build Steps

1. Add local git manifest generation for `HEAD` and `working`, with unit tests.
2. Add manifest cache and invalidation from existing tree/status streams.
3. Add hub-side `diff.index.get` join logic and tests.
4. Add `diff.index.subscribe`, coalescing repeated manifest updates.
5. Wire Diff picker to `diff.index.subscribe` and keep existing tree/status
   coloring as a fallback.
6. Add background checksum jobs for large or unknown working files if the v1
   picker needs more precision.

## Open Decisions

- Exact file checksum cap for working files.
- Whether ignored files are included by default or only after the user enables an
  "include ignored" picker option.
- Whether renamed files should be displayed as a pair operation in the picker or
  as one deleted path plus one added path.
- Whether clean working files need eager checksums when comparing two unrelated
  worktrees with the same paths but no shared git history.
