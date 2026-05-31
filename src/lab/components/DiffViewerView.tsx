import { createAtomValueTap, useGrip, useKeyedChildContext, type GripContext } from '@owebeeone/grip-react';
import {
  PEERS,
  SELECTED_FILE, SELECTED_FILE_TAP,
  DIFF_LEFT, DIFF_LEFT_TAP,
  DIFF_RIGHT, DIFF_RIGHT_TAP,
  DIFF_WINDOW, DIFF_WINDOW_TAP,
  DIFF_FILE_PICKER_OPEN, DIFF_FILE_PICKER_OPEN_TAP,
  DIFF_FILE_PICKER_COLLAPSED, DIFF_FILE_PICKER_COLLAPSED_TAP,
  ACTIVE_FILE, ACTIVE_FILE_TAP,
  FOCUS_LINE, FOCUS_LINE_TAP,
  FILE_IGNORE_ENABLED, FILE_IGNORE_PATTERNS,
  WORKSPACE_TREE,
  WORKSPACE_REPOS,
} from '../grips';
import { DIFF_DIAGNOSTICS, DIFF_HUNKS, DIFF_STREAM_STATUS } from '../grips.service';
import type { DiffEndpoint, FileRef, Peer } from '../types';
import { dragProps, fileLink, diffLineLink } from '../dnd';
import {
  buildFileTree,
  fileKey,
  sortFileTreeNodes,
  splitFileKey,
  type FileTreeNode,
} from '../fileTree';
import { filterRepoStatuses, filterWorkspaceEntries } from '../ignoreFilter';
import Avatar from './Avatar';
import { Icon } from './icons';

const DEFAULT_DIFF_WINDOW = { lineStart: 0, lineEnd: 400 };

function initDiffContext(ctx: GripContext, activeFile = '') {
  ctx.registerTap(createAtomValueTap(ACTIVE_FILE, { initial: activeFile, handleGrip: ACTIVE_FILE_TAP }));
  ctx.registerTap(createAtomValueTap(DIFF_WINDOW, { initial: DEFAULT_DIFF_WINDOW, handleGrip: DIFF_WINDOW_TAP }));
}

function collectFiles(node: FileTreeNode): FileTreeNode[] {
  if (node.kind === 'file') return [node];
  return sortFileTreeNodes(node.children.values()).flatMap((child) => collectFiles(child));
}

function EndpointPicker({
  label, endpoint, onChange, peers,
}: {
  label: string;
  endpoint: DiffEndpoint;
  onChange: (e: DiffEndpoint) => void;
  peers: Peer[];
}) {
  return (
    <div className="endpoint-picker">
      <span className="ep-label">{label}</span>
      <Avatar peer={peers.find((p) => p.id === endpoint.peerId)} size={18} />
      <select value={endpoint.peerId} onChange={(e) => onChange({ ...endpoint, peerId: e.target.value })}>
        {peers.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isSelf ? ' (you)' : ''}</option>)}
      </select>
      <select value={endpoint.ref} onChange={(e) => onChange({ ...endpoint, ref: e.target.value as FileRef })}>
        <option value="working">working</option>
        <option value="head">HEAD</option>
      </select>
    </div>
  );
}

