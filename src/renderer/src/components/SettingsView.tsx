import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { AccountState, AuthState, ConnectStart, Settings, SocialPlatform, ToolStatus, UpdateState } from '@shared/types'
import type { Bootstrap } from '@shared/api'
import { describeUpdate } from '@core/updates.mts'
import { api } from '../api'
import { dateTime } from '../format'
import { Button, Field, Pill, Section, Spinner, Toggle } from './ui'
import { SettingsPublish } from './SettingsPublish'

interface SettingsViewProps {
  settings: Settings
  auth: AuthState
  tools: ToolStatus | null
  toolsBusy: boolean
  appVersion: string
  paths: Bootstrap['paths']
  isMock: boolean
  update: UpdateState
  onCheckUpdate: () => Promise<void>
  onDownloadUpdate: () => Promise<void>
  onInstallUpdate: () => Promise<void>
  onDismissUpdate: () => Promise<void>
  onSave: (patch: Partial<Settings>) => Promise<void>
  onInstallTools: () => Promise<void>
  onPickTool: (kind: 'ytdlp' | 'ffmpeg') => Promise<void>
  onPickFolder: () => Promise<void>
  onPickArchiveFolder: () => Promise<void>
  onConnect: () => void
  onDisconnect: () => void
  accounts: AccountState[]
  onSaveCredentials: (platform: SocialPlatform, input: { clientId: string; clientSecret?: string }) => Promise<void>
  onConnectAccount: (platform: SocialPlatform) => Promise<ConnectStart>
  onSubmitRedirect: (platform: SocialPlatform, input: string) => Promise<void>
  onCancelConnect: (platform: SocialPlatform) => Promise<void>
  onDisconnectAccount: (platform: SocialPlatform) => Promise<void>
  onTestAccount: (platform: SocialPlatform) => Promise<void>
  pushToast: (kind: 'info' | 'success' | 'error', message: string) => void
}

const TEMPLATE_TOKENS = ['{channel}', '{date}', '{start}', '{desc}', '{vodid}', '{marker}', '{title}']

