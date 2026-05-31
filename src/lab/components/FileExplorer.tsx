import { useGrip } from '@owebeeone/grip-react';
import {
  EXPLORER_COLLAPSED, EXPLORER_COLLAPSED_TAP,
  EXPLORER_OPEN, EXPLORER_OPEN_TAP,
  EXPLORER_WIDTH, EXPLORER_WIDTH_TAP,
  EXPLORER_DRAG, EXPLORER_DRAG_TAP,
  SELECTED_PEER_ID,
  FILE_IGNORE_ENABLED,
  FILE_IGNORE_PATTERNS,
  WORKSPACE_REPOS,
  WORKSPACE_TREE,
  WORKSPACE_TREE_STATUS,
} from '../grips';
import type { Peer } from '../types';
import { dragProps, fileLink } from '../dnd';
import { buildFileTree, fileKey, sortFileTreeNodes, type FileTreeNode } from '../fileTree';
import { filterRepoStatuses, filterWorkspaceEntries } from '../ignoreFilter';
import { Icon } from './icons';

const MIN_W = 160;
const MAX_W = 480;

export default function FileExplorer({
  activeKey, onOpen, peer,
}: {
  activeKey: string | null | undefined;
  onOpen: (key: string) => void;
  peer?: Peer;
}) {
  const selectedPeerId = useGrip(SELECTED_PEER_ID) ?? '';
  const treeStatus = useGrip(WORKSPACE_TREE_STATUS) ?? { peerId: '', status: 'idle' as const, error: null };
  const rawTree = useGrip(WORKSPACE_TREE) ?? [];
  const rawRepos = useGrip(WORKSPACE_REPOS) ?? [];
  const ignoreEnabled = useGrip(FILE_IGNORE_ENABLED) ?? true;
  const ignorePatterns = useGrip(FILE_IGNORE_PATTERNS) ?? [];
  const filteredTree = filterWorkspaceEntries(rawTree, ignorePatterns, ignoreEnabled);
  const repos = filterRepoStatuses(rawRepos, ignorePatterns, ignoreEnabled);
  const statusMatchesPeer = treeStatus.peerId === selectedPeerId;
  const initialSnapshotReady = treeStatus.status === 'idle' && rawTree.length > 0;
  const treeReadyForPeer = (statusMatchesPeer && treeStatus.status === 'ready') || initialSnapshotReady;
  const loadingTree = statusMatchesPeer && treeStatus.status === 'loading';
  const treeError = statusMatchesPeer && treeStatus.status === 'error';
  const tree = buildFileTree(treeReadyForPeer ? filteredTree : [], repos);
  const collapsedToggleList = useGrip(EXPLORER_COLLAPSED) ?? [];
  const collapsedTap = useGrip(EXPLORER_COLLAPSED_TAP);
  const collapsedToggles = new Set(collapsedToggleList);

  const open = useGrip(EXPLORER_OPEN) ?? true;
  const openTap = useGrip(EXPLORER_OPEN_TAP);
  const width = useGrip(EXPLORER_WIDTH) ?? 240;
  const widthTap = useGrip(EXPLORER_WIDTH_TAP);
  const drag = useGrip(EXPLORER_DRAG) ?? null;
  const dragTap = useGrip(EXPLORER_DRAG_TAP);

  const toggle = (id: string) => {
    collapsedTap?.set(
      collapsedToggles.has(id)
        ? collapsedToggleList.filter((x) => x !== id)
        : [...collapsedToggleList, id],
    );
  };

  const defaultOpen = (node: FileTreeNode, depth: number) => depth === 0 && node.name === 'root';

  const isNodeOpen = (node: FileTreeNode, depth: number, id: string) => {
    const openByDefault = defaultOpen(node, depth);
    return collapsedToggles.has(id) ? !openByDefault : openByDefault;
  };

  const renderNode = (node: FileTreeNode, depth: number, idPath: string) => {
    const id = node.fullPath || idPath;
    if (node.kind === 'file') {
      const key = fileKey(node.repoPath, node.path!);
      return (
        <button
          key={id}
          className={`tree-row file status-${node.gitStatus}${activeKey === key ? ' active' : ''}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          title={`${node.gitStatus} · click to open · drag to chat`}
          {...dragProps(fileLink(node.repoPath, node.path!, peer))}
          onClick={() => onOpen(key)}
        >
          <Icon name="file" size={14} />
          <span className={`tree-status-dot ${node.gitStatus}`} />
          <span>{node.name}</span>
        </button>
      );
    }
    const isOpen = isNodeOpen(node, depth, id);
    const kids = sortFileTreeNodes(node.children.values());
    return (
      <div key={id}>
        <button
          className={`tree-row dir status-${node.gitStatus}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => toggle(id)}
          title={node.gitStatus}
        >
          <span className={`tree-caret${isOpen ? ' open' : ''}`}><Icon name="chevron" size={12} /></span>
          <Icon name="folder" size={14} />
          <span className={`tree-status-dot ${node.gitStatus}`} />
          <span>{node.name}</span>
        </button>
        {isOpen && kids.map((k) => renderNode(k, depth + 1, `${idPath}/${k.name}`))}
      </div>
    );
  };

  const rootNodes = tree.children.size > 0 ? [tree] : [];
  const peerName = peer?.name ?? selectedPeerId;

  if (!open) {
    return (
      <button className="explorer-collapsed-tab" onClick={() => openTap?.set(true)} title="Show explorer">
        ‹ Explorer
      </button>
    );
  }

  return (
    <>
      {drag && (
        <div
          className="drag-overlay col"
          onMouseMove={(e) => widthTap?.set(Math.max(MIN_W, Math.min(MAX_W, drag.startSize + (e.clientX - drag.start))))}
          onMouseUp={() => dragTap?.set(null)}
        />
      )}
      <aside className="explorer" style={{ width }}>
        <div className="explorer-head">
          <span>Explorer</span>
          <span className={`explorer-state ${treeError ? 'error' : loadingTree ? 'loading' : treeReadyForPeer ? 'ready' : 'idle'}`}>
            {treeError ? 'Error' : loadingTree ? `Loading ${peerName}` : treeReadyForPeer ? `${filteredTree.length} files` : 'Waiting'}
          </span>
          <button className="ghost explorer-collapse" onClick={() => openTap?.set(false)} title="Hide explorer">‹</button>
        </div>
        <div className="explorer-tree">
          {loadingTree && (
            <div className="tree-loading">
              <span className="mini-spinner" />
              <span>Loading file tree for {peerName}…</span>
            </div>
          )}
          {treeError && (
            <div className="tree-loading error">
              <span>{treeStatus.error ?? 'File tree failed to load.'}</span>
            </div>
          )}
          {!loadingTree && !treeError && !treeReadyForPeer && (
            <div className="tree-loading muted">
              <span>Waiting for file tree…</span>
            </div>
          )}
          {treeReadyForPeer && rootNodes.length === 0 && (
            <div className="tree-loading muted">
              <span>No files found.</span>
            </div>
          )}
          {rootNodes.map((r) => renderNode(r, 0, r.name))}
        </div>
      </aside>
      <div className="explorer-resizer" onMouseDown={(e) => dragTap?.set({ start: e.clientX, startSize: width })} title="Drag to resize" />
    </>
  );
}
