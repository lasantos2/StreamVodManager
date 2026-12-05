#!/usr/bin/env node
/**
 * Adapter request tests with a stubbed `fetch`: proves that the YouTube, TikTok
 * and Instagram adapters send the right URLs, headers and bodies, follow the
 * resume/polling flows and parse analytics — without any credentials.
 *
 *   npm run e2e-adapters
 */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { youtubeAdapter } from '../src/main/publish/youtube.ts'
import { tiktokAdapter } from '../src/main/publish/tiktok.ts'
import { instagramAdapter } from '../src/main/publish/instagram.ts'
import type { PublishContext, PublishInput, TokenSet } from '../src/main/publish/adapters.ts'
import type { PostRecord, PublishTargetInput } from '../src/shared/types.ts'

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: string
  bytes: number
}

let checks = 0
function check(condition: unknown, message: string): void {
  checks += 1
  assert.ok(condition, message)
}
function equal<T>(actual: T, expected: T, message: string): void {
  checks += 1
  assert.deepEqual(actual, expected, message)
}

let calls: Call[] = []
let respond: (call: Call) => Response = () => new Response('{}', { status: 200 })

const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
  const headers: Record<string, string> = {}
  new Headers(init.headers ?? undefined).forEach((value, key) => {
    headers[key.toLowerCase()] = value
  })
  let body = ''
  let bytes = 0
  if (init.body) {
    const buffer = await new Response(init.body as never).arrayBuffer()
    bytes = buffer.byteLength
    body = Buffer.from(buffer).toString('utf8')
  }
  const call: Call = { url, method: (init.method ?? 'GET').toUpperCase(), headers, body, bytes }
  calls.push(call)
  return respond(call)
}) as typeof fetch

const token: TokenSet = { accessToken: 'access-token', accountId: 'acct-1' }
const creds = { clientId: 'client-id', clientSecret: 'client-secret' }

function target(platform: PublishTargetInput['platform'], extra: Partial<PublishTargetInput> = {}): PublishTargetInput {
  return { platform, enabled: true, title: 'My title', caption: 'insane clutch #shorts', privacy: 'public', ...extra }
}

function context(): PublishContext & { phases: string[] } {
  const phases: string[] = []
  return {
    phases,
    signal: new AbortController().signal,
    onProgress: (_percent, phase) => {
      phases.push(phase)
    }
  }
}

const videoPath = join(tmpdir(), `svm-adapter-${Date.now()}.mp4`)
const videoBytes = Buffer.alloc(1_000_000, 7)
await writeFile(videoPath, videoBytes)

function input(extra: Partial<PublishInput> = {}): PublishInput {
  return {
    filePath: videoPath,
    fileName: 'clip.mp4',
    sizeBytes: videoBytes.length,
    target: target('youtube'),
    accountName: 'teststreamer',
    hostVideo: async () => {
      throw new Error('hostVideo should not be called when a URL is pinned')
    },
    ...extra
  }
}

