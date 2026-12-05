import type { ReactNode } from 'react'
import type { AccountState, PostRecord, Settings, SocialPlatform } from '@shared/types'
import { uploadsToday } from '@core/publish/limits.mts'
import { Button, Field, Pill, Toggle } from './ui'
import type { PlatformOptions } from '../publishDrafts'

const LABEL: Record<SocialPlatform, string> = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' }
const ORDER: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']

interface PlatformPickerProps {
  accounts: AccountState[]
  settings: Settings
  options: PlatformOptions
  posts: PostRecord[]
  onChange: (platform: SocialPlatform, enabled: boolean) => void
  onOptions: (next: PlatformOptions) => void
  onOpenSettings: () => void
}

/** Step 1 of the composer: exactly where the batch will be published. */
export function PlatformPicker(props: PlatformPickerProps): ReactNode {
  const { options, accounts, settings } = props
  const accountFor = (platform: SocialPlatform): AccountState | undefined => accounts.find((item) => item.platform === platform)
  const connected = (platform: SocialPlatform): boolean => Boolean(accountFor(platform)?.connected)
  const enabled = (platform: SocialPlatform): boolean => connected(platform) && options[platform].enabled
  const active = ORDER.filter(enabled)
  const connectedCount = ORDER.filter(connected).length

  const now = new Date()
  const cap = (platform: SocialPlatform): number =>
    platform === 'youtube' ? settings.youtubeDailyCap : platform === 'tiktok' ? settings.tiktokDailyCap : settings.instagramDailyCap
  const remaining = (platform: SocialPlatform): number => Math.max(0, cap(platform) - uploadsToday(props.posts, platform, now))

  const patch = (platform: SocialPlatform, value: Partial<PlatformOptions[SocialPlatform]>): void => {
    props.onOptions({ ...options, [platform]: { ...options[platform], ...value } } as PlatformOptions)
  }

  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>1 · Where to post</h2>
          <p className="muted small">
            Pick the platforms for this batch. A platform that is switched off gets no job at all — nothing is
            uploaded, no analytics are read.
          </p>
        </div>
        <span className="muted small">
          {active.length} of {connectedCount} connected platform{connectedCount === 1 ? '' : 's'} selected
        </span>
      </header>

      <div className="platform-toggles">
        {ORDER.map((platform) => {
          const isConnected = connected(platform)
          const on = enabled(platform)
          const account = accountFor(platform)
          return (
            <button
              key={platform}
              type="button"
              data-platform={platform}
              className={`platform-toggle ${on ? 'is-on' : ''} ${isConnected ? '' : 'is-disabled'}`}
              disabled={!isConnected}
              onClick={() => props.onChange(platform, !options[platform].enabled)}
              title={isConnected ? (on ? `Stop posting to ${LABEL[platform]}` : `Post to ${LABEL[platform]}`) : `${LABEL[platform]} is not connected`}
            >
              <span className={`platform-badge platform-${platform}`}>{LABEL[platform]}</span>
              <span className="platform-toggle-state">
                {isConnected ? (on ? 'posting' : 'skipped') : 'not connected'}
              </span>
              {on ? (
                <span className="platform-toggle-meta">
                  {remaining(platform) > 0 ? `${remaining(platform)} left today` : 'cap reached'}
                </span>
              ) : null}
              {isConnected && account?.displayName ? <span className="muted xs">{account.displayName}</span> : null}
            </button>
          )
        })}
        {connectedCount === 0 ? (
          <Button size="sm" variant="subtle" onClick={props.onOpenSettings}>
            Connect a platform in Settings
          </Button>
        ) : null}
      </div>

      {active.length === 0 && connectedCount > 0 ? (
        <p className="small text-warn">No platform is selected — pick at least one above before publishing.</p>
      ) : null}

      <div className="platform-grid">
        <PlatformCard label="YouTube" platform="youtube" connected={connected('youtube')}>
          <Field label="Visibility">
            <select
              className="input"
              value={options.youtube.privacy}
              onChange={(event) => patch('youtube', { privacy: event.target.value })}
            >
              <option value="public">Public</option>
              <option value="unlisted">Unlisted</option>
              <option value="private">Private</option>
            </select>
          </Field>
          <Toggle
            checked={options.youtube.madeForKids}
            onChange={(value) => patch('youtube', { madeForKids: value })}
            label="Made for kids"
          />
          <p className="muted xs">
            Up to {settings.youtubeDailyCap} uploads a day (quota) — {remaining('youtube')} left today.
          </p>
        </PlatformCard>

        <PlatformCard label="TikTok" platform="tiktok" connected={connected('tiktok')}>
          <Field label="Who can watch">
            <select
              className="input"
              value={options.tiktok.privacy}
              onChange={(event) => patch('tiktok', { privacy: event.target.value })}
            >
              <option value="public">Everyone</option>
              <option value="friends">Friends only</option>
              <option value="private">Only me</option>
            </select>
          </Field>
          <Field label="Cover frame (seconds)">
            <input
              className="input"
              type="number"
              min={0}
              max={600}
              value={options.tiktok.coverSec}
              onChange={(event) => patch('tiktok', { coverSec: Number(event.target.value) })}
            />
          </Field>
          <div className="stack tight">
            <Toggle checked={options.tiktok.comments} onChange={(value) => patch('tiktok', { comments: value })} label="Allow comments" />
            <Toggle checked={options.tiktok.duet} onChange={(value) => patch('tiktok', { duet: value })} label="Allow duets" />
            <Toggle checked={options.tiktok.stitch} onChange={(value) => patch('tiktok', { stitch: value })} label="Allow stitches" />
          </div>
          <p className="muted xs">Up to {settings.tiktokDailyCap} posts a day.</p>
        </PlatformCard>

        <PlatformCard label="Instagram" platform="instagram" connected={connected('instagram')}>
          <Toggle
            checked={options.instagram.shareToFeed}
            onChange={(value) => patch('instagram', { shareToFeed: value })}
            label="Also share to the feed"
          />
          <Toggle
            checked={options.instagram.ownUrl}
            onChange={(value) => patch('instagram', { ownUrl: value })}
            label="Use my own public video link"
            hint={
              settings.instagramHostMode === 'catbox' && settings.instagramCatboxOptIn
                ? 'Off = each clip is uploaded to catbox.moe so Instagram can fetch it.'
                : 'Off = Instagram posting is blocked until you enable hosting or paste a link.'
            }
          />
          {options.instagram.ownUrl ? (
            <Field label="Public HTTPS link (used for the whole batch)">
              <input
                className="input"
                value={options.instagram.videoUrl}
                onChange={(event) => patch('instagram', { videoUrl: event.target.value })}
                placeholder="https://…/clip.mp4"
              />
            </Field>
          ) : null}
          <p className="muted xs">Up to {settings.instagramDailyCap} posts a day.</p>
        </PlatformCard>
      </div>
    </section>
  )
}

function PlatformCard(props: {
  label: string
  platform: SocialPlatform
  connected: boolean
  children: ReactNode
}): ReactNode {
  return (
    <div className={`card platform-card ${props.connected ? 'is-on' : ''}`}>
      <header className="platform-head">
        <span className={`platform-badge platform-${props.platform}`}>{props.label}</span>
        {props.connected ? <Pill tone="ok">connected</Pill> : <Pill tone="muted">not connected</Pill>}
      </header>
      {props.connected ? (
        <div className="platform-fields">{props.children}</div>
      ) : (
        <p className="muted small">Connect the account in Settings to publish here.</p>
      )}
    </div>
  )
}
