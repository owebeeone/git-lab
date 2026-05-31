import { GripInput, useGrip } from '@owebeeone/grip-react';
import {
  PEERS, PEERS_TAP, ONBOARDING_FORM, ONBOARDING_FORM_TAP,
  COLLAB_EDIT, COLLAB_EDIT_TAP, AVATAR_EDIT, AVATAR_EDIT_TAP,
  PEER_HEALTH_DIALOG, PEER_HEALTH_DIALOG_TAP,
  PEER_AVATARS, PEER_AVATARS_TAP,
} from '../grips';
import type { Avatar as PeerAvatar, CollabEdit, OnboardingForm, OsKind, Peer, ProbeResult, ShellKind } from '../types';
import { STOCK_AVATARS, LETTER_COLORS, avatarForPeer } from '../avatars';
import { LAB_SERVICE_MODE } from '../dataMode';
import {
  getServicePeerHealth,
  peerIdForCollaborator,
  removeServiceCollaborator,
  retryServicePeerBootstrap,
  upsertServiceCollaborator,
} from '../serviceClient/collaborators';
import type { PeerHealth } from '../serviceClient/protocol.ts';
import { probeServicePeer } from '../serviceClient/probe';
import Avatar from './Avatar';

const DEFAULT_PORT = 3141; // signature port (π) — uncommon, memorable
const EMPTY_FORM: OnboardingForm = { name: '', ssh: '', location: '', conn: { status: 'idle' } };

const OS_LABEL: Record<OsKind, string> = {
  macos: 'macOS', linux: 'Linux', windows: 'Windows',
};

// Mock probe. In the real client this connects to the peer and inspects the
// remote OS + available shells. Here we approximate from the ssh host.
function probe(sshAddress: string): ProbeResult {
  const host = sshAddress.toLowerCase();
  let os: OsKind = 'linux';
  if (/win|windows|msys/.test(host)) os = 'windows';
  else if (/mac|darwin|local/.test(host)) os = 'macos';
  const shells: ShellKind[] = os === 'windows' ? ['powershell'] : os === 'macos' ? ['zsh', 'bash'] : ['bash'];
  return { os, shells, online: true };
}