// ---------------------------------------------------------------------------
// YouTube: init -> PUT -> video id; and the 308 resume path
// ---------------------------------------------------------------------------
{
  calls = []
  respond = (call) => {
    if (call.method === 'POST' && call.url.includes('/upload/youtube/v3/videos')) {
      return new Response('', { status: 200, headers: { location: 'https://upload.example/yt-session' } })
    }
    if (call.method === 'PUT' && call.url === 'https://upload.example/yt-session') {
      return new Response(JSON.stringify({ id: 'yt123', snippet: { title: 'My title' } }), { status: 201 })
    }
    return new Response('{}', { status: 404 })
  }
  const ctx = context()
  const result = await youtubeAdapter.publish(creds, token, input({ target: target('youtube', { privacy: 'unlisted', tags: ['shorts'] }) }), ctx)

  equal(calls.length, 2, 'YouTube upload is init + one PUT')
  check(calls[0]!.url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos'), 'resumable upload endpoint used')
  equal(calls[0]!.headers.authorization, 'Bearer access-token', 'bearer token sent')
  equal(calls[0]!.headers['x-upload-content-length'], String(videoBytes.length), 'upload length announced')
  const initBody = JSON.parse(calls[0]!.body) as { snippet: { title: string; tags: string[] }; status: { privacyStatus: string } }
  equal(initBody.snippet.title, 'My title', 'title in the init body')
  equal(initBody.snippet.tags, ['shorts'], 'tags in the init body')
  equal(initBody.status.privacyStatus, 'unlisted', 'privacy mapped for YouTube')
  equal(calls[1]!.headers['content-length'], String(videoBytes.length), 'PUT sends the exact length')
  equal(calls[1]!.bytes, videoBytes.length, 'PUT body is the whole file')
  equal(result.postId, 'yt123', 'video id returned')
  equal(result.postUrl, 'https://youtube.com/shorts/yt123', 'shorts URL built')
  check(result.thumbnailUrl?.includes('yt123'), 'thumbnail URL built')
}

{
  calls = []
  let putCount = 0
  respond = (call) => {
    if (call.method === 'POST') return new Response('', { status: 200, headers: { location: 'https://upload.example/yt-resume' } })
    putCount += 1
    if (putCount === 1) return new Response('', { status: 308, headers: { range: 'bytes=0-399999' } })
    return new Response(JSON.stringify({ id: 'yt456' }), { status: 201 })
  }
  const result = await youtubeAdapter.publish(creds, token, input(), context())
  const putCalls = calls.filter((call) => call.method === 'PUT')
  equal(putCalls.length, 2, 'a 308 triggers one resumed PUT')
  equal(putCalls[1]!.headers['content-range'], `bytes 400000-${videoBytes.length - 1}/${videoBytes.length}`, 'resume starts at the right byte')
  equal(result.postId, 'yt456', 'resumed upload still returns the id')
}

// ---------------------------------------------------------------------------
// TikTok: init -> chunked PUT -> status polling (published and inbox variants)
// ---------------------------------------------------------------------------
{
  calls = []
  respond = (call) => {
    if (call.url.includes('/post/publish/video/init/')) {
      return new Response(
        JSON.stringify({ data: { publish_id: 'pub-1', upload_url: 'https://upload.example/tt' }, error: { code: 'ok' } }),
        { status: 200 }
      )
    }
    if (call.method === 'PUT') return new Response('', { status: 201 })
    if (call.url.includes('/post/publish/status/fetch/')) {
      // Written as raw JSON so the 19-digit post id survives (a JS number literal would round it).
      return new Response(
        '{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7300000000000000001]},"error":{"code":"ok"}}',
        { status: 200 }
      )
    }
    return new Response('{}', { status: 404 })
  }
  const ctx = context()
  const result = await tiktokAdapter.publish(
    creds,
    token,
    input({ target: target('tiktok', { privacy: 'friends', disableComments: true, coverTimeMs: 2500 }) }),
    ctx
  )
  const init = JSON.parse(calls[0]!.body) as {
    post_info: { title: string; privacy_level: string; disable_comment: boolean; video_cover_timestamp_ms: number }
    source_info: { source: string; video_size: number; chunk_size: number; total_chunk_count: number }
  }
  equal(init.post_info.privacy_level, 'MUTUAL_FOLLOW_FRIENDS', 'TikTok privacy mapped')
  equal(init.post_info.disable_comment, true, 'comment flag sent')
  equal(init.post_info.video_cover_timestamp_ms, 2500, 'cover timestamp sent')
  equal(init.source_info.source, 'FILE_UPLOAD', 'file upload source used')
  equal(init.source_info.video_size, videoBytes.length, 'video size sent')
  equal(init.source_info.chunk_size, videoBytes.length, 'small files go up as one chunk')
  equal(init.source_info.total_chunk_count, 1, 'one chunk for a small file')
  const put = calls.find((call) => call.method === 'PUT')!
  equal(put.headers['content-range'], `bytes 0-${videoBytes.length - 1}/${videoBytes.length}`, 'chunk range sent')
  equal(put.bytes, videoBytes.length, 'chunk body sent')
  equal(result.postId, '7300000000000000001', 'published video id captured')
  equal(result.postUrl, 'https://www.tiktok.com/@teststreamer/video/7300000000000000001', 'TikTok URL built from the account name')
}

{
  calls = []
  respond = (call) => {
    if (call.url.includes('/post/publish/video/init/')) {
      return new Response(JSON.stringify({ data: { publish_id: 'pub-2', upload_url: 'https://upload.example/tt2' }, error: { code: 'ok' } }), { status: 200 })
    }
    if (call.method === 'PUT') return new Response('', { status: 201 })
    return new Response(JSON.stringify({ data: { status: 'SEND_TO_USER_INBOX' }, error: { code: 'ok' } }), { status: 200 })
  }
  const result = await tiktokAdapter.publish(creds, token, input({ target: target('tiktok') }), context())
  check(result.note?.includes('inbox'), 'unaudited inbox posts explain themselves')
}

// ---------------------------------------------------------------------------
// Instagram: container -> status -> publish -> permalink
// ---------------------------------------------------------------------------
{
  calls = []
  respond = (call) => {
    if (call.url.includes('/media') && call.method === 'POST' && !call.url.includes('media_publish')) {
      return new Response(JSON.stringify({ id: 'container-1' }), { status: 200 })
    }
    if (call.url.includes('container-1') && call.method === 'GET') {
      return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 })
    }
    if (call.url.includes('media_publish') && call.method === 'POST') {
      return new Response(JSON.stringify({ id: 'media-1' }), { status: 200 })
    }
    if (call.url.includes('media-1') && call.method === 'GET') {
      return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/reel/abc/' }), { status: 200 })
    }
    return new Response('{}', { status: 404 })
  }
  const result = await instagramAdapter.publish(
    creds,
    { ...token, accountId: '17841400000000000' },
    input({ target: target('instagram', { videoUrl: 'https://files.catbox.moe/abc.mp4', shareToFeed: false }) }),
    context()
  )
  const container = calls.find((call) => call.method === 'POST' && call.url.endsWith('/media'))!
  const params = new URLSearchParams(container.body)
  equal(params.get('media_type'), 'REELS', 'reels container requested')
  equal(params.get('video_url'), 'https://files.catbox.moe/abc.mp4', 'public video URL used')
  equal(params.get('share_to_feed'), 'false', 'share_to_feed honoured')
  const publish = calls.find((call) => call.url.includes('media_publish'))!
  equal(new URLSearchParams(publish.body).get('creation_id'), 'container-1', 'creation id published')
  equal(result.postId, 'media-1', 'media id returned')
  equal(result.postUrl, 'https://www.instagram.com/reel/abc/', 'permalink captured')
}

