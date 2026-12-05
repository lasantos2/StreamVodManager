import type { ReactNode } from 'react'
import type { AccountState, PostRecord, SocialPlatform } from '@shared/types'
import { dateShort, relativeTime } from '../format'
import { Button, Empty, Pill } from './ui'

const LABEL: Record<SocialPlatform, string> = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' }
const PLATFORMS: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']

function count(value: number | undefined): string {
  if (value === undefined || value === null) return '—'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

interface PublishPostsProps {
  posts: PostRecord[]
  accounts: AccountState[]
  onRefresh: (platforms?: SocialPlatform[]) => void | Promise<void>
  onRemove: (id: string) => void
  onOpen: (url: string) => void
}

export function PublishPosts({ posts, accounts, onRefresh, onRemove, onOpen }: PublishPostsProps): ReactNode {
  const connectedPlatforms = PLATFORMS.filter((platform) => posts.some((post) => post.platform === platform))
  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>Published posts</h2>
          <p className="muted small">
            Metrics come straight from each platform and are only refreshed when you ask — the platforms update them on their own schedule.
          </p>
        </div>
        <div className="row">
          {connectedPlatforms.map((platform) => (
            <Button key={platform} size="sm" variant="ghost" onClick={() => void onRefresh([platform])} title={`Refresh ${LABEL[platform]} metrics`}>
              {LABEL[platform]}
            </Button>
          ))}
          <Button size="sm" variant="subtle" onClick={() => void onRefresh()} disabled={posts.length === 0}>
            Refresh metrics
          </Button>
        </div>
      </header>

      {posts.length === 0 ? (
        <Empty
          icon="↗"
          title="Nothing published yet"
          body="Once a post goes through, it shows up here with its views, likes, comments and shares."
        />
      ) : (
        <div className="posts-table-wrap">
          <table className="posts-table">
            <thead>
              <tr>
                <th>Platform</th>
                <th>Post</th>
                <th>Posted</th>
                <th className="num">Views</th>
                <th className="num">Likes</th>
                <th className="num">Comments</th>
                <th className="num">Shares</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {posts.map((post) => {
                const account = accounts.find((item) => item.platform === post.platform)
                return (
                  <tr key={post.id}>
                    <td>
                      <span className={`platform-badge platform-${post.platform}`}>{LABEL[post.platform]}</span>
                    </td>
                    <td className="post-cell">
                      <div className="post-caption" title={post.caption}>
                        {post.caption || '(no caption)'}
                      </div>
                      <div className="muted xs">
                        {post.fileName}
                        {account?.displayName ? ` · ${account.displayName}` : ''}
                      </div>
                      {post.metricsError ? <div className="small text-warn">{post.metricsError}</div> : null}
                    </td>
                    <td className="muted small">{dateShort(post.publishedAt)}</td>
                    <td className="num">{count(post.metrics?.views)}</td>
                    <td className="num">{count(post.metrics?.likes)}</td>
                    <td className="num">{count(post.metrics?.comments)}</td>
                    <td className="num">{count(post.metrics?.shares)}</td>
                    <td className="muted small">{post.metricsAt ? relativeTime(post.metricsAt) : 'not fetched'}</td>
                    <td>
                      <div className="row">
                        {post.metricsError ? <Pill tone="warn">check</Pill> : null}
                        {post.postUrl ? (
                          <Button size="sm" variant="ghost" onClick={() => onOpen(post.postUrl as string)}>
                            open
                          </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={() => onRemove(post.id)} title="Remove the local record (the post stays online)">
                          remove
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
