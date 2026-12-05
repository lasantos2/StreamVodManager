/**
 * Sanity checks for the app credentials a user pastes into Settings.
 *
 * Provider IDs have very different shapes, and "Invalid platform app" from Meta
 * almost always means a Facebook App ID (or an Instagram business account id)
 * landed in the Instagram field. These checks are pure and shared with the UI.
 */
import type { SocialPlatform } from '../../shared/types.ts'

export interface CredentialInput {
  clientId: string
  /** undefined = keep whatever is stored; '' = the user cleared it. */
  clientSecret?: string
  /** Facebook Login for Business configuration id (Instagram only). */
  configId?: string
  loginMode?: 'instagram' | 'facebook'
}

function secretProvided(creds: CredentialInput): boolean {
  return creds.clientSecret !== undefined
}

export function credentialIssues(platform: SocialPlatform, creds: CredentialInput): string[] {
  const id = (creds.clientId ?? '').trim()
  const secret = (creds.clientSecret ?? '').trim()
  const issues: string[] = []

  if (!id) {
    issues.push(
      platform === 'tiktok'
        ? 'Enter the TikTok client key from your app’s Login Kit page.'
        : platform === 'instagram'
          ? 'Enter the Instagram App ID from Instagram → API setup with Instagram login.'
          : 'Enter the Google OAuth client ID (it ends with .apps.googleusercontent.com).'
    )
    return issues
  }
  if (/\s/.test(id)) issues.push('The app id must not contain spaces — copy it again from the developer dashboard.')

  if (platform === 'instagram') {
    if (/^178414\d{6,}$/.test(id)) {
      issues.push(
        'That is an Instagram business account id. Meta wants the app id instead: App Dashboard → Instagram → API setup with Instagram login → Business login settings → Instagram App ID.'
      )
    } else if (!/^\d{6,20}$/.test(id)) {
      issues.push(
        'The Instagram App ID is a number (roughly 15–16 digits). Do not use the Facebook App ID from App settings → Basic — Meta answers “Invalid platform app” for that.'
      )
    }
    if (creds.loginMode === 'facebook' && creds.configId !== undefined && !/^\d{6,25}$/.test(creds.configId.trim())) {
      issues.push('The login configuration id is a number from App Dashboard → Facebook Login for Business → Configurations.')
    }
    if (secretProvided(creds) && !secret) issues.push('Enter the Instagram app secret (or the Facebook app secret when using Facebook Login).')
  }

  if (platform === 'youtube') {
    if (id.startsWith('AIza')) {
      issues.push('That looks like a Google API key. The OAuth client ID ends with .apps.googleusercontent.com.')
    } else if (!/\.apps\.googleusercontent\.com$/i.test(id)) {
      issues.push('A Google OAuth client ID ends with .apps.googleusercontent.com — check you copied the client id, not the project id.')
    }
    if (secretProvided(creds)) {
      if (!secret) issues.push('Enter the OAuth client secret (it starts with GOCSPX-).')
      else if (!secret.startsWith('GOCSPX-')) issues.push('Google OAuth client secrets start with GOCSPX- — make sure this is the client secret, not the API key.')
    }
  }

  if (platform === 'tiktok') {
    if (/[^A-Za-z0-9]/.test(id)) issues.push('TikTok client keys are letters and digits only.')
    if (secretProvided(creds) && !secret) issues.push('Enter the TikTok client secret from the same app page.')
  }

  return issues
}

/** Short reminders shown under the Instagram connect panel. */
export const INSTAGRAM_TROUBLESHOOTING: string[] = [
  '“Invalid platform app” almost always means the wrong id: use the Instagram App ID from Instagram → API setup with Instagram login, not the Facebook App ID from App settings → Basic, and not your Instagram account id.',
  'The Meta app needs the Instagram product added, and your Instagram account must be listed as an Instagram tester (App roles → Roles) and have accepted the invite in Instagram.',
  'If the error appears after the login screen instead of before it, the app id is right but the product/use case is not: the app must be created with the “Instagram API with Instagram login” use case.'
]