{
  calls = []
  respond = (call) => {
    if (call.url.includes('/media') && call.method === 'POST') return new Response(JSON.stringify({ id: 'c2' }), { status: 200 })
    if (call.url.includes('c2') && call.method === 'GET') return new Response(JSON.stringify({ status_code: 'ERROR', status: 'Invalid video' }), { status: 200 })
    return new Response('{}', { status: 200 })
  }
  await assert.rejects(
    instagramAdapter.publish(creds, token, input({ target: target('instagram', { videoUrl: 'https://x/y.mp4' }) }), context()),
    /Invalid video/,
    'a failed container reports the platform message'
  )
}

// hostVideo is used when no URL is pinned
{
  calls = []
  respond = (call) => {
    if (call.url.includes('/media') && call.method === 'POST') return new Response(JSON.stringify({ id: 'c3' }), { status: 200 })
    if (call.url.includes('c3') && call.method === 'GET') return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 })
    if (call.url.includes('media_publish')) return new Response(JSON.stringify({ id: 'm3' }), { status: 200 })
    return new Response('{}', { status: 200 })
  }
  let hosted = false
  await instagramAdapter.publish(creds, token, input({ target: target('instagram'), hostVideo: async () => { hosted = true; return 'https://files.catbox.moe/uploaded.mp4' } }), context())
  check(hosted, 'the clip is hosted when no URL is pinned')
  const container = calls.find((call) => call.url.endsWith('/media'))!
  equal(new URLSearchParams(container.body).get('video_url'), 'https://files.catbox.moe/uploaded.mp4', 'hosted URL used for the container')
}

