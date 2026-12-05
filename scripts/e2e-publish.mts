#!/usr/bin/env node
/**
 * Headless checks for the publishing layer: OAuth (PKCE, redirect parsing, the
 * loopback listener), TikTok chunk planning, YouTube/Instagram request bodies,
 * multipart framing and composer validation. No network, no credentials.
 *
 *   npm run e2e-publish
 */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  base64Url,
  buildAuthorizeUrl,
  createPkce,
  LoopbackListener,
  parseOAuthDeepLink,
  parseRedirectInput,
  pkceChallenge
} from '../src/core/publish/oauth.mts'
import {
  activePlatforms,
  clampText,
  deriveTitle,
  instagramContainerParams,
  instagramContainerState,
  normalizeRedirectUri,
  resolvePublicRedirect,
  parseTags,
  planTiktokChunks,
  platformWarnings,
  targetIssues,
  TIKTOK_MAX_CHUNK,
  TIKTOK_MIN_CHUNK,
  tiktokInitBody,
  youtubeInitBody,
  youtubeResumeOffset
} from '../src/core/publish/plans.mts'
import { buildMultipart } from '../src/core/publish/multipart.mts'
import { credentialIssues } from '../src/core/publish/credentials.mts'
import { LocalEndpointServer, verifySignature, webhookVerification } from '../src/core/publish/webhooks.mts'
import { describeMetaOAuthError, describeTikTokOAuthError } from '../src/core/publish/meta-errors.mts'
import { createHash } from 'node:crypto'
import type { MediaCheck, PublishTargetInput } from '../src/shared/types.ts'

let checks = 0
function check(condition: unknown, message: string): void {
  checks += 1
  assert.ok(condition, message)
}
function equal<T>(actual: T, expected: T, message: string): void {
  checks += 1
  assert.deepEqual(actual, expected, message)
}

