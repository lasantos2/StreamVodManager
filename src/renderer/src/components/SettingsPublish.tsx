import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { AccountState, ConnectStart, Settings, SocialPlatform } from '@shared/types'
import { credentialIssues, INSTAGRAM_TROUBLESHOOTING } from '@core/publish/credentials.mts'
import { Button, Field, Pill, Section, Toggle } from './ui'

const LABEL: Record<SocialPlatform, string> = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' }
const PLATFORMS: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']

const SETUP: Record<SocialPlatform, { redirect: string; docs: string; steps: string[]; caveats: string }> = {
  youtube: {
    redirect: 'http://127.0.0.1:51234/callback',
    docs: 'https://console.cloud.google.com/apis/credentials',
    steps: [
      'Create a project at console.cloud.google.com (or pick an existing one).',
      'APIs & Services → Library: enable “YouTube Data API v3” and “YouTube Analytics API”.',
      'OAuth consent screen: choose External, add your Google account as a test user.',
      'Credentials → Create credentials → OAuth client ID → type “Desktop app”.',
      'Paste the Client ID and Client secret below, save, then Connect.'
    ],
    caveats: 'Google accepts any loopback port, so the redirect URI above does not need to be registered. Uploads from an unverified project are private; on the default quota YouTube accepts ~6 uploads a day, and its quota error is what pauses the queue.'
  },
  tiktok: {
    redirect: 'http://127.0.0.1:51235/callback',
    docs: 'https://developers.tiktok.com/apps',
    steps: [
      'Create an app at developers.tiktok.com → Manage apps.',
      'Add the Login Kit, Content Posting API and Display API products.',
      'In Login Kit, add the redirect URI below exactly as written.',
      'Copy the Client key and Client secret into the fields below, save, then Connect.',
      'Scopes used: user.info.basic, video.upload, video.publish, video.list.'
    ],
    caveats: 'Direct posting needs TikTok’s audit. Until the app passes it, TikTok only accepts private posts (they arrive in your inbox), and analytics cover videos created by this app.'
  },
  instagram: {
    redirect: 'http://127.0.0.1:51236/callback',
    docs: 'https://developers.facebook.com/apps',
    steps: [
      'Create an app at developers.facebook.com (type: Business) and add the “Instagram” product → “API setup with Instagram login”.',
      'Meta requires HTTPS for the redirect URI. Either run a tunnel to this PC (cloudflared tunnel --url http://127.0.0.1:51236) or host the app’s oauth-callback.html, then paste that URL into “OAuth redirect URI” below and register the same URL in the Meta app.',
      'Add your Instagram account as a tester under App roles → Roles → Instagram tester, and accept the invite in Instagram (Settings → Apps and websites → Tester invites).',
      'Copy the Instagram App ID and App secret into the fields below, save, then Connect.',
      'The Instagram account must be a Business or Creator account.',
      'Already have a Meta app that uses Facebook Login for Business (the Login URL contains config_id=…)? Switch “Login method” below to that instead and paste the Facebook App ID, App secret and configuration ID.'
    ],
    caveats: 'Instagram downloads the video from a public HTTPS URL, so the clip is uploaded to catbox.moe first (or you paste your own link per post). The deauthorize callback field is optional — the same hosted page is fine; the data-deletion URL is only needed for App Review, so leave it empty while testing.'
  }
}

interface SettingsPublishProps {
  accounts: AccountState[]
  settings: Settings
  onSaveSettings: (patch: Partial<Settings>) => Promise<void>
  onSaveCredentials: (
    platform: SocialPlatform,
    input: { clientId: string; clientSecret?: string; configId?: string; loginMode?: 'instagram' | 'facebook' }
  ) => Promise<void>
  onConnect: (platform: SocialPlatform) => Promise<ConnectStart>
  onSubmitRedirect: (platform: SocialPlatform, input: string) => Promise<void>
  onCancelConnect: (platform: SocialPlatform) => Promise<void>
  onDisconnect: (platform: SocialPlatform) => Promise<void>
  onTest: (platform: SocialPlatform) => Promise<void>
  pushToast: (kind: 'info' | 'success' | 'error', message: string) => void
}

export function SettingsPublish(props: SettingsPublishProps): ReactNode {
  const { accounts, settings } = props
  return (
    <>
      <Section
        title="Publishing accounts"
        description="YouTube Shorts, TikTok and Instagram Reels each need their own developer app. Credentials and tokens are encrypted with Windows DPAPI and never leave this machine."
      >
        <div className="platform-settings">
          {PLATFORMS.map((platform) => (
            <PlatformSettings
              key={platform}
              platform={platform}
              account={accounts.find((item) => item.platform === platform)}
              settings={settings}
              onSaveSettings={props.onSaveSettings}
              onSaveCredentials={props.onSaveCredentials}
              onConnect={props.onConnect}
              onSubmitRedirect={props.onSubmitRedirect}
              onCancelConnect={props.onCancelConnect}
              onDisconnect={props.onDisconnect}
              onTest={props.onTest}
              pushToast={props.pushToast}
            />
          ))}
        </div>
      </Section>
    </>
  )
}