// ---------------------------------------------------------------------------
// Instagram via Facebook Login for Business (the "unified login" variant)
// ---------------------------------------------------------------------------
{
  const fbCreds = {
    clientId: '4484683105008681',
    clientSecret: 'fb-app-secret',
    configId: '1500121462074540',
    loginMode: 'facebook' as const
  }
  const authorizeUrl = new URL(instagramAdapter.authorize(fbCreds, 'https://tunnel.example/callback', 'state-1'))
  equal(`${authorizeUrl.origin}${authorizeUrl.pathname}`, 'https://www.facebook.com/v23.0/dialog/oauth', 'facebook login dialog used')
  equal(authorizeUrl.searchParams.get('client_id'), '4484683105008681', 'facebook app id sent')
  equal(authorizeUrl.searchParams.get('config_id'), '1500121462074540', 'login configuration id sent')
  equal(authorizeUrl.searchParams.get('redirect_uri'), 'https://tunnel.example/callback', 'tunnel redirect used')
  equal(authorizeUrl.searchParams.get('response_type'), 'code', 'code flow used')
  equal(authorizeUrl.searchParams.get('state'), 'state-1', 'state sent')
  check(!authorizeUrl.searchParams.get('scope'), 'a configuration login sends no scopes')

  const plainUrl = new URL(instagramAdapter.authorize({ clientId: '123456789012345', clientSecret: 's' }, 'https://x/callback', 'st'))
  equal(plainUrl.origin, 'https://www.instagram.com', 'instagram login still uses instagram.com')
  equal(
    plainUrl.searchParams.get('scope'),
    'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights',
    'instagram login sends its scopes'
  )

  calls = []
  respond = (call) => {
    if (call.url.includes('/oauth/access_token') && call.url.includes('code=the-code')) {
      return new Response(JSON.stringify({ access_token: 'short-token', expires_in: 3600 }), { status: 200 })
    }
    if (call.url.includes('grant_type=fb_exchange_token')) {
      return new Response(JSON.stringify({ access_token: 'long-token', expires_in: 5_184_000 }), { status: 200 })
    }
    if (call.url.includes('/me/accounts')) {
      return new Response(
        JSON.stringify({
          data: [
            { id: 'page-1', name: 'My Page', instagram_business_account: { id: '17841400000000000', username: 'teststreamer', profile_picture_url: 'https://x/p.jpg' } }
          ]
        }),
        { status: 200 }
      )
    }
    if (call.url.includes('/me?fields=id,name')) {
      return new Response(JSON.stringify({ id: 'fb-user', name: 'Test User' }), { status: 200 })
    }
    if (call.url.includes('/media_publish')) return new Response(JSON.stringify({ id: 'media-fb' }), { status: 200 })
    if (call.url.includes('/media') && call.method === 'POST') return new Response(JSON.stringify({ id: 'container-fb' }), { status: 200 })
    if (call.url.includes('container-fb')) return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 })
    if (call.url.includes('media-fb')) return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/reel/fb/' }), { status: 200 })
    return new Response('{}', { status: 404 })
  }

  const exchange = await instagramAdapter.exchange(fbCreds, { code: 'the-code', redirectUri: 'https://tunnel.example/callback' })
  equal(exchange.accessToken, 'long-token', 'the short-lived token is exchanged for a long-lived one')
  const exchangeCall = calls.find((call) => call.url.includes('code=the-code'))!
  check(exchangeCall.url.includes('client_secret=fb-app-secret'), 'app secret sent on exchange')
  check(exchangeCall.url.includes('redirect_uri='), 'redirect uri sent on exchange')

  const profile = await instagramAdapter.profile(fbCreds, exchange)
  equal(profile.id, '17841400000000000', 'the linked Instagram business account is discovered')
  equal(profile.name, 'teststreamer', 'the Instagram username is used')

  const published = await instagramAdapter.publish(
    fbCreds,
    { ...exchange, accountId: profile.id },
    input({ target: target('instagram', { videoUrl: 'https://files.catbox.moe/fb.mp4' }) }),
    context()
  )
  const container = calls.find((call) => call.method === 'POST' && call.url.endsWith('/17841400000000000/media'))!
  check(container.url.startsWith('https://graph.facebook.com/v23.0/'), 'publishing goes through graph.facebook.com')
  equal(new URLSearchParams(container.body).get('media_type'), 'REELS', 'reels container requested through facebook graph')
  equal(new URLSearchParams(container.body).get('video_url'), 'https://files.catbox.moe/fb.mp4', 'video url sent')
  equal(published.postId, 'media-fb', 'media id captured in facebook mode')
  equal(published.postUrl, 'https://www.instagram.com/reel/fb/', 'permalink captured in facebook mode')
}

