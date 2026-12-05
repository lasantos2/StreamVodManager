/**
 * Turns Meta's OAuth error strings into something that points at the fix.
 * Pure so the mapping can be unit tested; used by the Instagram adapter.
 */
export interface MetaErrorContext {
  /** The redirect URI this app sent with the authorise request. */
  redirectUri?: string
  mode?: 'instagram' | 'facebook'
}

export function describeMetaOAuthError(message: string, context: MetaErrorContext = {}): string {  const text = (message ?? '').trim()
  if (!text) return 'Meta rejected the request without saying why.'

  if (/configured as a desktop app/i.test(text)) {
    return (
      `${text} — Meta treats this app as a desktop/native app, so it refuses a browser login. ` +
      'Fix it in the Meta dashboard: App settings → Basic → add a Website platform (site URL = your tunnel host), ' +
      'then Facebook Login for Business → Settings → turn on "Client OAuth login" and "Web OAuth login" and add ' +
      `${context.redirectUri ?? 'your redirect URI'} to the valid OAuth redirect URIs.`
    )
  }

  if (/redirect_uri|redirect uri|url blocked|whitelisted/i.test(text)) {
    const sent = context.redirectUri ? `This app sent ${context.redirectUri}.` : ''
    return `${text} — the redirect URI must match character for character. ${sent} Register that exact string in the Meta app (and keep the /callback path the app uses).`
  }

  if (/code (has been )?used|verification code|code.*expired|expired.*code/i.test(text)) {
    return `${text} — that authorisation code was already used or has expired. Start the connection again from the app to get a fresh one.`
  }

  if (/app not active|in development mode|app is in development|not available to all users/i.test(text)) {
    return `${text} — the Meta app is in Development mode, so only admins/developers/testers can log in. Add your account as a role, or switch the app to Live.`
  }

  if (/invalid platform app/i.test(text)) {
    return (
      `${text} — the app id does not belong to the login method you selected. ` +
      '“Facebook Login for Business” needs the Facebook App ID plus the login configuration id; “Instagram login” needs the Instagram App ID.'
    )
  }

  if (/permission|scope/i.test(text)) {
    return `${text} — the login configuration is missing a permission (instagram_content_publish, instagram_manage_insights, pages_show_list).`
  }

  return text
}

export interface TikTokErrorContext {
  /** The redirect URI this app sent with the authorise request. */
  redirectUri?: string
}

/**
 * TikTok's sandbox has stricter redirect rules than production, and its error
 * text does not say so.
 */
export function describeTikTokOAuthError(message: string, context: TikTokErrorContext = {}): string {
  const text = (message ?? '').trim()
  if (!text) return 'TikTok rejected the request without saying why.'

  if (/localhost is not supported/i.test(text)) {
    return (
      `${text} — that is TikTok’s portal validator rejecting the “localhost” spelling (its API docs still mention it). ` +
      'Use the IP form instead: http://127.0.0.1:51235/callback — leave the app’s TikTok redirect URI empty, because that is exactly what it sends.'
    )
  }

  if (/redirect uri host|localhost|127\.0\.0\.1/i.test(text)) {
    return (
      `${text} — TikTok’s sandbox only accepts http://127.0.0.1:<port>/callback or http://localhost:<port>/callback. ` +
      'Leave the app’s TikTok redirect URI empty (it then sends http://127.0.0.1:51235/callback) and register exactly that in Login Kit. ' +
      'Production apps need an HTTPS redirect instead.'
    )
  }

  if (/invalid redirect uri|redirect_uri|redirect uri/i.test(text)) {
    return `${text} — register this exact string in Login Kit → Redirect URI: ${context.redirectUri ?? '(none sent)'}`
  }

  if (/client.key|client_key|client key/i.test(text)) {
    return `${text} — sandbox apps have their own client key and secret; make sure the sandbox values are the ones pasted in Settings.`
  }

  if (/code.*(expired|used)|invalid.*code/i.test(text)) {
    return `${text} — the authorisation code was already used or has expired. Start the connection again.`
  }

  return text
}