export default function OnboardingView() {
  const peers = useGrip(PEERS) ?? [];
  const peersTap = useGrip(PEERS_TAP);
  const form = useGrip(ONBOARDING_FORM) ?? EMPTY_FORM;
  const formTap = useGrip(ONBOARDING_FORM_TAP);
  const setForm = (patch: Partial<OnboardingForm>) => formTap?.set({ ...form, ...patch });

  const edit = useGrip(COLLAB_EDIT) ?? null;
  const editTap = useGrip(COLLAB_EDIT_TAP);
  const avatarEdit = useGrip(AVATAR_EDIT) ?? null;
  const avatarEditTap = useGrip(AVATAR_EDIT_TAP);
  const avatarPeer = peers.find((p) => p.id === avatarEdit);
  const avatarOverrides = useGrip(PEER_AVATARS) ?? {};
  const avatarOverridesTap = useGrip(PEER_AVATARS_TAP);
  const selectedAvatar = avatarForPeer(avatarPeer, avatarOverrides);
  const healthDialog = useGrip(PEER_HEALTH_DIALOG) ?? null;
  const healthDialogTap = useGrip(PEER_HEALTH_DIALOG_TAP);

  const setPeerAvatar = (id: string, avatar: PeerAvatar | null) => {
    avatarOverridesTap?.set({ ...avatarOverrides, [id]: avatar });
    peersTap?.set(peers.map((p) => (p.id === id ? { ...p, avatar: avatar ?? undefined } : p)));
  };

  // Connect/probe the connection string (synchronous in the mock).
  const connect = (address: string) => {
    if (!address.trim()) { setForm({ conn: { status: 'idle' } }); return; }
    if (LAB_SERVICE_MODE) {
      setForm({ conn: { status: 'connecting' } });
      void probeServicePeer({ sshAddress: address, location: form.location || '.' })
        .then((r) => {
          if (r.ok) setForm({ conn: { status: 'connected', os: r.os, shells: r.shells } });
          else setForm({ conn: { status: 'error', error: r.error ?? 'probe failed' } });
        })
        .catch((error: unknown) => {
          setForm({ conn: { status: 'error', error: error instanceof Error ? error.message : String(error) } });
        });
      return;
    }
    const r = probe(address);
    setForm({ conn: { status: 'connected', os: r.os, shells: r.shells } });
  };

  const add = () => {
    if (!form.name.trim() || !form.ssh.trim() || !form.location.trim()) return;
    if (LAB_SERVICE_MODE) {
      void upsertServiceCollaborator({
        peerId: peerIdForCollaborator(form.name, form.ssh, form.location, peers),
        name: form.name.trim(),
        sshAddress: form.ssh.trim(),
        location: form.location.trim(),
      })
        .then(() => formTap?.set(EMPTY_FORM))
        .catch((error: unknown) => {
          setForm({ conn: { status: 'error', error: error instanceof Error ? error.message : String(error) } });
        });
      return;
    }
    const connected = form.conn.status === 'connected';
    const peer: Peer = {
      id: `${form.name.trim().toLowerCase().replace(/\s+/g, '-')}-${peers.length}`,
      name: form.name.trim(),
      sshAddress: form.ssh.trim(),
      location: form.location.trim(),
      os: connected ? form.conn.os ?? null : null,
      shells: connected ? form.conn.shells ?? [] : [],
      online: connected,
      isSelf: false,
    };
    peersTap?.set([...peers, peer]);
    formTap?.set(EMPTY_FORM);
  };

  const remove = (id: string) => {
    if (LAB_SERVICE_MODE) {
      void removeServiceCollaborator(id).catch((error: unknown) => {
        healthDialogTap?.set({
          peerId: id,
          title: 'Remove collaborator failed',
          text: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    peersTap?.set(peers.filter((p) => p.id !== id));
  };

  const check = (id: string) => {
    const target = peers.find((p) => p.id === id);
    if (!target) return;
    if (LAB_SERVICE_MODE) {
      void getServicePeerHealth(id)
        .then((health) => {
          healthDialogTap?.set({
            peerId: id,
            title: `${target.name} health`,
            text: formatHealth(health),
          });
        })
        .catch((error: unknown) => {
          healthDialogTap?.set({
            peerId: id,
            title: `${target.name} health`,
            text: error instanceof Error ? error.message : String(error),
          });
        });
      return;
    }
    const r = probe(target.sshAddress);
    peersTap?.set(peers.map((p) => (p.id === id ? { ...p, os: r.os, shells: r.shells, online: r.online } : p)));
  };

  const retryBootstrap = (id: string) => {
    const target = peers.find((p) => p.id === id);
    if (!target || !LAB_SERVICE_MODE) return;
    healthDialogTap?.set({
      peerId: id,
      title: `${target.name} health`,
      text: [
        `peerId: ${id}`,
        'status: starting',
        'summary: Bootstrap retry requested',
        `updatedAt: ${new Date().toISOString()}`,
        '',
        'checks:',
        '- bootstrap pending Bootstrap retry requested',
      ].join('\n'),
    });
    void retryServicePeerBootstrap(id)
      .then((health) => {
        healthDialogTap?.set({
          peerId: id,
          title: `${target.name} health`,
          text: formatHealth(health),
        });
      })
      .catch((error: unknown) => {
        healthDialogTap?.set({
          peerId: id,
          title: `${target.name} health`,
          text: error instanceof Error ? error.message : String(error),
        });
      });
  };

  // Inline-editable cell: click to edit, commit on blur/Enter.
  const cell = (p: Peer, field: CollabEdit['field'], mono = false) => {
    const editing = edit?.peerId === p.id && edit?.field === field;
    if (editing) {
      return (
        <GripInput
          grip={PEERS}
          tapGrip={PEERS_TAP}
          autoFocus
          className={`cell-input${mono ? ' mono' : ''}`}
          format={(value) => value?.find((peer) => peer.id === p.id)?.[field] ?? p[field] ?? ''}
          parse={(value) => peers.map((peer) => (peer.id === p.id ? { ...peer, [field]: value } : peer))}
          warnOnMissingHandle={false}
          onBlur={() => editTap?.set(null)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') editTap?.set(null); }}
        />
      );
    }
    return (
      <span className={`cell-edit${mono ? ' mono' : ''}`} title="Click to edit" onClick={() => editTap?.set({ peerId: p.id, field })}>
        {p[field] || <span className="muted">—</span>}
      </span>
    );
  };

  return (
    <section className="view">
      <table className="peer-table">
        <thead>
          <tr>
            <th></th><th>Name</th><th>ssh address</th><th>Location</th>
            <th>OS</th><th>Shells</th><th>Status</th><th></th>
          </tr>
        </thead>
        <tbody>
          {peers.map((p) => (
            <tr key={p.id}>
              <td>
                <button className="avatar-btn" onClick={() => avatarEditTap?.set(p.id)} title="Edit avatar">
                  <Avatar peer={p} size={26} />
                </button>
              </td>
              <td>{cell(p, 'name')}{p.isSelf ? <span className="muted"> (you)</span> : null}</td>
              <td>{cell(p, 'sshAddress', true)}</td>
              <td>{cell(p, 'location', true)}</td>
              <td>{p.os ? OS_LABEL[p.os] : <span className="muted">unknown</span>}</td>
              <td>{p.shells.length ? p.shells.join(', ') : <span className="muted">—</span>}</td>
              <td title={p.summary ?? ''}>
                <span className={`dot ${p.online ? 'on' : 'off'}`} />{p.status ?? (p.online ? 'online' : 'offline')}
              </td>
              <td className="row-actions">
                {!p.isSelf && <button className="ghost" onClick={() => check(p.id)}>{LAB_SERVICE_MODE ? 'health' : 'check'}</button>}
                {!p.isSelf && <button className="ghost" onClick={() => remove(p.id)}>remove</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {avatarPeer && (
        <div className="modal-backdrop" onClick={() => avatarEditTap?.set(null)}>
          <div className="modal avatar-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>Avatar — {avatarPeer.name}</strong>
              <button className="ghost" onClick={() => avatarEditTap?.set(null)} title="Close">×</button>
            </div>
            <div className="modal-body">
              <div className="avatar-preview">
                <Avatar peer={avatarPeer} size={56} />
              </div>
              <div className="field-label">Images</div>
              <div className="avatar-grid">
                {STOCK_AVATARS.map((s) => {
                  const sel = selectedAvatar?.kind === 'stock' && selectedAvatar.id === s.id;
                  return (
                    <button
                      key={s.id}
                      className={`avatar-pick${sel ? ' sel' : ''}`}
                      style={{ background: s.bg }}
                      title={s.id}
                      onClick={() => setPeerAvatar(avatarPeer.id, { kind: 'stock', id: s.id })}
                    >
                      {s.emoji}
                    </button>
                  );
                })}
              </div>
              <div className="field-label">Letter color</div>
              <div className="color-row">
                {LETTER_COLORS.map((c) => {
                  const sel = selectedAvatar?.kind === 'letter' && selectedAvatar.color === c;
                  return (
                    <button
                      key={c}
                      className={`color-swatch${sel ? ' sel' : ''}`}
                      style={{ background: c }}
                      title={c}
                      onClick={() => setPeerAvatar(avatarPeer.id, { kind: 'letter', color: c })}
                    />
                  );
                })}
              </div>
            </div>
            <div className="modal-foot">
              <button className="ghost" onClick={() => setPeerAvatar(avatarPeer.id, null)}>Use default</button>
              <button className="primary" onClick={() => avatarEditTap?.set(null)}>Done</button>
            </div>
          </div>
        </div>
      )}

      {healthDialog && (
        <div className="modal-backdrop" onClick={() => healthDialogTap?.set(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>{healthDialog.title}</strong>
              <button className="ghost" onClick={() => healthDialogTap?.set(null)} title="Close">×</button>
            </div>
            <div className="modal-body">
              <textarea className="health-text" readOnly value={healthDialog.text} />
            </div>
            <div className="modal-foot">
              <button className="ghost" onClick={() => void navigator.clipboard?.writeText(healthDialog.text)}>Copy</button>
              {LAB_SERVICE_MODE && (
                <button className="ghost" onClick={() => retryBootstrap(healthDialog.peerId)}>Try again</button>
              )}
              <button className="primary" onClick={() => healthDialogTap?.set(null)}>Done</button>
            </div>
          </div>
        </div>
      )}

      <div className="add-peer">
        <h3>Add collaborator</h3>
        <div className="form-row">
          <GripInput
            grip={ONBOARDING_FORM}
            tapGrip={ONBOARDING_FORM_TAP}
            placeholder="Name"
            format={(v) => v?.name ?? ''}
            parse={(name) => ({ ...form, name })}
          />
          <GripInput
            grip={ONBOARDING_FORM}
            tapGrip={ONBOARDING_FORM_TAP}
            placeholder={`user@host:${DEFAULT_PORT}`}
            format={(v) => v?.ssh ?? ''}
            parse={(ssh) => ({ ...form, ssh, conn: { status: 'idle' as const } })}
            onBlur={(e) => connect(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') connect(e.currentTarget.value); }}
          />
          <GripInput
            grip={ONBOARDING_FORM}
            tapGrip={ONBOARDING_FORM_TAP}
            className="loc-input"
            placeholder="remote workspace root (e.g. ~/work/project)"
            format={(v) => v?.location ?? ''}
            parse={(location) => ({ ...form, location })}
          />
          <button className="primary" onClick={add}>Add</button>
        </div>

        <div className="conn-status">
          {form.conn.status === 'idle' && (
            <span className="muted">Enter a connection string to check the peer.</span>
          )}
          {form.conn.status === 'connecting' && <span className="muted">checking peer…</span>}
          {form.conn.status === 'error' && <><span className="dot off" />{form.conn.error ?? 'probe failed'}</>}
          {form.conn.status === 'connected' && form.conn.os && (
            <>
              <span className="dot on" />connected — <strong>{OS_LABEL[form.conn.os]}</strong>
              <span className="muted"> · shells: {(form.conn.shells ?? []).join(', ')}</span>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function formatHealth(health: PeerHealth): string {
  return [
    `peerId: ${health.peerId}`,
    `status: ${health.status}`,
    `summary: ${health.summary}`,
    `updatedAt: ${new Date(health.updatedAt).toISOString()}`,
    '',
    'checks:',
    ...health.checks.map(formatHealthCheck),
  ].join('\n');
}

function formatHealthCheck(item: PeerHealth['checks'][number]): string {
  const summary = item.summary.trim();
  const redundant = summary === `${item.id} found`
    || summary === `${item.id} ok`
    || summary === item.status
    || summary.length === 0;
  return redundant
    ? `- ${item.id} ${item.status}`
    : `- ${item.id} ${item.status} ${summary}`;
}
