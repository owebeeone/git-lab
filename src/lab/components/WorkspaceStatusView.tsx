import { useGrip } from '@owebeeone/grip-react';
import {
  SELECTED_PEER_ID,
  PEERS,
  CURRENT_VIEW_TAP,
  DIFF_LEFT, DIFF_LEFT_TAP,
  DIFF_RIGHT, DIFF_RIGHT_TAP,
  FILE_IGNORE_ENABLED,
  FILE_IGNORE_PATTERNS,
  WORKSPACE_LAYOUT,
  WORKSPACE_LAYOUT_TAP,
  WORKSPACE_MENU,
  WORKSPACE_MENU_TAP,
  WORKSPACE_REPOS,
  WORKSPACE_DEP_EDGES,
} from '../grips';
import {
  buildChangedFileTree,
  fileKey,
  sortFileTreeNodes,
  treeStatusForChange,
  type FileTreeNode,
} from '../fileTree';
import type { ChangedFile, FileChangeKind, Peer, RepoStatus } from '../types';
import { dragProps, fileLink } from '../dnd';
import { useEditor } from '../useEditor';
import { filterRepoStatuses } from '../ignoreFilter';
import PeerSelect from './PeerSelect';
import WorkspaceGraphView from './WorkspaceGraphView';
import { Icon } from './icons';

const CHANGE_BADGE: Record<FileChangeKind, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  untracked: '?',
  renamed: 'R',
  ignored: 'I',
};
const FLAT_CHANGED_FILE_LIMIT = 8;

function changeSummary(files: ChangedFile[]): string {
  const untracked = files.filter((f) => f.change === 'untracked').length;
  const ignored = files.filter((f) => f.change === 'ignored').length;
  const dirty = files.length - untracked - ignored;
  const parts = [`${files.length} changed`];
  if (dirty > 0) parts.push(`${dirty} dirty`);
  if (untracked > 0) parts.push(`${untracked} untracked`);
  if (ignored > 0) parts.push(`${ignored} ignored`);
  return parts.join(' · ');
}

function ChangedFileButton({
  file,
  repoPath,
  peer,
  onOpen,
}: {
  file: ChangedFile;
  repoPath: string;
  peer?: Peer;
  onOpen: (key: string) => void;
}) {
  const status = treeStatusForChange(file.change);
  return (
    <button
      className={`file-link status-${status}`}
      title="Click to open · drag to chat"
      {...dragProps(fileLink(repoPath, file.path, peer))}
      onClick={() => onOpen(fileKey(repoPath, file.path))}
    >
      <span className={`chg ${file.change}`}>{CHANGE_BADGE[file.change]}</span>
      <span className="file-path">{file.path}</span>
    </button>
  );
}

