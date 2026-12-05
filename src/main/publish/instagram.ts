/**
 * Instagram Reels adapter, with the two ways Meta lets an app reach Instagram:
 *
 *  - `instagram` — "Instagram API with Instagram login": authorize on
 *    instagram.com, tokens from api.instagram.com, Graph at graph.instagram.com.
 *  - `facebook`  — "Instagram API (Unified Login)" through Facebook Login for
 *    Business: authorize on facebook.com with a login *configuration* id,
 *    tokens from graph.facebook.com, and the Instagram account reached through
 *    the Facebook Page it is linked to.
 *
 * Publishing and insights are the same Instagram Graph calls in both modes.
 */
import type { PostMetrics, PostRecord } from '@shared/types'
import { buildAuthorizeUrl } from '../../core/publish/oauth.mts'
import { INSTAGRAM_GRAPH, instagramContainerParams, instagramContainerState } from '../../core/publish/plans.mts'
import { describeMetaOAuthError } from '../../core/publish/meta-errors.mts'
import type { Credentials, PlatformAdapter, Profile, PublishContext, PublishInput, PublishResult, VerifyResult } from './adapters'
import { bearer, describeBody, formBody, HttpError, requestJson, sleep } from './http.ts'

const IG_SCOPES = ['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_insights']

const IG_LOGIN = {
  authorize: 'https://www.instagram.com/oauth/authorize',
  token: 'https://api.instagram.com/oauth/access_token',
  longLived: 'https://graph.instagram.com/access_token',
  refresh: 'https://graph.instagram.com/refresh_access_token',
  graph: INSTAGRAM_GRAPH
}

const FB_LOGIN = {
  authorize: 'https://www.facebook.com/v23.0/dialog/oauth',
  token: 'https://graph.facebook.com/v23.0/oauth/access_token',
  graph: 'https://graph.facebook.com/v23.0'
}

type LoginMode = NonNullable<Credentials['loginMode']>

export function instagramLoginMode(creds: Credentials): LoginMode {
  return creds.loginMode === 'facebook' || creds.configId ? 'facebook' : 'instagram'
}

function graphHost(creds: Credentials): string {
  return instagramLoginMode(creds) === 'facebook' ? FB_LOGIN.graph : IG_LOGIN.graph
}

interface ShortToken {
  access_token: string
  user_id?: string | number
  permissions?: string
  expires_in?: number
}

interface LongToken {
  access_token: string
  expires_in?: number
}

interface IgProfile {
  id?: string
  user_id?: string
  username?: string
  account_type?: string
  profile_picture_url?: string
}

interface IgContainer {
  id?: string
}

interface IgStatus {
  status_code?: string
  status?: string
}

interface IgInsights {
  data?: Array<{ name?: string; values?: Array<{ value?: number }> }>
}

interface FbBusinesses {
  data?: Array<{ id?: string; name?: string }>
}

interface FbInstagramAccounts {
  data?: Array<{ id?: string; username?: string; profile_picture_url?: string }>
}

interface FbPages {
  data?: Array<{
    id?: string
    name?: string
    instagram_business_account?: { id?: string; username?: string; profile_picture_url?: string }
  }>
}

async function longLivedInstagram(creds: Credentials, shortToken: string): Promise<LongToken | null> {
  const url = new URL(IG_LOGIN.longLived)
  url.searchParams.set('grant_type', 'ig_exchange_token')
  url.searchParams.set('client_secret', creds.clientSecret ?? '')
  url.searchParams.set('access_token', shortToken)
  try {
    return await requestJson<LongToken>(url.toString())
  } catch {
    // Development accounts sometimes cannot exchange; the 1-hour token still works.
    return null
  }
}

async function longLivedFacebook(creds: Credentials, token: string): Promise<LongToken> {
  const url = new URL(FB_LOGIN.token)
  url.searchParams.set('grant_type', 'fb_exchange_token')
  url.searchParams.set('client_id', creds.clientId)
  url.searchParams.set('client_secret', creds.clientSecret ?? '')
  url.searchParams.set('fb_exchange_token', token)
  return requestJson<LongToken>(url.toString())
}

/**
 * Finds the Instagram account behind a Facebook-login token. Three routes, in
 * order: the Instagram graph (configurations that are "Instagram Login
 * Compatible" hand back a token that works there), the Facebook Page link, and
 * finally the Business portfolio.
 */