// ---------------------------------------------------------------------------
// PKCE (RFC 7636 appendix B vector)
// ---------------------------------------------------------------------------
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
equal(pkceChallenge(verifier), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', 'PKCE S256 challenge matches the RFC vector')
const pkce = createPkce()
check(/^[A-Za-z0-9_-]{43,128}$/.test(pkce.verifier), 'generated verifier is base64url and long enough')
check(pkceChallenge(pkce.verifier) === pkce.challenge, 'generated challenge matches its verifier')
check(base64Url(Buffer.from([251, 255])) === '-_8', 'base64url uses - and _ without padding')

// ---------------------------------------------------------------------------
// authorize URLs and redirect parsing
// ---------------------------------------------------------------------------
const authUrl = buildAuthorizeUrl('https://example.com/auth', {
  client_id: 'abc',
  scope: 'a b,c',
  redirect_uri: 'http://127.0.0.1:51234/callback',
  state: 'xyz'
})
const parsedAuth = new URL(authUrl)
equal(parsedAuth.searchParams.get('scope'), 'a b,c', 'space and comma survive URL encoding')
equal(parsedAuth.searchParams.get('redirect_uri'), 'http://127.0.0.1:51234/callback', 'redirect URI survives')

equal(parseRedirectInput('http://127.0.0.1:51234/callback?code=abc&state=s1').code, 'abc', 'full redirect URL parsed')
equal(parseRedirectInput('code=abc&state=s1').code, 'abc', 'bare query string parsed')
equal(parseRedirectInput('  abc123def  ').code, 'abc123def', 'pasted code parsed')
const denied = parseRedirectInput('http://127.0.0.1/callback?error=access_denied&error_description=Nope')
equal(denied.error, 'access_denied', 'error code parsed')
equal(denied.errorDescription, 'Nope', 'error description parsed')

// ---------------------------------------------------------------------------
// deep links from the hosted callback page
// ---------------------------------------------------------------------------
{
  const instagram = parseOAuthDeepLink('streamvodmanager://oauth/instagram?code=abc123&state=xyz')
  equal(instagram?.platform, 'instagram', 'deep link names the platform')
  equal(instagram?.code, 'abc123', 'deep link carries the code')
  equal(instagram?.state, 'xyz', 'deep link carries the state')

  equal(parseOAuthDeepLink('streamvodmanager://instagram?code=abc')?.platform, 'instagram', 'host form accepted')
  equal(parseOAuthDeepLink('streamvodmanager://oauth?platform=tiktok&code=abc')?.platform, 'tiktok', 'query form accepted')
  equal(parseOAuthDeepLink('streamvodmanager://oauth/unknown?code=abc')?.platform, undefined, 'unknown platforms are ignored')
  equal(parseOAuthDeepLink('https://example.com/callback?code=abc'), null, 'other schemes are ignored')
  equal(
    parseOAuthDeepLink('streamvodmanager://oauth/instagram?error=access_denied&error_description=Nope')?.errorDescription,
    'Nope',
    'errors arrive through the deep link too'
  )
}

// ---------------------------------------------------------------------------
// loopback listener: real HTTP round-trip, state check, manual paste, timeout
// ---------------------------------------------------------------------------
{
  const listener = new LoopbackListener({ port: 0 })
  const port = await listener.start()
  const waiting = listener.waitForCode('state-1', 5000)
  // Deliberately via the localhost alias: providers may register either spelling.
  const response = await fetch(`http://localhost:${port}/callback?code=from-browser&state=state-1`)
  const html = await response.text()
  const result = await waiting
  equal(result.code, 'from-browser', 'loopback listener captures the code')
  check(response.status === 200 && /Connected/i.test(html), 'browser sees a success page')
  listener.close()
}

{
  const listener = new LoopbackListener({ port: 0 })
  const port = await listener.start()
  const waiting = listener.waitForCode('expected-state', 5000)
  const mismatch = fetch(`http://127.0.0.1:${port}/callback?code=abc&state=wrong`).catch(() => null)
  await assert.rejects(waiting, /state/i, 'state mismatch is rejected')
  const response = await mismatch
  check(!response || response.status === 400, 'browser sees an error page on state mismatch')
  listener.close()
}

{
  const listener = new LoopbackListener({ port: 0 })
  const port = await listener.start()
  const waiting = listener.waitForCode('manual-state', 5000)
  const submit = listener.submit(`http://127.0.0.1:${port}/callback?code=manual-code&state=manual-state`)
  check(submit.ok, 'manual paste accepted')
  equal((await waiting).code, 'manual-code', 'manual paste resolves the flow')
}

{
  const listener = new LoopbackListener({ port: 0 })
  await listener.start()
  await assert.rejects(listener.waitForCode('never', 150), /timed out/i, 'the flow times out')
}

// ---------------------------------------------------------------------------
// TikTok chunk plan
// ---------------------------------------------------------------------------
for (const size of [1_000_000, 4_999_999, 5_000_000, 60_000_000, 64_000_000, 100_000_000, 200_000_000, 300_000_000]) {
  const plan = planTiktokChunks(size)
  check(plan.chunkSize >= TIKTOK_MIN_CHUNK || size < TIKTOK_MIN_CHUNK, `chunk size >= 5MB (or single small chunk) at ${size}`)
  check(plan.chunkSize <= TIKTOK_MAX_CHUNK, `chunk size <= 64MB at ${size}`)
  equal(plan.chunkCount, Math.ceil(size / plan.chunkSize), `chunk count consistent at ${size}`)
  equal(plan.ranges.length, plan.chunkCount, `one range per chunk at ${size}`)
  equal(plan.ranges[0]?.start, 0, `ranges start at 0 at ${size}`)
  equal(plan.ranges.at(-1)?.end, size - 1, `ranges end at the last byte at ${size}`)
  for (let index = 1; index < plan.ranges.length; index += 1) {
    equal(plan.ranges[index]!.start, plan.ranges[index - 1]!.end + 1, `ranges are contiguous at ${size}`)
  }
  check(plan.ranges.every((range) => range.end >= range.start), `no empty ranges at ${size}`)
}

const tiktokBody = tiktokInitBody({
  caption: 'clutch 1v4 #valorant',
  privacy: 'friends',
  size: 100_000_000,
  plan: planTiktokChunks(100_000_000),
  disableComments: true,
  coverTimeMs: 2500
}) as {
  post_info: { title: string; privacy_level: string; disable_comment: boolean; video_cover_timestamp_ms: number }
  source_info: { source: string; video_size: number; chunk_size: number; total_chunk_count: number }
}
equal(tiktokBody.post_info.privacy_level, 'MUTUAL_FOLLOW_FRIENDS', 'friends privacy maps to TikTok')
equal(tiktokBody.post_info.disable_comment, true, 'comment switch survives')
equal(tiktokBody.post_info.video_cover_timestamp_ms, 2500, 'cover timestamp survives')
equal(tiktokBody.source_info.source, 'FILE_UPLOAD', 'TikTok upload source is FILE_UPLOAD')
equal(tiktokBody.source_info.total_chunk_count, 2, '100MB splits into two chunks')
equal(
  (tiktokInitBody({ caption: 'x', privacy: 'private', size: 10, plan: planTiktokChunks(10) }) as { post_info: { privacy_level: string } }).post_info.privacy_level,
  'SELF_ONLY',
  'private privacy maps to TikTok SELF_ONLY'
)

// ---------------------------------------------------------------------------
// YouTube request bodies
// ---------------------------------------------------------------------------
const yt = youtubeInitBody({
  title: 'x'.repeat(150),
  caption: 'A description\nwith lines',
  tags: ['shorts', 'clutch'],
  privacy: 'unlisted',
  madeForKids: false
}) as { snippet: { title: string; description: string; tags: string[]; categoryId: string }; status: { privacyStatus: string } }
equal(yt.snippet.title.length, 100, 'YouTube title is clamped to 100 characters')
equal(yt.snippet.description, 'A description\nwith lines', 'description is kept')
equal(yt.snippet.tags, ['shorts', 'clutch'], 'tags survive')
equal(yt.status.privacyStatus, 'unlisted', 'unlisted privacy maps to YouTube')
equal(
  (youtubeInitBody({ title: '', caption: 'first line\nsecond', privacy: 'public' }) as { snippet: { title: string } }).snippet.title,
  'first line',
  'title falls back to the first caption line'
)
equal(youtubeResumeOffset('bytes=0-4095'), 4096, 'resume offset is one past the last byte')
equal(youtubeResumeOffset(null), null, 'no range header means restart')
equal(youtubeResumeOffset('garbage'), null, 'unparsable range means restart')

// ---------------------------------------------------------------------------
// Instagram container
// ---------------------------------------------------------------------------
const ig = instagramContainerParams({ caption: 'reel caption', videoUrl: 'https://files.catbox.moe/x.mp4', shareToFeed: false })
equal(ig.media_type, 'REELS', 'Instagram container is a REELS container')
equal(ig.video_url, 'https://files.catbox.moe/x.mp4', 'video URL passed through')
equal(ig.share_to_feed, 'false', 'share_to_feed honours the switch')
equal(instagramContainerState('FINISHED'), 'ready', 'FINISHED means ready')
equal(instagramContainerState('IN_PROGRESS'), 'pending', 'IN_PROGRESS means pending')
equal(instagramContainerState('ERROR'), 'error', 'ERROR means error')

// ---------------------------------------------------------------------------
// multipart framing (catbox)
// ---------------------------------------------------------------------------
{
  const bytes = Buffer.from('FAKE MP4 BYTES'.repeat(10))
  const filePath = join(tmpdir(), `svm-multipart-${Date.now()}.mp4`)
  await writeFile(filePath, bytes)
  const frame = buildMultipart(
    { reqtype: 'fileupload' },
    { field: 'fileToUpload', fileName: 'clip.mp4', contentType: 'video/mp4', size: bytes.length },
    'BOUNDARY123'
  )
  const body = Buffer.concat([frame.head, bytes, frame.tail])
  equal(frame.contentLength, body.length, 'declared Content-Length matches the composed body')
  check(frame.contentType.includes('BOUNDARY123'), 'content type carries the boundary')
  check(frame.head.toString().includes('name="reqtype"') && frame.head.toString().includes('fileupload'), 'form field present')
  check(frame.head.toString().includes('filename="clip.mp4"'), 'file part carries the filename')
  check(frame.head.toString().includes('Content-Type: video/mp4'), 'file part carries the content type')
  check(frame.tail.toString() === '\r\n--BOUNDARY123--\r\n', 'closing boundary is well formed')
}

// ---------------------------------------------------------------------------
// text helpers, validation
// ---------------------------------------------------------------------------
equal(parseTags('shorts, #gaming  #clutch\nvalorant'), ['shorts', 'gaming', 'clutch', 'valorant'], 'tags parsed from mixed input')
equal(parseTags('a,a,b').length, 2, 'duplicate tags removed')
equal(clampText('  hello  ', 10), 'hello', 'caption trimmed')
equal(clampText('x'.repeat(20), 5), 'xxxxx', 'caption clamped to the limit')
equal(deriveTitle('Line one\nLine two'), 'Line one', 'title derived from the first line')

const video: PublishTargetInput = {
  platform: 'youtube',
  enabled: true,
  title: '',
  caption: 'Hello #shorts',
  privacy: 'public'
}
equal(targetIssues(video, true).length, 0, 'caption-only YouTube post is valid')
equal(targetIssues({ ...video, caption: '' }, true).length > 0, true, 'YouTube without title or caption is blocked')
equal(targetIssues({ ...video, platform: 'tiktok', caption: '' }, true).length, 0, 'TikTok allows an empty caption')

const landscape: MediaCheck = { width: 1920, height: 1080, durationSec: 200, vertical: false, warnings: [] }
const warnings = platformWarnings('youtube', landscape)
check(warnings.some((warning) => /vertical/i.test(warning)), 'landscape video is flagged')
check(warnings.some((warning) => /normal video/i.test(warning)), 'over-length video is flagged')
const portrait: MediaCheck = { width: 1080, height: 1920, durationSec: 45, vertical: true, warnings: [] }
equal(platformWarnings('tiktok', portrait).length, 0, 'a 45s vertical clip is clean for TikTok')

// ---------------------------------------------------------------------------
// credential shape checks (these catch Meta's "Invalid platform app" early)
// ---------------------------------------------------------------------------
equal(credentialIssues('instagram', { clientId: '123456789012345', clientSecret: 'abc' }).length, 0, 'a numeric Instagram app id passes')
check(
  credentialIssues('instagram', { clientId: '17841400000000000', clientSecret: 'abc' }).some((issue) => /business account/i.test(issue)),
  'an Instagram business account id is rejected with a useful message'
)
check(
  credentialIssues('instagram', { clientId: 'mock-meta-app-id', clientSecret: 'abc' }).some((issue) => /number/i.test(issue)),
  'a non-numeric Instagram id is rejected'
)
check(
  credentialIssues('instagram', { clientId: '1234 5678', clientSecret: 'abc' }).some((issue) => /spaces/i.test(issue)),
  'spaces in an app id are rejected'
)
equal(credentialIssues('instagram', { clientId: '', clientSecret: 'abc' }).length, 1, 'an empty id is reported')
equal(credentialIssues('instagram', { clientId: '123456789012345' }).length, 0, 'an untouched stored secret is not required again')
equal(credentialIssues('youtube', { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-abc' }).length, 0, 'a Google client id and secret pass')
check(
  credentialIssues('youtube', { clientId: 'AIzaSyB123', clientSecret: 'GOCSPX-abc' }).some((issue) => /API key/i.test(issue)),
  'a Google API key is rejected'
)
check(
  credentialIssues('youtube', { clientId: 'my-project', clientSecret: 'GOCSPX-abc' }).some((issue) => /apps\.googleusercontent/i.test(issue)),
  'a Google project id is rejected'
)
check(
  credentialIssues('youtube', { clientId: '1-a.apps.googleusercontent.com', clientSecret: 'abc' }).some((issue) => /GOCSPX/.test(issue)),
  'a non-Google secret is rejected'
)
equal(credentialIssues('tiktok', { clientId: 'aw1234567890abcdef', clientSecret: 's' }).length, 0, 'a TikTok client key passes')
check(credentialIssues('tiktok', { clientId: 'aw 123', clientSecret: 's' }).length > 0, 'spaces in a TikTok key are rejected')

// Facebook Login for Business (Instagram "unified login") credentials
equal(
  credentialIssues('instagram', {
    clientId: '4484683105008681',
    clientSecret: 'fb-secret',
    configId: '1500121462074540',
    loginMode: 'facebook'
  }).length,
  0,
  'facebook app id + configuration id pass'
)
check(
  credentialIssues('instagram', { clientId: '4484683105008681', clientSecret: 'fb-secret', configId: 'my-config', loginMode: 'facebook' }).some(
    (issue) => /configuration id/i.test(issue)
  ),
  'a non-numeric configuration id is rejected'
)

// ---------------------------------------------------------------------------
// platform selection: only what the user picked (and connected) gets posted
// ---------------------------------------------------------------------------
const allOn = { youtube: true, tiktok: true, instagram: true }
equal(activePlatforms(allOn, allOn), ['youtube', 'tiktok', 'instagram'], 'all selected and connected')
equal(
  activePlatforms({ youtube: true, tiktok: true, instagram: false }, allOn),
  ['youtube', 'tiktok'],
  'a skipped platform is excluded even when it is connected'
)
equal(
  activePlatforms(allOn, { youtube: true, tiktok: false, instagram: true }),
  ['youtube', 'instagram'],
  'an unconnected platform is excluded automatically'
)
equal(activePlatforms({ youtube: false, tiktok: false, instagram: false }, allOn), [], 'nothing selected posts nowhere')

// ---------------------------------------------------------------------------
// redirect URI normalisation and Meta error translation
// ---------------------------------------------------------------------------
equal(normalizeRedirectUri('https://abc.trycloudflare.com'), 'https://abc.trycloudflare.com/callback', 'a bare host gets /callback')
equal(normalizeRedirectUri('https://abc.trycloudflare.com/'), 'https://abc.trycloudflare.com/callback', 'a trailing slash gets /callback')
equal(normalizeRedirectUri('https://example.com/oauth-callback.html'), 'https://example.com/oauth-callback.html', 'an explicit path is kept')
equal(normalizeRedirectUri('  https://x.test/callback  '), 'https://x.test/callback', 'whitespace is trimmed')
equal(normalizeRedirectUri(''), '', 'empty stays empty')

const publicBase = 'https://vodman.dazookrew.online'
equal(resolvePublicRedirect('instagram', publicBase), 'https://vodman.dazookrew.online/callback', 'Instagram uses /callback on the public domain')
equal(
  resolvePublicRedirect('tiktok', publicBase + '/'),
  '',
  'TikTok keeps the loopback redirect — its sandbox only accepts 127.0.0.1/localhost'
)
equal(resolvePublicRedirect('youtube', publicBase), '', 'YouTube keeps its loopback (Desktop OAuth client)')
equal(resolvePublicRedirect('instagram', ''), '', 'no base URL means no public redirect')
equal(normalizeRedirectUri('not a url'), 'not a url', 'garbage passes through so validation can reject it')

check(
  describeMetaOAuthError('The request is invalid because the app is configured as a desktop app', { redirectUri: 'https://x.test/callback' }).includes(
    'Website platform'
  ),
  'the desktop-app error points at the Website platform fix'
)
check(
  describeMetaOAuthError('URL blocked: This redirect failed', { redirectUri: 'https://x.test/callback' }).includes('https://x.test/callback'),
  'redirect errors echo the URI the app sent'
)
check(
  describeMetaOAuthError('This authorization code has expired.').includes('Start the connection again'),
  'expired codes are explained'
)
equal(describeMetaOAuthError('something unexpected'), 'something unexpected', 'unknown errors pass through unchanged')

check(
  describeTikTokOAuthError('Redirect Uri host should be {localhost}:{port} or {127.0.0.1}:{port}').includes('51235'),
  'the TikTok sandbox redirect error explains the loopback rule'
)
check(
  describeTikTokOAuthError('invalid redirect uri', { redirectUri: 'http://127.0.0.1:51235/callback' }).includes('http://127.0.0.1:51235/callback'),
  'TikTok redirect errors echo the URI the app sent'
)
check(
  describeTikTokOAuthError('invalid client_key').includes('sandbox'),
  'TikTok client-key errors mention sandbox credentials'
)
check(
  describeTikTokOAuthError('Enter a valid redirect uri (localhost is not supported)').includes('127.0.0.1:51235/callback'),
  'the localhost-rejected error points at the IP form'
)

// ---------------------------------------------------------------------------
// Meta endpoint: webhook verification, signature check, OAuth callback route
// ---------------------------------------------------------------------------
{
  const subscribe = new URLSearchParams('hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=challenge-123')
  equal(webhookVerification(subscribe, 'verify-me'), { status: 200, body: 'challenge-123' }, 'the challenge is echoed back')
  equal(
    webhookVerification(new URLSearchParams('hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x'), 'verify-me').status,
    403,
    'a wrong verify token is rejected'
  )
  equal(
    webhookVerification(new URLSearchParams('hub.mode=subscribe&hub.challenge=x'), 'verify-me').status,
    403,
    'a missing verify token is rejected'
  )
  equal(webhookVerification(new URLSearchParams('hub.challenge=x'), 'verify-me').status, 400, 'hub.mode is required')

  const body = '{"object":"instagram","entry":[]}'
  const signed = `sha256=${createHash('sha256').update(body).digest('hex')}`
  check(verifySignature(body, signed, 'app-secret'), 'a correct X-Hub-Signature-256 passes')
  check(!verifySignature(body, 'sha256=deadbeef', 'app-secret'), 'a wrong signature fails')
  check(!verifySignature(body, undefined, 'app-secret'), 'a missing signature fails when a secret exists')
  check(verifySignature(body, undefined, ''), 'without a stored secret the signature is not enforced')

  // Real HTTP round trip against the server the app runs.
  const events: string[] = []
  let callbackUrl = ''
  let callbackPlatform = ''
  const server = new LocalEndpointServer({
    port: 0,
    verifyToken: 'verify-me',
    onOAuthCallback: (platform, url) => {
      callbackPlatform = platform
      callbackUrl = url
    },
    onEvent: (event) => {
      events.push(event.topic)
    }
  })
  const port = await server.start()
  const base = `http://127.0.0.1:${port}`

  const ok = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=challenge-123`)
  equal(ok.status, 200, 'verification answers 200')
  equal(await ok.text(), 'challenge-123', 'verification body is the challenge')

  const denied = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=x`)
  equal(denied.status, 403, 'wrong token answers 403')

  const posted = await fetch(`${base}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"object":"instagram","entry":[]}'
  })
  equal(posted.status, 200, 'event POST is accepted')
  equal(events, ['instagram'], 'the event reaches the app')

  const callback = await fetch(`${base}/callback?code=abc&state=xyz`)
  equal(callback.status, 200, 'the OAuth callback page answers 200')
  equal(callbackPlatform, 'instagram', '/callback defaults to Instagram')
  check(callbackUrl.includes('code=abc'), 'the redirect URL reaches the accounts manager')

  const tiktokCallback = await fetch(`${base}/callback/tiktok?code=tt&state=s2`)
  equal(tiktokCallback.status, 200, 'the TikTok callback path answers 200')
  equal(callbackPlatform, 'tiktok', '/callback/tiktok routes to TikTok')

  const unknownCallback = await fetch(`${base}/callback/nope?code=x`)
  equal(unknownCallback.status, 404, 'an unknown callback path is rejected')

  const health = await fetch(`${base}/`)
  equal(health.status, 200, 'health route answers')

  const viaLocalhost = await fetch(`http://localhost:${port}/`)
  equal(viaLocalhost.status, 200, 'the endpoint also answers on localhost')

  const missing = await fetch(`${base}/nope`)
  equal(missing.status, 404, 'unknown routes answer 404')
  server.stop()
}

console.log(`\nAll ${checks} publishing checks passed.`)