export function SettingsView(props: SettingsViewProps): ReactNode {
  const { settings, auth, tools, paths } = props
  const [clientId, setClientId] = useState(settings.clientId)
  const [template, setTemplate] = useState(settings.filenameTemplate)
  const [cookies, setCookies] = useState(settings.cookieFile)

  useEffect(() => setClientId(settings.clientId), [settings.clientId])
  useEffect(() => setTemplate(settings.filenameTemplate), [settings.filenameTemplate])
  useEffect(() => setCookies(settings.cookieFile), [settings.cookieFile])

  const saveClientId = async (): Promise<void> => {
    if (clientId.trim() === settings.clientId) return
    await props.onSave({ clientId: clientId.trim() })
  }

  const connected = auth.status === 'connected'

  return (
    <div className="page settings-page">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="muted">Twitch login, the tools that cut your clips, and where everything is saved.</p>
        </div>
      </header>

      <Section
        title="Twitch account"
        description="Streams are read with a device-code login: no password is ever stored, and no secret ships with the app."
        aside={
          connected ? (
            <Pill tone="ok">connected</Pill>
          ) : auth.status === 'expired' ? (
            <Pill tone="warn">login expired</Pill>
          ) : (
            <Pill tone="muted">not connected</Pill>
          )
        }
      >
        {connected && auth.user ? (
          <div className="account">
            {auth.user.profileImageUrl ? <img className="avatar avatar-lg" src={auth.user.profileImageUrl} alt="" /> : <div className="avatar avatar-lg" />}
            <div className="account-main">
              <div className="account-name">{auth.user.displayName || auth.user.login}</div>
              <div className="muted small">
                twitch.tv/{auth.user.login} · markers scope {auth.scopes.includes('user:read:broadcast') ? 'granted' : 'missing'}
              </div>
              {auth.expiresAt ? <div className="muted small">token valid until {dateTime(new Date(auth.expiresAt).toISOString())}</div> : null}
            </div>
            <Button variant="subtle" onClick={props.onDisconnect}>
              Disconnect
            </Button>
          </div>
        ) : (
          <div className="stack">
            <Field
              label="Twitch Client ID"
              hint="Create a free app at dev.twitch.tv/console/apps (OAuth redirect URL http://localhost, category Application Integration) and paste its Client ID here."
            >
              <div className="input-row">
                <input
                  className="input"
                  value={clientId}
                  onChange={(event) => setClientId(event.target.value)}
                  onBlur={() => void saveClientId()}
                  placeholder="e.g. 8x1abc2def3ghi4jkl5mno6pq7r8s9t"
                  spellCheck={false}
                />
                <Button variant="subtle" onClick={() => void saveClientId()} disabled={clientId.trim() === settings.clientId}>
                  Save
                </Button>
                <Button variant="ghost" onClick={() => void api.openExternal('https://dev.twitch.tv/console/apps')}>
                  Open console
                </Button>
              </div>
            </Field>
            <Button
              variant="primary"
              onClick={async () => {
                if (clientId.trim() !== settings.clientId) await props.onSave({ clientId: clientId.trim() })
                props.onConnect()
              }}
            >
              {props.isMock ? 'Connect (mock)' : 'Connect Twitch account'}
            </Button>
            {auth.message ? <p className="small text-warn">{auth.message}</p> : null}
            <ol className="steps muted small">
              <li>Go to the Twitch developer console and register a new application (name: anything, redirect URL: http://localhost, category: Application Integration).</li>
              <li>Copy the <strong>Client ID</strong> — the client secret is not needed and stays unused.</li>
              <li>Paste it above, save, then connect and approve the code on twitch.tv/activate.</li>
            </ol>
          </div>
        )}
      </Section>

      <SettingsPublish
        accounts={props.accounts}
        settings={settings}
        onSaveSettings={props.onSave}
        onSaveCredentials={props.onSaveCredentials}
        onConnect={props.onConnectAccount}
        onSubmitRedirect={props.onSubmitRedirect}
        onCancelConnect={props.onCancelConnect}
        onDisconnect={props.onDisconnectAccount}
        onTest={props.onTestAccount}
        pushToast={props.pushToast}
      />

      <Section
        title="Tools"
        description="yt-dlp downloads the marked range from Twitch, ffmpeg trims and renders it. Both are free and open source."
        aside={
          tools?.installing ? <Spinner label="downloading…" /> : null
        }
      >
        <div className="tool-rows">
          <ToolRow
            name="yt-dlp"
            status={tools?.ytDlp ?? null}
            busy={props.toolsBusy}
            onPick={() => void props.onPickTool('ytdlp')}
          />
          <ToolRow
            name="ffmpeg"
            status={tools?.ffmpeg ?? null}
            busy={props.toolsBusy}
            onPick={() => void props.onPickTool('ffmpeg')}
          />
        </div>
        <div className="row">
          <Button variant="subtle" onClick={() => void props.onInstallTools()} disabled={props.toolsBusy || Boolean(tools?.installing)}>
            {tools?.installing ? 'Downloading tools…' : 'Download tools'}
          </Button>
          <Button variant="ghost" onClick={() => void api.openExternal('https://github.com/yt-dlp/yt-dlp')}>
            yt-dlp project
          </Button>
          <Button variant="ghost" onClick={() => void api.openExternal('https://ffmpeg.org')}>
            ffmpeg.org
          </Button>
        </div>
        {tools?.installError ? <p className="small text-bad">Tool download failed: {tools.installError}</p> : null}
      </Section>

      <Section title="Output" description="Every clip is written here as an MP4.">
        <Field label="Clips folder">
          <div className="input-row">
            <input className="input" value={settings.outputDir} readOnly />
            <Button variant="subtle" onClick={() => void props.onPickFolder()}>
              Change…
            </Button>
            <Button variant="ghost" onClick={() => void api.openPath(settings.outputDir)}>
              Open
            </Button>
          </div>
        </Field>
        <Field
          label="Archive folder"
          hint="Full broadcasts are downloaded here while they upload to YouTube, then deleted — unless you ask to keep the file."
        >
          <div className="input-row">
            <input className="input" value={settings.archiveDir || `${settings.outputDir}\Archive`} readOnly />
            <Button variant="subtle" onClick={() => void props.onPickArchiveFolder()}>
              Change…
            </Button>
            <Button variant="ghost" onClick={() => void api.openPath(settings.archiveDir || settings.outputDir)}>
              Open
            </Button>
          </div>
        </Field>
        <Field label="File name template" hint={`Tokens: ${TEMPLATE_TOKENS.join(' ')} — .mp4 is added automatically.`}>
          <div className="input-row">
            <input
              className="input"
              value={template}
              onChange={(event) => setTemplate(event.target.value)}
              onBlur={() => {
                if (template !== settings.filenameTemplate) void props.onSave({ filenameTemplate: template })
              }}
              spellCheck={false}
            />
            <Button variant="subtle" onClick={() => void props.onSave({ filenameTemplate: template })} disabled={template === settings.filenameTemplate}>
              Save
            </Button>
          </div>
        </Field>
        <div className="row wrap">
          {TEMPLATE_TOKENS.map((token) => (
            <button
              key={token}
              type="button"
              className="token"
              onClick={() => setTemplate((current) => `${current}${token}`)}
              title="Insert token"
            >
              {token}
            </button>
          ))}
        </div>
      </Section>

      <Section
        title="Clipping"
        description="Defaults used when a VOD is opened. Each marker can still be adjusted by hand."
      >
        <div className="grid-2">
          <Field label="Lead-in before the marker (seconds)" hint="A marker means the moment just happened, so this is the clip.">
            <input
              className="input"
              type="number"
              min={0}
              max={600}
              value={settings.defaultLeadSec}
              onChange={(event) => void props.onSave({ defaultLeadSec: Number(event.target.value) })}
            />
          </Field>
          <Field label="Tail after the marker (seconds)" hint="0 = the clip ends at the marker.">
            <input
              className="input"
              type="number"
              min={0}
              max={1800}
              value={settings.defaultTailSec}
              onChange={(event) => void props.onSave({ defaultTailSec: Number(event.target.value) })}
            />
          </Field>
          <Field label="Download quality">
            <select className="input" value={settings.quality} onChange={(event) => void props.onSave({ quality: event.target.value as Settings['quality'] })}>
              <option value="best">Best available</option>
              <option value="1080">1080p max</option>
              <option value="720">720p max (fastest)</option>
            </select>
          </Field>
          <Field label="9:16 framing">
            <select
              className="input"
              value={settings.verticalMode}
              onChange={(event) => void props.onSave({ verticalMode: event.target.value as Settings['verticalMode'] })}
            >
              <option value="blur">Blurred background (full frame visible)</option>
              <option value="crop">Centre crop</option>
              <option value="top">Top crop (keeps HUD)</option>
            </select>
          </Field>
          <Field label="Clips rendered at once">
            <select
              className="input"
              value={settings.concurrency}
              onChange={(event) => void props.onSave({ concurrency: Number(event.target.value) })}
            >
              {[1, 2, 3, 4].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <p className="muted xs">
          Each marker becomes a {Math.max(5, settings.defaultLeadSec + settings.defaultTailSec)} second clip:{' '}
          {settings.defaultLeadSec}s before the marker
          {settings.defaultTailSec > 0 ? ` and ${settings.defaultTailSec}s after it` : ', ending at the marker'}.
        </p>
        <div className="stack">
          <Toggle
            checked={settings.exactCuts}
            onChange={(value) => void props.onSave({ exactCuts: value })}
            label="Exact cuts (re-encode)"
            hint="Off = instant keyframe cuts that can be a second off. On = frame-accurate, a bit slower."
          />
          <Toggle
            checked={settings.keepSourceCut}
            onChange={(value) => void props.onSave({ keepSourceCut: value })}
            label="Keep the landscape file when rendering 9:16"
            hint="Off = the shorts version replaces the source cut."
          />
          <Toggle
            checked={settings.preferNativeVertical}
            onChange={(value) => void props.onSave({ preferNativeVertical: value })}
            label="Use the VOD's own vertical feed when it has one"
            hint="If the stream already carries a vertical picture (portrait VOD, or a portrait feed pillarboxed inside the landscape frame), the 9:16 render uses that instead of the blur/crop reframe."
          />
        </div>
      </Section>

      <Section
        title="Publishing limits"
        description="The app sets no daily cap and does not space uploads out — a batch uploads as fast as the platforms accept it."
      >
        <p className="muted small">
          When a platform answers with its own quota or rate-limit error, the queue pauses that platform and shows the
          error on the job. It then retries by itself after midnight, so nothing is lost. YouTube's default quota
          (about 6 uploads a day) is the limit you are most likely to meet.
        </p>
      </Section>

      <Section
        title="Advanced"
        description="Subscriber-only or restricted VODs need Twitch cookies. Export them with the 'Get cookies.txt LOCALLY' browser extension and point at the file here."
      >
        <Field label="Cookies file (optional)">
          <div className="input-row">
            <input className="input" value={cookies} onChange={(event) => setCookies(event.target.value)} onBlur={() => cookies !== settings.cookieFile && void props.onSave({ cookieFile: cookies })} placeholder="C:\\Users\\you\\cookies.txt" spellCheck={false} />
            <Button
              variant="subtle"
              onClick={async () => {
                const picked = await api.dialog.pickFile('cookies')
                if (picked) {
                  setCookies(picked)
                  await props.onSave({ cookieFile: picked })
                }
              }}
            >
              Choose…
            </Button>
          </div>
        </Field>
      </Section>

      <Section
        title="About & updates"
        description="The version you are running, and where new versions come from: the latest GitHub release."
      >
        <div className="update-panel">
          <div className="update-row">
            <div className="update-main">
              <strong>Stream VOD Manager {props.appVersion}</strong>
              <span className="muted small">{describeUpdate(props.update)}</span>
            </div>
            <div className="row">
              {props.update.status === 'available' ? (
                <Button variant="primary" onClick={() => void props.onDownloadUpdate()}>
                  Download update
                </Button>
              ) : null}
              {props.update.status === 'downloaded' ? (
                <Button variant="primary" onClick={() => void props.onInstallUpdate()}>
                  Restart to update
                </Button>
              ) : null}
              <Button
                variant="subtle"
                onClick={() => void props.onCheckUpdate()}
                disabled={props.update.status === 'checking' || props.update.status === 'downloading'}
              >
                {props.update.status === 'checking' ? 'Checking…' : 'Check for updates'}
              </Button>
            </div>
          </div>
          {props.update.status === 'available' && props.update.version && !props.update.skipped ? (
            <div className="row">
              <Button size="sm" variant="ghost" onClick={() => void props.onDismissUpdate()}>
                Skip this version ({props.update.version})
              </Button>
            </div>
          ) : null}
          <Toggle
            checked={settings.autoCheckUpdates}
            onChange={(value) => void props.onSave({ autoCheckUpdates: value })}
            label="Check for updates when the app starts"
            hint="A quiet check a few seconds after the window opens. Nothing is downloaded until you ask."
          />
        </div>
        <div className="kv">
          <span className="muted">Version</span>
          <span>{props.appVersion}</span>
          <span className="muted">App data</span>
          <span className="mono small">{paths.userData}</span>
          <span className="muted">Tools folder</span>
          <span className="mono small">{paths.binDir}</span>
          <span className="muted">Mode</span>
          <span>{props.isMock ? 'mock data (SVM_MOCK=1)' : 'live'}</span>
        </div>
      </Section>
    </div>
  )
}

function ToolRow(props: {
  name: string
  status: ToolStatus['ytDlp'] | null
  busy: boolean
  onPick: () => void
}): ReactNode {
  const { status } = props
  const checking = !status || (status.error ?? '').endsWith('checking…')
  const ok = Boolean(status?.ok)
  return (
    <div className="tool-row">
      <div className="tool-state">
        <span className={`dot-indicator ${ok ? 'ok' : checking ? '' : 'bad'}`} />
        <div>
          <div className="tool-name">
            {props.name} {status?.version ? <span className="muted small">v{status.version}</span> : null}
          </div>
          <div className="muted small mono">{checking ? 'checking…' : (status?.path ?? 'not found')}</div>
        </div>
      </div>
      <Button size="sm" variant="ghost" onClick={props.onPick} disabled={props.busy}>
        Choose…
      </Button>
    </div>
  )
}