function PlatformSettings(props: {
  platform: SocialPlatform
  account?: AccountState
  settings: Settings
  onSaveSettings: (patch: Partial<Settings>) => Promise<void>
  onSaveCredentials: (
    platform: SocialPlatform,
    input: { clientId: string; clientSecret?: string; configId?: string; loginMode?: 'instagram' | 'facebook' }
  ) => Promise<void>
  onConnect: (platform: SocialPlatform) => Promise<ConnectStart>
  onSubmitRedirect: (platform: SocialPlatform, input: string) => Promise<void>
  onCancelConnect: (platform: SocialPlatform) => Promise<void>
  onDisconnect: (platform: SocialPlatform) => Promise<void>
  onTest: (platform: SocialPlatform) => Promise<void>
  pushToast: (kind: 'info' | 'success' | 'error', message: string) => void
}): ReactNode {
  const { platform, account } = props
  const setup = SETUP[platform]
  const redirectKey = platform === 'youtube' ? 'youtubeRedirectUri' : platform === 'tiktok' ? 'tiktokRedirectUri' : 'instagramRedirectUri'
  const savedRedirect = (props.settings[redirectKey] ?? '').trim()
  const effectiveRedirect = savedRedirect || setup.redirect
  const [clientId, setClientId] = useState(account?.clientId ?? '')
  const [loginMode, setLoginMode] = useState<'instagram' | 'facebook'>(account?.loginMode === 'facebook' ? 'facebook' : 'instagram')
  const [configId, setConfigId] = useState(account?.configId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [secretTouched, setSecretTouched] = useState(false)
  const [redirectDraft, setRedirectDraft] = useState(savedRedirect)
  const [pending, setPending] = useState<ConnectStart | null>(null)
  const [pasted, setPasted] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setClientId(account?.clientId ?? '')
  }, [account?.clientId])

  useEffect(() => {
    setLoginMode(account?.loginMode === 'facebook' ? 'facebook' : 'instagram')
    setConfigId(account?.configId ?? '')
  }, [account?.loginMode, account?.configId])

  useEffect(() => {
    setRedirectDraft(savedRedirect)
  }, [savedRedirect])

  useEffect(() => {
    if (pending && account?.connected) setPending(null)
  }, [pending, account?.connected])

  const connected = Boolean(account?.connected)
  const dirty =
    clientId !== (account?.clientId ?? '') ||
    (secretTouched && clientSecret.length > 0) ||
    (platform === 'instagram' && loginMode !== (account?.loginMode ?? 'instagram')) ||
    (platform === 'instagram' && loginMode === 'facebook' && configId !== (account?.configId ?? ''))
  const issueList = credentialIssues(platform, {
    clientId,
    clientSecret: secretTouched ? clientSecret : undefined,
    configId: platform === 'instagram' && loginMode === 'facebook' ? configId : undefined,
    loginMode: platform === 'instagram' ? loginMode : undefined
  })

  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      await props.onSaveCredentials(platform, {
        clientId,
        clientSecret: secretTouched ? clientSecret : undefined,
        configId: platform === 'instagram' ? (loginMode === 'facebook' ? configId : '') : undefined,
        loginMode: platform === 'instagram' ? loginMode : undefined
      })
      setClientSecret('')
      setSecretTouched(false)
      props.pushToast('success', `${LABEL[platform]} credentials saved`)
    } catch (err) {
      props.pushToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const connect = async (): Promise<void> => {
    setBusy(true)
    try {
      const start = await props.onConnect(platform)
      setPending(start)
    } catch (err) {
      props.pushToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const submitPaste = async (): Promise<void> => {
    setBusy(true)
    try {
      await props.onSubmitRedirect(platform, pasted)
      setPasted('')
    } catch (err) {
      props.pushToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`platform-settings-block ${connected ? 'is-connected' : ''}`}>
      <header className="platform-settings-head">
        <div className="row">
          <span className={`platform-badge platform-${platform}`}>{LABEL[platform]}</span>
          {connected ? <Pill tone="ok">connected</Pill> : account?.configured ? <Pill tone="warn">credentials saved</Pill> : <Pill tone="muted">not set up</Pill>}
          {account?.displayName ? <span className="muted small">{account.displayName}</span> : null}
        </div>
        <div className="row">
          {connected ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => void props.onTest(platform)} disabled={busy}>
                Test connection
              </Button>
              <Button size="sm" variant="subtle" onClick={() => void props.onDisconnect(platform)} disabled={busy}>
                Disconnect
              </Button>
            </>
          ) : (
            <Button size="sm" variant="subtle" onClick={() => void connect()} disabled={busy || !account?.configured}>
              Connect
            </Button>
          )}
        </div>
      </header>

      {pending ? (
        <div className="connect-panel">
          <p className="small">
            Waiting for the browser… approve the request, then come back here. The window closes itself when it works.
          </p>
          <div className="row">
            <Button size="sm" variant="subtle" onClick={() => void window.api.openExternal(pending.authUrl)}>
              Open the login page again
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void props.onCancelConnect(platform).then(() => setPending(null))}>
              Cancel
            </Button>
          </div>
          <Field label="If the browser could not reach the app" hint="Copy the URL the callback page shows (or the full address-bar URL from the browser) and paste it here.">
            <div className="input-row">
              <input className="input" value={pasted} onChange={(event) => setPasted(event.target.value)} placeholder="http://127.0.0.1:…/callback?code=…" spellCheck={false} />
              <Button size="sm" variant="subtle" onClick={() => void submitPaste()} disabled={!pasted.trim() || busy}>
                Submit
              </Button>
            </div>
          </Field>
          <p className="muted xs">
            Redirect URI this app is using: <code>{pending.redirectUri}</code>
          </p>
        </div>
      ) : null}

      {platform === 'instagram' ? (
        <div className="instagram-hosting">
          <Field
            label="Login method"
            hint={
              loginMode === 'facebook'
                ? 'Uses your app’s Facebook Login for Business configuration. This method finds the Instagram account through a Facebook Page, so the account must be linked to a Page included in the configuration. No Page? use Instagram login instead.'
                : 'Uses Instagram’s own login page: needs the “Instagram API with Instagram login” product and the Instagram App ID.'
            }
          >
            <select className="input" value={loginMode} onChange={(event) => setLoginMode(event.target.value as 'instagram' | 'facebook')}>
              <option value="instagram">Instagram login (instagram.com)</option>
              <option value="facebook">Facebook Login for Business (Page-linked)</option>
            </select>
          </Field>
          {loginMode === 'facebook' ? (
            <Field
              label="Login configuration ID"
              hint="App Dashboard → Facebook Login for Business → Configurations. It is the config_id=… number in the Login URL Meta shows you."
            >
              <input
                className="input"
                value={configId}
                onChange={(event) => setConfigId(event.target.value)}
                placeholder="e.g. 1500121462074540"
                spellCheck={false}
              />
            </Field>
          ) : null}
        </div>
      ) : null}

      <div className="platform-credentials">
        <Field
          label={
            platform === 'tiktok'
              ? 'Client key'
              : platform === 'instagram'
                ? loginMode === 'facebook'
                  ? 'Facebook App ID'
                  : 'Instagram App ID'
                : 'Client ID'
          }
          hint={
            platform === 'instagram'
              ? loginMode === 'facebook'
                ? 'App Dashboard → App settings → Basic → App ID (the same number as client_id in your Login URL).'
                : 'Instagram → API setup with Instagram login → Business login settings. Not the Facebook App ID from App settings → Basic (that gives “Invalid platform app”).'
              : platform === 'youtube'
                ? 'Google Cloud → APIs & Services → Credentials → OAuth client ID (ends with .apps.googleusercontent.com).'
                : 'TikTok for Developers → your app → Login Kit.'
          }
        >
          <input className="input" value={clientId} onChange={(event) => setClientId(event.target.value)} spellCheck={false} placeholder={platform === 'youtube' ? '…apps.googleusercontent.com' : ''} />
        </Field>
        <Field
          label={platform === 'tiktok' ? 'Client secret' : platform === 'instagram' ? 'App secret' : 'Client secret'}
          hint={
            account?.hasSecret && !secretTouched
              ? 'A secret is stored. Type a new one to replace it.'
              : platform === 'youtube'
                ? 'Starts with GOCSPX-.'
                : undefined
          }
        >
          <input
            className="input"
            type="password"
            value={clientSecret}
            onChange={(event) => {
              setClientSecret(event.target.value)
              setSecretTouched(true)
            }}
            placeholder={account?.hasSecret ? '••••••••••••' : ''}
            spellCheck={false}
          />
        </Field>
        <div className="row">
          <Button size="sm" variant="subtle" onClick={() => void save()} disabled={!dirty || busy || issueList.length > 0}>
            Save credentials
          </Button>
        </div>
      </div>
      {issueList.length > 0 && dirty ? (
        <ul className="warn-list">
          {issueList.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      ) : null}

      <Field
        label="OAuth redirect URI"
        hint={
          platform === 'instagram'
            ? 'Meta only accepts HTTPS here. Paste your tunnel host (a bare host gets /callback added automatically) or the URL of the hosted callback page. Empty = the built-in loopback.'
            : platform === 'tiktok'
              ? 'Leave this empty for the sandbox: the app then sends http://127.0.0.1:51235/callback. Use that IP form, not localhost — TikTok’s portal rejects the localhost spelling. A production app needs an HTTPS URI — paste it here (for example https://your-domain/callback/tiktok).'
              : 'Leave empty to use the loopback (http://127.0.0.1:51234/callback). Google Desktop OAuth clients only accept loopback URIs.'
        }
      >
        <div className="input-row">
          <input
            className="input"
            value={redirectDraft}
            onChange={(event) => setRedirectDraft(event.target.value)}
            onBlur={() => {
              if (redirectDraft.trim() !== savedRedirect) void props.onSaveSettings({ [redirectKey]: redirectDraft.trim() })
            }}
            placeholder={setup.redirect}
            spellCheck={false}
          />
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void navigator.clipboard.writeText(effectiveRedirect)
              props.pushToast('info', 'Redirect URI copied')
            }}
          >
            Copy
          </Button>
        </div>
      </Field>

      {platform === 'instagram' ? (
        <>
          <MetaEndpointPanel settings={props.settings} onSaveSettings={props.onSaveSettings} pushToast={props.pushToast} />
          <div className="instagram-hosting">
            <Field label="Where Instagram gets the video">
              <select
                className="input"
                value={props.settings.instagramHostMode}
                onChange={(event) => void props.onSaveSettings({ instagramHostMode: event.target.value as Settings['instagramHostMode'] })}
              >
                <option value="catbox">Upload to catbox.moe automatically</option>
                <option value="manual">I paste a public link for each post</option>
              </select>
            </Field>
            <Toggle
              checked={props.settings.instagramCatboxOptIn}
              onChange={(value) => void props.onSaveSettings({ instagramCatboxOptIn: value })}
              label="I understand clips are uploaded to catbox.moe"
              hint="catbox.moe is a free public file host: the clip becomes reachable by anyone with the link. Only used for Instagram posts."
            />
          </div>
        </>
      ) : null}

      {account?.error ? <p className="small text-bad">{account.error}</p> : null}
      {account?.note ? <p className="muted xs">{account.note}</p> : null}

      {platform === 'instagram' ? (
        <details className="setup-details">
          <summary>Meta says “Invalid platform app”</summary>
          <ul className="warn-list">
            {INSTAGRAM_TROUBLESHOOTING.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </details>
      ) : null}

      <details className="setup-details">
        <summary>How to set up {LABEL[platform]}</summary>
        <ol className="steps muted small">
          {setup.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <div className="row">
          <Button size="sm" variant="ghost" onClick={() => void window.api.openExternal(setup.docs)}>
            Open {LABEL[platform]} developer page
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void navigator.clipboard.writeText(setup.redirect)
              props.pushToast('info', 'Redirect URI copied')
            }}
          >
            Copy redirect URI
          </Button>
        </div>
        <p className="muted xs">{setup.caveats}</p>
      </details>
    </div>
  )
}

