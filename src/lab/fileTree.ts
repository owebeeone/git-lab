import type { FileChangeKind, RepoStatus, WorkspaceTreeEntry } from './types';

export type TreeGitStatus = 'clean' | 'dirty' | 'untracked' | 'ignored';

export interface FileTreeNode {
  name: string;
  kind: 'dir' | 'file';
  repoPath: string;
  fullPath: string;
  path?: string;
  gitStatus: TreeGitStatus;
  children: Map<string, FileTreeNode>;
}

export function buildFileTree(entries: WorkspaceTreeEntry[], repos: RepoStatus[]): FileTreeNode {
  const statusMap = buildStatusMap(repos);
  const root: FileTreeNode = {
    name: 'root',
    kind: 'dir',
    repoPath: '',
    fullPath: '',
    gitStatus: 'clean',
    children: new Map(),
  };
  for (const { repoPath, path, kind } of entries) {
    if (kind !== 'file') continue;
    const fullPath = joinPath(repoPath, path);
    const segs = fullPath.split('/').filter(Boolean);
    let cur = root;
    segs.forEach((seg, i) => {
      const isFile = i === segs.length - 1;
      let child = cur.children.get(seg);
      const childFullPath = joinPath(cur.fullPath, seg);
      if (!child) {
        child = {
          name: seg,
          kind: isFile ? 'file' : 'dir',
          repoPath: isFile ? repoPath : '',
          fullPath: childFullPath,
          path: isFile ? path : undefined,
          gitStatus: 'clean',
          children: new Map(),
        };
        cur.children.set(seg, child);
      }
      if (isFile) {
        child.repoPath = repoPath;
        child.path = path;
        child.gitStatus = statusForChange(
          statusMap.get(statusKey(repoPath, path))
            ?? statusMap.get(statusKey('', fullPath)),
        );
      }
      cur = child;
    });
  }
  applyDeletedStatuses(root, repos);
  updateFolderStatuses(root);
  return root;
}

export function buildChangedFileTree(repo: RepoStatus): FileTreeNode {
  const root: FileTreeNode = {
    name: repo.name,
    kind: 'dir',
    repoPath: repo.path,
    fullPath: '',
    gitStatus: 'clean',
    children: new Map(),
  };
  for (const file of repo.changedFiles) {
    const path = file.path.replace(/\/+$/, '');
    if (!path) continue;
    const segs = path.split('/').filter(Boolean);
    let cur = root;
    segs.forEach((seg, i) => {
      const isLeaf = i === segs.length - 1;
      const isDir = isLeaf && file.path.endsWith('/');
      let child = cur.children.get(seg);
      const childFullPath = joinPath(cur.fullPath, seg);
      if (!child) {
        child = {
          name: seg,
          kind: isLeaf && !isDir ? 'file' : 'dir',
          repoPath: repo.path,
          fullPath: childFullPath,
          path: isLeaf && !isDir ? file.path : undefined,
          gitStatus: 'clean',
          children: new Map(),
        };
        cur.children.set(seg, child);
      }
      if (isLeaf) {
        child.kind = isDir ? 'dir' : 'file';
        child.repoPath = repo.path;
        child.path = isDir ? undefined : file.path;
        child.gitStatus = treeStatusForChange(file.change);
      }
      cur = child;
    });
  }
  updateFolderStatuses(root);
  return root;
}

export function sortFileTreeNodes(nodes: Iterable<FileTreeNode>): FileTreeNode[] {
  return [...nodes].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function fileKey(repoPath: string, path: string): string {
  return `${repoPath}::${path}`;
}

export function splitFileKey(key: string): { repoPath: string; path: string } {
  const idx = key.indexOf('::');
  if (idx < 0) return { repoPath: '', path: key };
  return { repoPath: key.slice(0, idx), path: key.slice(idx + 2) };
}

export function statusKey(repoPath: string, path: string): string {
  return `${repoPath}::${path}`;
}

export function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join('/');
}

export function treeStatusForChange(change: FileChangeKind | undefined): TreeGitStatus {
  return statusForChange(change);
}

function buildStatusMap(repos: RepoStatus[]): Map<string, FileChangeKind> {
  const map = new Map<string, FileChangeKind>();
  for (const repo of repos) {
    for (const file of repo.changedFiles) {
      const fullPath = joinPath(repo.path, file.path);
      map.set(statusKey(repo.path, file.path), file.change);
      map.set(statusKey('', fullPath), file.change);
    }
  }
  return map;
}

function applyDeletedStatuses(root: FileTreeNode, repos: RepoStatus[]) {
  for (const repo of repos) {
    for (const file of repo.changedFiles) {
      if (file.change !== 'deleted') continue;
      const fullPath = joinPath(repo.path, file.path);
      const dirPath = fullPath.split('/').slice(0, -1);
      let cur = root;
      for (const seg of dirPath) {
        const next = cur.children.get(seg);
        if (!next) break;
        cur = next;
        cur.gitStatus = mergeStatus(cur.gitStatus, 'dirty');
      }
    }
  }
}

function updateFolderStatuses(node: FileTreeNode): TreeGitStatus {
  if (node.kind === 'file') return node.gitStatus;
  let status = node.gitStatus;
  for (const child of node.children.values()) {
    status = mergeStatus(status, updateFolderStatuses(child));
  }
  node.gitStatus = status;
  return status;
}

function statusForChange(change: FileChangeKind | undefined): TreeGitStatus {
  if (change === 'untracked') return 'untracked';
  if (change === 'ignored') return 'ignored';
  if (change) return 'dirty';
  return 'clean';
}

function mergeStatus(a: TreeGitStatus, b: TreeGitStatus): TreeGitStatus {
  return statusRank(b) > statusRank(a) ? b : a;
}

function statusRank(status: TreeGitStatus): number {
  if (status === 'untracked') return 3;
  if (status === 'dirty') return 2;
  if (status === 'ignored') return 1;
  return 0;
}