function ChangedTreeNode({
  node,
  depth,
  repoPath,
  peer,
  onOpen,
}: {
  node: FileTreeNode;
  depth: number;
  repoPath: string;
  peer?: Peer;
  onOpen: (key: string) => void;
}) {
  const indent = 8 + depth * 14;
  if (node.kind === 'file' && node.path) {
    return (
      <button
        key={node.fullPath}
        className={`changed-tree-row file status-${node.gitStatus}`}
        style={{ paddingLeft: indent }}
        title={`${node.gitStatus} · ${node.path}`}
        {...dragProps(fileLink(repoPath, node.path, peer))}
        onClick={() => onOpen(fileKey(repoPath, node.path!))}
      >
        <Icon name="file" size={13} />
        <span className={`tree-status-dot ${node.gitStatus}`} />
        <span className="file-path">{node.name}</span>
      </button>
    );
  }
  return (
    <div key={node.fullPath || node.name}>
      <div
        className={`changed-tree-row dir status-${node.gitStatus}`}
        style={{ paddingLeft: indent }}
        title={`${node.gitStatus} · ${node.fullPath || node.name}`}
      >
        <Icon name="folder" size={13} />
        <span className={`tree-status-dot ${node.gitStatus}`} />
        <span className="file-path">{node.name}</span>
      </div>
      {sortFileTreeNodes(node.children.values()).map((child) => (
        <ChangedTreeNode
          key={child.fullPath}
          node={child}
          depth={depth + 1}
          repoPath={repoPath}
          peer={peer}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

function ChangedFilesPanel({
  repo,
  peer,
  onOpen,
}: {
  repo: RepoStatus;
  peer?: Peer;
  onOpen: (key: string) => void;
}) {
  if (repo.changedFiles.length === 0) return null;
  if (repo.changedFiles.length <= FLAT_CHANGED_FILE_LIMIT) {
    return (
      <ul className="changed-files flat">
        {repo.changedFiles.map((file) => (
          <li key={`${file.change}:${file.path}`}>
            <ChangedFileButton
              file={file}
              repoPath={repo.path}
              peer={peer}
              onOpen={onOpen}
            />
          </li>
        ))}
      </ul>
    );
  }
  const tree = buildChangedFileTree(repo);
  return (
    <div className="changed-files-panel">
      <div className="changed-files-summary">{changeSummary(repo.changedFiles)}</div>
      <div className="changed-tree-scroll">
        {sortFileTreeNodes(tree.children.values()).map((node) => (
          <ChangedTreeNode
            key={node.fullPath}
            node={node}
            depth={0}
            repoPath={repo.path}
            peer={peer}
            onOpen={onOpen}
          />
        ))}
      </div>
    </div>
  );
}

function RepoCard({ repo, peer }: { repo: RepoStatus; peer?: Peer }) {
  const repoKey = repo.path || 'root';
  const openMenu = useGrip(WORKSPACE_MENU) ?? null;
  const menuTap = useGrip(WORKSPACE_MENU_TAP);
  const menuOpen = openMenu === repoKey;
  const setMenuOpen = (v: boolean) => menuTap?.set(v ? repoKey : null);
  const viewTap = useGrip(CURRENT_VIEW_TAP);
  const left = useGrip(DIFF_LEFT) ?? DIFF_LEFT.defaultValue!;
  const leftTap = useGrip(DIFF_LEFT_TAP);
  const right = useGrip(DIFF_RIGHT) ?? DIFF_RIGHT.defaultValue!;
  const rightTap = useGrip(DIFF_RIGHT_TAP);
  const { openInFiles } = useEditor();
  const openDiff = () => {
    if (peer?.id) {
      leftTap?.set({ ...left, peerId: peer.id });
      rightTap?.set({ ...right, peerId: peer.id });
    }
    viewTap?.set('diff');
    setMenuOpen(false);
  };

  return (
    <div className="repo-card">
      <div className="repo-head">
        <div className="repo-title">
          <strong>{repo.name}</strong>
          {repo.path && <span className="repo-path">{repo.path}</span>}
        </div>
        <div className="repo-tools">
          <button className="ghost" onClick={() => setMenuOpen(!menuOpen)}>⋯</button>
          {menuOpen && (
            <div className="menu" onMouseLeave={() => setMenuOpen(false)}>
              <button onClick={() => { viewTap?.set('file'); setMenuOpen(false); }}>View files</button>
              <button onClick={openDiff}>Diff vs peer</button>
              <button onClick={() => setMenuOpen(false)}>Run command…</button>
            </div>
          )}
        </div>
      </div>
      <div className="repo-meta">
        <span className="branch">⎇ {repo.branch}</span>
        <span className="sha">{repo.head}</span>
        {repo.ahead > 0 && <span className="ahead">↑{repo.ahead}</span>}
        {repo.behind > 0 && <span className="behind">↓{repo.behind}</span>}
        <span className={`state ${repo.dirty ? 'dirty' : 'clean'}`}>
          {repo.dirty ? 'dirty' : 'clean'}
        </span>
      </div>
      <ChangedFilesPanel repo={repo} peer={peer} onOpen={openInFiles} />
    </div>
  );
}

export default function WorkspaceStatusView() {
  const peerId = useGrip(SELECTED_PEER_ID) ?? '';
  const peers = useGrip(PEERS) ?? [];
  const peer = peers.find((p) => p.id === peerId);
  const rawRepos = useGrip(WORKSPACE_REPOS) ?? [];
  const ignoreEnabled = useGrip(FILE_IGNORE_ENABLED) ?? true;
  const ignorePatterns = useGrip(FILE_IGNORE_PATTERNS) ?? [];
  const repos = filterRepoStatuses(rawRepos, ignorePatterns, ignoreEnabled);
  useGrip(WORKSPACE_DEP_EDGES);
  const layout = useGrip(WORKSPACE_LAYOUT) ?? 'tiles';
  const layoutTap = useGrip(WORKSPACE_LAYOUT_TAP);

  return (
    <section className="view">
      <div className="view-head-row">
        {layout === 'tiles' ? <PeerSelect /> : <span />}
        <div className="segmented">
          <button className={layout === 'tiles' ? 'active' : ''} onClick={() => layoutTap?.set('tiles')}>Tiles</button>
          <button className={layout === 'graph' ? 'active' : ''} onClick={() => layoutTap?.set('graph')}>Graph</button>
        </div>
      </div>
      {layout === 'graph' ? (
        <WorkspaceGraphView repos={repos} peer={peer} />
      ) : (
        <div className="repo-grid">
          {repos.map((r) => <RepoCard key={r.path || 'root'} repo={r} peer={peer} />)}
        </div>
      )}
    </section>
  );
}
