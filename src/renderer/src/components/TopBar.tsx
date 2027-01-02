import type { ReactNode } from 'react'
import type { AuthState, UpdateState } from '@shared/types'
import { describeUpdate, updateChip } from '@core/updates.mts'
import { Button } from './ui'

export type View = 'vods' | 'archive' | 'publish' | 'queue' | 'settings'

interface TopBarProps {
  view: View
  onChangeView: (view: View) => void
  auth: AuthState
  activeJobs: number
  activePublishes: number
  activeArchives: number
  update: UpdateState
  onDownloadUpdate: () => void
  onInstallUpdate: () => void
  onConnect: () => void
  onOpenSettings: () => void
}

export function TopBar(props: TopBarProps): ReactNode {
  const { auth, view } = props
  const connected = auth.status === 'connected'
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">▶</span>
        <span className="brand-text">
          Stream VOD <strong>Manager</strong>
        </span>
      </div>

      <nav className="tabs">
        <button type="button" data-view="vods" className={`tab ${view === 'vods' ? 'is-active' : ''}`} onClick={() => props.onChangeView('vods')}>
          Broadcasts
        </button>
        <button type="button" data-view="publish" className={`tab ${view === 'publish' ? 'is-active' : ''}`} onClick={() => props.onChangeView('publish')}>
          Publish
          {props.activePublishes > 0 ? <span className="tab-badge">{props.activePublishes}</span> : null}
        </button>
        <button type="button" data-view="archive" className={`tab ${view === 'archive' ? 'is-active' : ''}`} onClick={() => props.onChangeView('archive')}>
          Archive
          {props.activeArchives > 0 ? <span className="tab-badge">{props.activeArchives}</span> : null}
        </button>
        <button type="button" data-view="queue" className={`tab ${view === 'queue' ? 'is-active' : ''}`} onClick={() => props.onChangeView('queue')}>
          Queue
          {props.activeJobs > 0 ? <span className="tab-badge">{props.activeJobs}</span> : null}
        </button>
        <button type="button" data-view="settings" className={`tab ${view === 'settings' ? 'is-active' : ''}`} onClick={() => props.onChangeView('settings')}>
          Settings
        </button>
      </nav>

      <div className="topbar-right">
        <UpdateChip update={props.update} onDownload={props.onDownloadUpdate} onInstall={props.onInstallUpdate} />
        {connected && auth.user ? (
          <button type="button" className="account-chip" onClick={props.onOpenSettings} title="Twitch account">
            {auth.user.profileImageUrl ? (
              <img className="avatar" src={auth.user.profileImageUrl} alt="" />
            ) : (
              <span className="avatar avatar-fallback">{(auth.user.displayName || auth.user.login).slice(0, 1).toUpperCase()}</span>
            )}
            <span className="account-chip-name">{auth.user.displayName || auth.user.login}</span>
            <span className="dot-indicator ok" />
          </button>
        ) : (
          <Button variant="primary" size="sm" onClick={props.onConnect}>
            {auth.status === 'expired' ? 'Reconnect Twitch' : 'Connect Twitch'}
          </Button>
        )}
      </div>
    </header>
  )
}

/** Shows only when there is something to do: update found, downloading, or ready to install. */
function UpdateChip(props: { update: UpdateState; onDownload: () => void; onInstall: () => void }): ReactNode {
  const { update } = props
  const label = updateChip(update)
  if (!label) return null
  const busy = update.status === 'downloading' || update.status === 'checking'
  const percent = Math.min(100, Math.max(0, Math.round(update.percent ?? 0)))
  return (
    <button
      type="button"
      className={`update-chip is-${update.status}`}
      title={describeUpdate(update)}
      disabled={busy}
      onClick={() => (update.status === 'downloaded' ? props.onInstall() : props.onDownload())}
    >
      {update.status === 'downloading' ? <span className="update-chip-fill" style={{ width: `${percent}%` }} /> : null}
      <span className="update-chip-text">{label}</span>
    </button>
  )
}