// Instagram-compatible token: the Instagram graph is tried first, no Page needed
{
  calls = []
  respond = (call) => {
    if (call.url.includes('graph.instagram.com/v23.0/me')) {
      return new Response(
        JSON.stringify({ user_id: '17841400000000042', username: 'igcompatible', profile_picture_url: 'https://x/i.jpg' }),
        { status: 200 }
      )
    }
    if (call.url.includes('/me/accounts')) return new Response(JSON.stringify({ data: [] }), { status: 200 })
    if (call.url.includes('media_publish')) return new Response(JSON.stringify({ id: 'media-ig' }), { status: 200 })
    if (call.url.includes('container-ig')) return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 })
    if (call.method === 'POST' && call.url.includes('/media')) {
      return new Response(JSON.stringify({ id: 'container-ig' }), { status: 200 })
    }
    if (call.url.includes('media-ig')) return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/reel/ig/' }), { status: 200 })
    return new Response('{}', { status: 404 })
  }
  const fbCreds = {
    clientId: '4484683105008681',
    clientSecret: 'fb-app-secret',
    configId: '1500121462074540',
    loginMode: 'facebook' as const
  }
  const discovered = await instagramAdapter.profile(fbCreds, { accessToken: 'fb-token' })
  equal(discovered.id, '17841400000000042', 'the Instagram graph identity is used when the configuration is Instagram-login compatible')
  equal(discovered.graphHost, 'https://graph.instagram.com/v23.0', 'the discovered host is remembered')
  check(
    !calls.some((call) => call.url.includes('/me/businesses')),
    'the business route is not needed once the Instagram graph answers'
  )
  const publishedViaInstagram = await instagramAdapter.publish(
    fbCreds,
    { accessToken: 'fb-token', accountId: discovered.id, graphHost: discovered.graphHost },
    input({ target: target('instagram', { videoUrl: 'https://files.catbox.moe/ig.mp4' }) }),
    context()
  )
  check(
    calls.some((call) => call.url.startsWith('https://graph.instagram.com/v23.0/17841400000000042/media')),
    'publishing follows the discovered host'
  )
  equal(publishedViaInstagram.postId, 'media-ig', 'media id captured through the Instagram graph')
}

// Nothing found: the error explains every route it tried
{
  calls = []
  respond = () => new Response(JSON.stringify({ data: [] }), { status: 200 })
  const fbCreds = { clientId: '4484683105008681', clientSecret: 'fb-app-secret', configId: '1500121462074540', loginMode: 'facebook' as const }
  await assert.rejects(
    instagramAdapter.profile(fbCreds, { accessToken: 'fb-token' }),
    (err: Error) =>
      /Tried:/.test(err.message) &&
      /Instagram login/.test(err.message) &&
      /no Pages/.test(err.message) &&
      /Diagnosis:/.test(err.message),
    'a missing Instagram account lists the attempts, the diagnosis and the fallback'
  )
}

// ---------------------------------------------------------------------------
// verifyPosts: confirm a post exists on the platform
// ---------------------------------------------------------------------------
{
  const records: PostRecord[] = [
    {
      id: 'v1',
      platform: 'youtube',
      postId: 'yt-verified',
      caption: '',
      fileName: 'clip.mp4',
      filePath: videoPath,
      publishedAt: new Date().toISOString()
    }
  ]
  calls = []
  respond = () =>
    new Response(
      JSON.stringify({ items: [{ id: 'yt-verified', status: { privacyStatus: 'private' } }] }),
      { status: 200 }
    )
  const result = await youtubeAdapter.verifyPosts!(creds, token, records)
  const entry = result.get('yt-verified')
  check(entry?.ok === true, 'YouTube verifies an existing video')
  equal(entry?.url, 'https://youtube.com/shorts/yt-verified', 'verify returns the shorts URL')
  check(/private/.test(entry?.note ?? ''), 'the privacy status is reported back')
  check(calls[0]!.url.includes('/videos?part=status,snippet&id=yt-verified'), 'the videos endpoint is queried by id')
}

{
  calls = []
  respond = () => new Response(JSON.stringify({ items: [] }), { status: 200 })
  const result = await youtubeAdapter.verifyPosts!(creds, token, [
    { id: 'v2', platform: 'youtube', postId: 'gone', caption: '', fileName: 'c.mp4', filePath: videoPath, publishedAt: new Date().toISOString() }
  ])
  equal(result.size, 0, 'a video YouTube no longer returns is not verified')
}