export default function DiffViewerView() {
  const peers = useGrip(PEERS) ?? [];
  const selected = useGrip(SELECTED_FILE);
  const selectTap = useGrip(SELECTED_FILE_TAP);
  const left = useGrip(DIFF_LEFT) ?? DIFF_LEFT.defaultValue!;
  const leftTap = useGrip(DIFF_LEFT_TAP);
  const right = useGrip(DIFF_RIGHT) ?? DIFF_RIGHT.defaultValue!;
  const rightTap = useGrip(DIFF_RIGHT_TAP);
  const rawTree = useGrip(WORKSPACE_TREE) ?? [];
  const rawRepos = useGrip(WORKSPACE_REPOS) ?? [];
  const ignoreEnabled = useGrip(FILE_IGNORE_ENABLED) ?? true;
  const ignorePatterns = useGrip(FILE_IGNORE_PATTERNS) ?? [];
  const tree = filterWorkspaceEntries(rawTree, ignorePatterns, ignoreEnabled);
  const repos = filterRepoStatuses(rawRepos, ignorePatterns, ignoreEnabled);
  const pickerOpen = useGrip(DIFF_FILE_PICKER_OPEN) ?? false;
  const pickerOpenTap = useGrip(DIFF_FILE_PICKER_OPEN_TAP);
  const collapsedList = useGrip(DIFF_FILE_PICKER_COLLAPSED) ?? [];
  const collapsedTap = useGrip(DIFF_FILE_PICKER_COLLAPSED_TAP);

  const focusLine = useGrip(FOCUS_LINE) ?? null;
  const focusLineTap = useGrip(FOCUS_LINE_TAP);

  const fileTree = buildFileTree(tree, repos);
  const collapsed = new Set(collapsedList);
  const fileNodes = collectFiles(fileTree);
  const activeFile = selected ?? '';
  const activeNode = fileNodes.find((node) => fileKey(node.repoPath, node.path!) === activeFile);
  const activeLabel = activeNode
    ? `${activeNode.repoPath || 'root'}/${activeNode.path}`
    : activeFile
      ? activeFile.replace('::', '/')
      : 'Select a file';
  const file = splitFileKey(activeFile);
  const ctx = useKeyedChildContext('diff:main', {
    init: (child) => initDiffContext(child, activeFile),
  });
  const activeFileTap = useGrip(ACTIVE_FILE_TAP, ctx);

  const hunks = useGrip(DIFF_HUNKS, ctx) ?? [];
  const diagnostics = useGrip(DIFF_DIAGNOSTICS, ctx) ?? [];
  const streamStatus = useGrip(DIFF_STREAM_STATUS, ctx) ?? { status: 'idle', error: null };
  const rows = hunks.flatMap((hunk) => hunk.lines);
  const leftPeer = peers.find((p) => p.id === left.peerId);
  const togglePickerNode = (id: string) => {
    collapsedTap?.set(
      collapsed.has(id)
        ? collapsedList.filter((x) => x !== id)
        : [...collapsedList, id],
    );
  };
  const selectFile = (key: string) => {
    activeFileTap?.set(key);
    selectTap?.set(key);
    pickerOpenTap?.set(false);
  };

  const renderPickerNode = (node: FileTreeNode, depth: number, idPath: string) => {
    const id = node.fullPath || idPath;
    if (node.kind === 'file') {
      const key = fileKey(node.repoPath, node.path!);
      return (
        <button
          key={id}
          className={`tree-row file status-${node.gitStatus}${activeFile === key ? ' active' : ''}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          title={`${node.gitStatus} · ${node.repoPath || 'root'}/${node.path}`}
          onClick={() => selectFile(key)}
        >
          <Icon name="file" size={14} />
          <span className={`tree-status-dot ${node.gitStatus}`} />
          <span>{node.name}</span>
        </button>
      );
    }
    const openByDefault = depth === 0 && node.name === 'root';
    const isOpen = collapsed.has(id) ? !openByDefault : openByDefault;
    return (
      <div key={id}>
        <button
          className={`tree-row dir status-${node.gitStatus}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => togglePickerNode(id)}
          title={node.gitStatus}
        >
          <span className={`tree-caret${isOpen ? ' open' : ''}`}><Icon name="chevron" size={12} /></span>
          <Icon name="folder" size={14} />
          <span className={`tree-status-dot ${node.gitStatus}`} />
          <span>{node.name}</span>
        </button>
        {isOpen && sortFileTreeNodes(node.children.values()).map((child) => renderPickerNode(child, depth + 1, `${idPath}/${child.name}`))}
      </div>
    );
  };

  // Scroll the focused row into view when it mounts (ref callback, no effects).
  const scrollFocus = (el: HTMLDivElement | null) => {
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    focusLineTap?.set(null);
  };

  return (
    <section className="view">
      <div className="diff-controls">
        <div className="diff-file-picker">
          <button
            className={`file-picker-button status-${activeNode?.gitStatus ?? 'clean'}`}
            onClick={() => pickerOpenTap?.set(!pickerOpen)}
            title={activeFile ? activeLabel : `${fileNodes.length} files`}
          >
            <Icon name="file" size={14} />
            <span className="file-picker-label">{activeLabel}</span>
            <span className="file-picker-count">{fileNodes.length}</span>
            <Icon name="chevron" size={12} />
          </button>
          {pickerOpen && (
            <>
              <button className="diff-picker-scrim" aria-label="Close file picker" onClick={() => pickerOpenTap?.set(false)} />
              <div className="diff-file-popover">
                <div className="diff-file-popover-head">
                  <span>Files</span>
                  <span>{fileNodes.length}</span>
                </div>
                <div className="diff-file-tree">
                  {fileNodes.length === 0 ? (
                    <div className="tree-loading muted">No files found.</div>
                  ) : (
                    renderPickerNode(fileTree, 0, fileTree.name)
                  )}
                </div>
              </div>
            </>
          )}
        </div>
        {/* Dragging a <select> is awkward, so this chip is the drag source. */}
        <span
          className="ref-chip"
          title="Drag to chat"
          {...dragProps(fileLink(file.repoPath, file.path, leftPeer))}
        >
          ⠿ share
        </span>
        <EndpointPicker label="Left" endpoint={left} onChange={(e) => leftTap?.set(e)} peers={peers} />
        <EndpointPicker label="Right" endpoint={right} onChange={(e) => rightTap?.set(e)} peers={peers} />
      </div>

      <div className="diff-table">
        {!activeFile && (
          <div className="diag-strip info">
            Select a file to start a diff stream.
          </div>
        )}
        {activeFile && streamStatus.status === 'idle' && (
          <div className="diag-strip info">
            Waiting for diff stream…
          </div>
        )}
        {activeFile && streamStatus.status === 'loading' && (
          <div className="diag-strip info">
            Loading diff stream…
          </div>
        )}
        {streamStatus.status === 'error' && <div className="diag-strip">{streamStatus.error}</div>}
        {diagnostics.map((diagnostic) => (
          <div className="diag-strip" key={`${diagnostic.code}:${diagnostic.endpoint ?? 'both'}`}>
            <strong>{diagnostic.code}</strong>
            <span>{diagnostic.message}</span>
          </div>
        ))}
        {activeFile && streamStatus.status === 'ready' && diagnostics.length === 0 && rows.length === 0 && (
          <div className="diag-strip info">
            No differences in the selected window.
          </div>
        )}
        {rows.map((r, i) => {
          const isFocus = focusLine != null && (r.leftNo === focusLine || r.rightNo === focusLine);
          return (
            <div
              className={`diff-row ${r.kind}${isFocus ? ' focus' : ''}`}
              key={isFocus ? `focus-${focusLine}` : i}
              ref={isFocus ? scrollFocus : undefined}
            >
              <span
                className={`diff-no${r.leftNo != null ? ' line-handle' : ''}`}
                title={r.leftNo != null ? 'Drag this line to chat' : undefined}
                {...(r.leftNo != null ? dragProps(diffLineLink(file.repoPath, file.path, left, right, r.leftNo)) : {})}
              >
                {r.leftNo ?? ''}
              </span>
              <span className="diff-cell left">{r.left ?? ''}</span>
              <span
                className={`diff-no${r.rightNo != null ? ' line-handle' : ''}`}
                title={r.rightNo != null ? 'Drag this line to chat' : undefined}
                {...(r.rightNo != null ? dragProps(diffLineLink(file.repoPath, file.path, left, right, r.rightNo)) : {})}
              >
                {r.rightNo ?? ''}
              </span>
              <span className="diff-cell right">{r.right ?? ''}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