async function discoverInstagramAccount(token: string): Promise<Profile> {
  const attempts: string[] = []
  let pageCount = -1
  let instagramRejectedToken = false
  let businessPermissionMissing = false

  try {
    const me = await requestJson<IgProfile>(`${IG_LOGIN.graph}/me?fields=user_id,username,account_type,profile_picture_url`, {
      headers: bearer(token)
    })
    const id = me.user_id ?? me.id
    if (id) {
      return { id, name: me.username ?? 'Instagram account', avatarUrl: me.profile_picture_url, graphHost: IG_LOGIN.graph }
    }
    attempts.push('graph.instagram.com/me returned no account id')
  } catch (err) {
    const text = errorText(err)
    if (/cannot parse access token|invalid oauth access token/i.test(text)) instagramRejectedToken = true
    attempts.push(`graph.instagram.com/me: ${text.slice(0, 120)}`)
  }

  try {
    const pages = await requestJson<FbPages>(
      `${FB_LOGIN.graph}/me/accounts?fields=name,instagram_business_account{id,username,profile_picture_url}&limit=100`,
      { headers: bearer(token) }
    )
    pageCount = pages.data?.length ?? 0
    const withInstagram = (pages.data ?? []).find((page) => page.instagram_business_account?.id)
    if (withInstagram?.instagram_business_account) {
      const account = withInstagram.instagram_business_account
      return {
        id: account.id as string,
        name: account.username ?? withInstagram.name ?? 'Instagram account',
        avatarUrl: account.profile_picture_url,
        graphHost: FB_LOGIN.graph
      }
    }
    attempts.push(`/me/accounts returned ${pageCount} page(s), none with a linked Instagram account`)
  } catch (err) {
    const text = errorText(err)
    if (/missing permission|#100/i.test(text)) businessPermissionMissing = true
    attempts.push(`/me/accounts: ${text.slice(0, 120)}`)
  }

  try {
    const businesses = await requestJson<FbBusinesses>(`${FB_LOGIN.graph}/me/businesses?fields=id,name&limit=50`, {
      headers: bearer(token)
    })
    for (const business of businesses.data ?? []) {
      if (!business.id) continue
      const accounts = await requestJson<FbInstagramAccounts>(
        `${FB_LOGIN.graph}/${business.id}/instagram_accounts?fields=id,username,profile_picture_url&limit=50`,
        { headers: bearer(token) }
      )
      const account = (accounts.data ?? []).find((item) => item.id)
      if (account?.id) {
        return {
          id: account.id,
          name: account.username ?? business.name ?? 'Instagram account',
          avatarUrl: account.profile_picture_url,
          graphHost: FB_LOGIN.graph
        }
      }
    }
    attempts.push('no Instagram accounts found in your business portfolios')
  } catch (err) {
    const text = errorText(err)
    if (/missing permission|#100/i.test(text)) businessPermissionMissing = true
    attempts.push(`/me/businesses: ${text.slice(0, 120)}`)
  }

  // Turn the three findings into one instruction the user can act on.
  const notes: string[] = []
  if (instagramRejectedToken) {
    notes.push('the Instagram graph refused the token, so this login handed back a Facebook token (normal for this method)')
  }
  if (pageCount === 0) {
    notes.push('your Facebook user has no Pages, and this login method finds the Instagram account through a Page')
  }
  if (businessPermissionMissing) {
    notes.push('the business-portfolio route needs the business_management permission, which this login configuration does not grant')
  }
  const advice =
    pageCount === 0
      ? 'Fix it on Meta’s side: link the Instagram account to a Facebook Page (Instagram app → Settings → Account type and tools → Sharing to other apps / linked accounts), add that Page to the Facebook Login configuration, then connect again. No Facebook Page? Use “Instagram login” instead — that method needs no Page.'
      : 'Check that the Instagram account is a professional (Business/Creator) account linked to a Page or Business portfolio that the login configuration includes — or switch “Login method” to “Instagram login”.'

  throw new Error(
    `No Instagram account could be found behind this login. Tried: ${attempts.join(' · ')}.` +
      (notes.length > 0 ? ` Diagnosis: ${notes.join('; ')}.` : '') +
      ` ${advice}`
  )
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const instagramAdapter: PlatformAdapter = {
  platform: 'instagram',
  label: 'Instagram',
  port: 51236,
  allowAnyPort: false,
  usesPkce: false,
  scopes: IG_SCOPES,
  note: 'Instagram needs a professional (Business or Creator) account and a public HTTPS link. Either log in with Instagram directly, or — if your Meta app uses Facebook Login for Business — with a login configuration that includes the Instagram assets.',

  authorize(creds, redirectUri, state) {
    if (instagramLoginMode(creds) === 'facebook') {
      return buildAuthorizeUrl(FB_LOGIN.authorize, {
        client_id: creds.clientId,
        config_id: creds.configId,
        redirect_uri: redirectUri,
        response_type: 'code',
        state
      })
    }
    return buildAuthorizeUrl(IG_LOGIN.authorize, {
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: IG_SCOPES.join(','),
      state
    })
  },

  async exchange(creds, input) {
    if (instagramLoginMode(creds) === 'facebook') {
      const url = new URL(FB_LOGIN.token)
      url.searchParams.set('client_id', creds.clientId)
      url.searchParams.set('client_secret', creds.clientSecret ?? '')
      url.searchParams.set('redirect_uri', input.redirectUri)
      url.searchParams.set('code', input.code)
      const short = await requestJson<ShortToken>(url.toString()).catch((err: unknown) => {
        throw new Error(describeMetaOAuthError(errorText(err), { redirectUri: input.redirectUri, mode: 'facebook' }))
      })
      const long = await longLivedFacebook(creds, short.access_token).catch(() => null)
      return {
        accessToken: long?.access_token ?? short.access_token,
        expiresAt: Date.now() + (long?.expires_in ?? 3600) * 1000,
        scopes: IG_SCOPES,
        accountId: undefined
      }
    }

    const short = await requestJson<ShortToken>(IG_LOGIN.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        grant_type: 'authorization_code',
        redirect_uri: input.redirectUri,
        code: input.code
      })
    }).catch((err: unknown) => {
      throw new Error(describeMetaOAuthError(errorText(err), { redirectUri: input.redirectUri, mode: 'instagram' }))
    })
    const long = await longLivedInstagram(creds, short.access_token)
    return {
      accessToken: long?.access_token ?? short.access_token,
      expiresAt: Date.now() + (long?.expires_in ?? 3600) * 1000,
      scopes: IG_SCOPES,
      accountId: short.user_id ? String(short.user_id) : undefined
    }
  },

  async refresh(creds, token) {
    if (instagramLoginMode(creds) === 'facebook') {
      const long = await longLivedFacebook(creds, token.accessToken)
      return { ...token, accessToken: long.access_token, expiresAt: long.expires_in ? Date.now() + long.expires_in * 1000 : undefined }
    }
    const url = new URL(IG_LOGIN.refresh)
    url.searchParams.set('grant_type', 'ig_refresh_token')
    url.searchParams.set('access_token', token.accessToken)
    try {
      const json = await requestJson<LongToken>(url.toString())
      return { ...token, accessToken: json.access_token, expiresAt: json.expires_in ? Date.now() + json.expires_in * 1000 : undefined }
    } catch {
      const reExchanged = await longLivedInstagram(creds, token.accessToken)
      if (reExchanged) {
        return {
          ...token,
          accessToken: reExchanged.access_token,
          expiresAt: reExchanged.expires_in ? Date.now() + reExchanged.expires_in * 1000 : undefined
        }
      }
      throw new Error('The Instagram session expired — connect the account again.')
    }
  },

  async profile(creds, token): Promise<Profile> {
    if (instagramLoginMode(creds) === 'facebook') {
      return discoverInstagramAccount(token.accessToken)
    }
    const json = await requestJson<IgProfile>(`${IG_LOGIN.graph}/me?fields=user_id,username,account_type,profile_picture_url`, {
      headers: bearer(token.accessToken)
    })
    const id = json.user_id ?? json.id ?? token.accountId ?? 'me'
    return { id, name: json.username ?? 'Instagram account', avatarUrl: json.profile_picture_url }
  },

  async publish(creds, token, input: PublishInput, ctx: PublishContext): Promise<PublishResult> {
    const graph = token.graphHost ?? graphHost(creds)
    let userId = token.accountId ?? ''
    if (!userId) {
      userId = (await this.profile(creds, token)).id
    }

    let videoUrl = input.target.videoUrl?.trim() ?? ''
    if (!videoUrl) {
      ctx.onProgress(5, 'uploading the clip for Instagram', 'uploading')
      videoUrl = await input.hostVideo((percent) => ctx.onProgress(5 + percent * 0.15, 'uploading the clip for Instagram', 'uploading'))
    }
    if (!/^https:\/\//i.test(videoUrl)) throw new Error('Instagram needs a public HTTPS link for the video.')

    ctx.onProgress(25, 'creating the Instagram reel', 'uploading')
    const container = await requestJson<IgContainer>(`${graph}/${userId}/media`, {
      method: 'POST',
      headers: { ...bearer(token.accessToken), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody(
        instagramContainerParams({
          caption: input.target.caption,
          videoUrl,
          shareToFeed: input.target.shareToFeed
        })
      ).toString(),
      signal: ctx.signal
    })
    if (!container.id) throw new Error('Instagram did not return a container id.')

    for (let attempt = 0; attempt < 100; attempt += 1) {
      await sleep(3000, ctx.signal)
      const status = await requestJson<IgStatus>(`${graph}/${container.id}?fields=status_code,status`, {
        headers: bearer(token.accessToken),
        signal: ctx.signal
      })
      const state = instagramContainerState(status.status_code)
      if (state === 'error') {
        throw new Error(`Instagram could not process the video: ${status.status ?? status.status_code ?? 'unknown error'}`)
      }
      if (state === 'ready') break
      ctx.onProgress(
        40 + Math.min(35, attempt),
        `Instagram is processing the video (${(status.status_code ?? 'IN_PROGRESS').toLowerCase()})`,
        'processing'
      )
      if (attempt === 99) throw new Error('Instagram did not finish processing the video in time.')
    }

    ctx.onProgress(80, 'publishing the reel', 'processing')
    const published = await requestJson<IgContainer>(`${graph}/${userId}/media_publish`, {
      method: 'POST',
      headers: { ...bearer(token.accessToken), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody({ creation_id: container.id }).toString(),
      signal: ctx.signal
    })
    if (!published.id) throw new Error('Instagram did not return a media id.')

    let postUrl: string | undefined
    try {
      const permalink = await requestJson<{ permalink?: string }>(`${graph}/${published.id}?fields=permalink`, {
        headers: bearer(token.accessToken)
      })
      postUrl = permalink.permalink
    } catch {
      postUrl = undefined
    }
    ctx.onProgress(100, 'published to Instagram', 'processing')
    return { postId: published.id, postUrl }
  },

  async verifyPosts(creds, token, records: PostRecord[]): Promise<Map<string, VerifyResult>> {
    const graph = token.graphHost ?? graphHost(creds)
    const result = new Map<string, VerifyResult>()
    for (const record of records) {
      try {
        const media = await requestJson<{ id?: string; permalink?: string }>(`${graph}/${record.postId}?fields=id,permalink`, {
          headers: bearer(token.accessToken)
        })
        result.set(record.postId, { ok: Boolean(media.id), url: media.permalink })
      } catch {
        result.set(record.postId, { ok: false, note: 'Instagram did not return this media' })
      }
    }
    return result
  },

  async analytics(creds, token, records: PostRecord[]): Promise<Map<string, PostMetrics>> {
    const graph = token.graphHost ?? graphHost(creds)
    const map = new Map<string, PostMetrics>()
    const metricSets = ['views,likes,comments,shares,saved', 'views,likes,comments']
    for (const record of records) {
      let lastError: unknown = null
      for (const metrics of metricSets) {
        try {
          const json = await requestJson<IgInsights>(`${graph}/${record.postId}/insights?metric=${metrics}`, {
            headers: bearer(token.accessToken)
          })
          const values = new Map<string, number | undefined>()
          for (const metric of json.data ?? []) {
            if (metric.name) values.set(metric.name, metric.values?.[0]?.value)
          }
          map.set(record.postId, {
            views: values.get('views') ?? values.get('plays'),
            likes: values.get('likes'),
            comments: values.get('comments'),
            shares: values.get('shares'),
            saves: values.get('saved')
          })
          lastError = null
          break
        } catch (err) {
          lastError = err
          if (err instanceof HttpError && err.status === 400) continue
          throw err
        }
      }
      if (lastError) {
        const detail = lastError instanceof HttpError ? describeBody(lastError.body, lastError.message) : (lastError as Error).message
        throw new Error(`Instagram insights failed: ${detail}`)
      }
    }
    return map
  }
}