{
  calls = []
  respond = () =>
    new Response(
      JSON.stringify({ data: { videos: [{ id: '7300000000000000001', share_url: 'https://tiktok.com/@x/video/1' }] }, error: { code: 'ok' } }),
      { status: 200 }
    )
  const result = await tiktokAdapter.verifyPosts!(creds, token, [
    { id: 'v3', platform: 'tiktok', postId: '7300000000000000001', caption: '', fileName: 'c.mp4', filePath: videoPath, publishedAt: new Date().toISOString() }
  ])
  const entry = result.get('7300000000000000001')
  check(entry?.ok === true, 'TikTok verifies a post through video/query')
  equal(entry?.url, 'https://tiktok.com/@x/video/1', 'TikTok returns the share URL')
}

{
  calls = []
  respond = (call) =>
    call.url.includes('media-ok')
      ? new Response(JSON.stringify({ id: 'media-ok', permalink: 'https://instagram.com/reel/ok/' }), { status: 200 })
      : new Response(JSON.stringify({ error: { message: 'Unsupported get request' } }), { status: 400 })
  const result = await instagramAdapter.verifyPosts!(creds, { ...token, accountId: '17841400000000000' }, [
    { id: 'v4', platform: 'instagram', postId: 'media-ok', caption: '', fileName: 'c.mp4', filePath: videoPath, publishedAt: new Date().toISOString() },
    { id: 'v5', platform: 'instagram', postId: 'media-gone', caption: '', fileName: 'c.mp4', filePath: videoPath, publishedAt: new Date().toISOString() }
  ])
  check(result.get('media-ok')?.ok === true, 'Instagram verifies existing media')
  equal(result.get('media-ok')?.url, 'https://instagram.com/reel/ok/', 'Instagram returns the permalink')
  check(result.get('media-gone')?.ok === false, 'Instagram marks missing media as unverified')
}

// ---------------------------------------------------------------------------
// analytics parsing
// ---------------------------------------------------------------------------
const records: PostRecord[] = [
  {
    id: 'r1',
    platform: 'youtube',
    postId: 'yt123',
    caption: '',
    fileName: 'clip.mp4',
    filePath: videoPath,
    publishedAt: new Date().toISOString()
  }
]
{
  calls = []
  respond = () =>
    new Response(
      JSON.stringify({
        columnHeaders: [{ name: 'video' }, { name: 'views' }, { name: 'likes' }, { name: 'comments' }, { name: 'shares' }],
        rows: [['yt123', 5600, 448, 22, 56]]
      }),
      { status: 200 }
    )
  const metrics = await youtubeAdapter.analytics(creds, token, records)
  equal(metrics.get('yt123'), { views: 5600, likes: 448, comments: 22, shares: 56 }, 'YouTube analytics mapped')
  check(calls[0]!.url.includes('filters=video%3D%3Dyt123'), 'YouTube analytics filtered by video')
}

{
  calls = []
  respond = () =>
    new Response(
      JSON.stringify({
        data: { videos: [{ id: '7300000000000000001', view_count: 10, like_count: 2, comment_count: 1, share_count: 3 }] },
        error: { code: 'ok' }
      }),
      { status: 200 }
    )
  const metrics = await tiktokAdapter.analytics(creds, token, [{ ...records[0]!, platform: 'tiktok', postId: '7300000000000000001' }])
  equal(metrics.get('7300000000000000001'), { views: 10, likes: 2, comments: 1, shares: 3 }, 'TikTok analytics mapped')
}

{
  calls = []
  respond = () =>
    new Response(
      JSON.stringify({
        data: [
          { name: 'views', values: [{ value: 900 }] },
          { name: 'likes', values: [{ value: 80 }] },
          { name: 'comments', values: [{ value: 4 }] },
          { name: 'shares', values: [{ value: 6 }] },
          { name: 'saved', values: [{ value: 9 }] }
        ]
      }),
      { status: 200 }
    )
  const metrics = await instagramAdapter.analytics(creds, token, [{ ...records[0]!, platform: 'instagram', postId: 'media-1' }])
  equal(metrics.get('media-1'), { views: 900, likes: 80, comments: 4, shares: 6, saves: 9 }, 'Instagram insights mapped')
}

globalThis.fetch = realFetch
console.log(`\nAll ${checks} adapter checks passed.`)