/**
 * Optional endpoint Meta can reach through a tunnel: answers the webhook
 * verification and receives the Instagram login redirect on one port.
 */
function MetaEndpointPanel(props: {
  settings: Settings
  onSaveSettings: (patch: Partial<Settings>) => Promise<void>
  pushToast: (kind: 'info' | 'success' | 'error', message: string) => void
}): ReactNode {
  const [status, setStatus] = useState<{ running: boolean; port: number; error?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [baseDraft, setBaseDraft] = useState(props.settings.publicBaseUrl)
  const [tokenDraft, setTokenDraft] = useState(props.settings.webhookVerifyToken)

  useEffect(() => {
    void window.api.endpoint
      .status()
      .then((value) => setStatus({ running: value.running, port: value.port, error: value.error }))
      .catch(() => setStatus(null))
  }, [])

  useEffect(() => setBaseDraft(props.settings.publicBaseUrl), [props.settings.publicBaseUrl])
  useEffect(() => setTokenDraft(props.settings.webhookVerifyToken), [props.settings.webhookVerifyToken])

  const base = baseDraft.trim().replace(/\/+$/, '')
  const oauthUrl = base ? `${base}/callback` : ''
  const tiktokUrl = base ? `${base}/callback/tiktok` : ''
  const youtubeUrl = base ? `${base}/callback/youtube` : ''
  const webhookUrl = base ? `${base}/webhook` : ''

  const saveBase = async (): Promise<void> => {
    if (baseDraft.trim() === props.settings.publicBaseUrl) return
    await props.onSaveSettings({ publicBaseUrl: baseDraft.trim() })
  }

  const saveToken = async (): Promise<void> => {
    if (tokenDraft.trim() === props.settings.webhookVerifyToken) return
    await props.onSaveSettings({ webhookVerifyToken: tokenDraft.trim() })
  }

  const toggle = async (): Promise<void> => {
    setBusy(true)
    try {
      await saveBase()
      await saveToken()
      const next = status?.running ? await window.api.endpoint.stop() : await window.api.endpoint.start()
      setStatus({ running: next.running, port: next.port, error: next.error })
      props.pushToast(next.running ? 'success' : 'info', next.running ? `Endpoint running on port ${next.port}` : 'Endpoint stopped')
    } catch (err) {
      props.pushToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const copy = (value: string, label: string): void => {
    void navigator.clipboard.writeText(value)
    props.pushToast('info', `${label} copied`)
  }

  return (
    <div className="instagram-hosting">
      <div className="row space-between">
        <strong className="small">Optional: public endpoint (callbacks + webhooks)</strong>
        {status?.running ? <Pill tone="ok">running · port {status.port}</Pill> : <Pill tone="muted">stopped</Pill>}
      </div>
      <p className="muted xs">
        Give it an HTTPS origin — your own domain through a Cloudflare tunnel, or any quick tunnel — pointed at{' '}
        <code>127.0.0.1:51236</code>. It receives every platform’s login redirect and answers Meta’s
        “verify and save” challenge, so the redirect URIs stay fixed. Webhooks themselves are optional.
      </p>
      <Field label="Public base URL (your domain or tunnel)" hint="HTTPS origin without a path, e.g. https://vodman.dazookrew.online">
        <input
          className="input"
          value={baseDraft}
          onChange={(event) => setBaseDraft(event.target.value)}
          onBlur={() => void saveBase()}
          placeholder="https://vodman.example.com"
          spellCheck={false}
        />
      </Field>
      <Field label="Verify token" hint="Any secret you choose; paste the same value into Meta.">
        <div className="input-row">
          <input
            className="input"
            value={tokenDraft}
            onChange={(event) => setTokenDraft(event.target.value)}
            onBlur={() => void saveToken()}
            placeholder="click Generate"
            spellCheck={false}
          />
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const bytes = new Uint8Array(18)
              crypto.getRandomValues(bytes)
              const token = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
              setTokenDraft(token)
              void props.onSaveSettings({ webhookVerifyToken: token })
            }}
          >
            Generate
          </Button>
        </div>
      </Field>
      {webhookUrl ? (
        <div className="stack tight">
          <div className="muted xs">
            Instagram redirect URI: <code>{oauthUrl}</code>{' '}
            <button type="button" className="link" onClick={() => copy(oauthUrl, 'Instagram redirect URI')}>
              copy
            </button>
          </div>
          <div className="muted xs">
            TikTok redirect URI (production apps only): <code>{tiktokUrl}</code>{' '}
            <button type="button" className="link" onClick={() => copy(tiktokUrl, 'TikTok redirect URI')}>
              copy
            </button>
          </div>
          <div className="muted xs">
            YouTube redirect URI: <code>{youtubeUrl}</code>{' '}
            <button type="button" className="link" onClick={() => copy(youtubeUrl, 'YouTube redirect URI')}>
              copy
            </button>{' '}
            <span className="muted">(only for a “Web application” OAuth client — Desktop clients accept loopback only)</span>
          </div>
          <div className="muted xs">
            Meta webhook callback URL: <code>{webhookUrl}</code>{' '}
            <button type="button" className="link" onClick={() => copy(webhookUrl, 'Webhook URL')}>
              copy
            </button>
          </div>
        </div>
      ) : null}
      <div className="row">
        <Button size="sm" variant="subtle" onClick={() => void toggle()} disabled={busy}>
          {status?.running ? 'Stop endpoint' : 'Start endpoint'}
        </Button>
        {tokenDraft ? (
          <Button size="sm" variant="ghost" onClick={() => copy(tokenDraft, 'Verify token')}>
            Copy verify token
          </Button>
        ) : null}
      </div>
      {status?.error ? <p className="small text-bad">{status.error}</p> : null}
    </div>
  )
}
