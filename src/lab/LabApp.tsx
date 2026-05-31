import { useGrip } from '@owebeeone/grip-react';
import type { MouseEvent } from 'react';
import {
  CURRENT_VIEW, CURRENT_VIEW_TAP,
  DIFF_LEFT, DIFF_LEFT_TAP,
  DIFF_RIGHT, DIFF_RIGHT_TAP,
  SELECTED_PEER_ID,
  THEME,
  UI_SCALE,
} from './grips';
import { SERVICE_CONNECTION } from './grips.service';
import { LAB_SERVICE_MODE } from './dataMode';
import type { ViewId } from './types';
import OnboardingView from './components/OnboardingView';
import WorkspaceStatusView from './components/WorkspaceStatusView';
import FileViewerView from './components/FileViewerView';
import DiffViewerView from './components/DiffViewerView';
import SessionsView from './components/SessionsView';
import SettingsView from './components/SettingsView';
import ChatPanel from './components/ChatPanel';
import { Icon } from './components/icons';
import { restartHub, restartLocalClient } from './serviceClient/admin';
import './lab.css';

// Chat is a persistent right-hand panel (see ChatPanel), not a nav view.
const TABS: { id: ViewId; label: string; icon: string }[] = [
  { id: 'status', label: 'Workspace', icon: 'workspace' },
  { id: 'file', label: 'Files', icon: 'files' },
  { id: 'diff', label: 'Diff', icon: 'diff' },
  { id: 'sessions', label: 'Sessions', icon: 'terminal' },
  { id: 'onboarding', label: 'Collaborators', icon: 'collaborators' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

function closeServiceMenu(event: MouseEvent<HTMLButtonElement>) {
  event.currentTarget.closest('details')?.removeAttribute('open');
}

export default function LabApp() {
  const view = useGrip(CURRENT_VIEW);
  const viewTap = useGrip(CURRENT_VIEW_TAP);
  const theme = useGrip(THEME) ?? 'dark';
  const uiScale = useGrip(UI_SCALE) ?? 'standard';
  const service = useGrip(SERVICE_CONNECTION);
  const selectedPeerId = useGrip(SELECTED_PEER_ID) ?? '';
  const left = useGrip(DIFF_LEFT) ?? DIFF_LEFT.defaultValue!;
  const leftTap = useGrip(DIFF_LEFT_TAP);
  const right = useGrip(DIFF_RIGHT) ?? DIFF_RIGHT.defaultValue!;
  const rightTap = useGrip(DIFF_RIGHT_TAP);

  const setView = (id: ViewId) => {
    if (id === 'diff' && view !== 'diff' && selectedPeerId) {
      leftTap?.set({ ...left, peerId: selectedPeerId });
      rightTap?.set({ ...right, peerId: selectedPeerId });
    }
    viewTap?.set(id);
  };

  return (
    <div className="lab-root" data-theme={theme} data-ui-scale={uiScale}>
      <header className="lab-tabbar">
        <div className="lab-brand">grip-lab</div>
        <nav className="lab-tabs">
          {TABS.map((t) => (
            <button
              key={t.id}
              className={`lab-tab${view === t.id ? ' active' : ''}`}
              onClick={() => setView(t.id)}
              title={t.label}
            >
              <Icon name={t.icon} />
              <span>{t.label}</span>
            </button>
          ))}
        </nav>
        {LAB_SERVICE_MODE && (
          <details className="service-menu">
            <summary className={`service-chip ${service?.status ?? 'disconnected'}`} title={service?.error ?? service?.url ?? ''}>
              <span className="service-dot" />
              <span>{service?.status ?? 'disconnected'}</span>
            </summary>
            <div className="menu service-menu-panel">
              <button onClick={(event) => { closeServiceMenu(event); void restartHub(); }}>Restart hub</button>
              <button onClick={(event) => { closeServiceMenu(event); void restartLocalClient(); }}>Restart client</button>
            </div>
          </details>
        )}
      </header>
      <div className="lab-body">
        <main className="lab-main">
          {view === 'status' && <WorkspaceStatusView />}
          {view === 'file' && <FileViewerView />}
          {view === 'diff' && <DiffViewerView />}
          {view === 'sessions' && <SessionsView />}
          {view === 'onboarding' && <OnboardingView />}
          {view === 'settings' && <SettingsView />}
        </main>
        <ChatPanel />
      </div>
    </div>
  );
}
