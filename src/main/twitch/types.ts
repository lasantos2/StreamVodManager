/** Raw Twitch Helix / OAuth response shapes. */

export interface HelixUser {
  id: string
  login: string
  display_name: string
  profile_image_url: string
}

export interface HelixVideo {
  id: string
  stream_id: string | null
  user_id: string
  user_login: string
  user_name: string
  title: string
  description: string
  created_at: string
  published_at: string
  url: string
  thumbnail_url: string
  viewable: string
  view_count: number
  language: string
  type: string
  duration: string
}

export interface HelixMarker {
  id: string
  created_at: string
  description: string
  position_seconds: number
  url?: string
}

/** One video inside a Get Stream Markers response. */
export interface HelixMarkersVideo {
  video_id?: string
  markers?: HelixMarker[]
}

/** Get Stream Markers groups markers by user, then by video. */
export interface HelixMarkersUser {
  user_id?: string
  user_login?: string
  user_name?: string
  videos?: HelixMarkersVideo[]
}

export interface Paginated<T> {
  data: T[]
  pagination?: { cursor?: string }
}

export interface ValidateResponse {
  client_id: string
  login: string
  scopes: string[]
  user_id: string
  expires_in: number
}

export interface TokenResponse {
  access_token: string
  refresh_token: string
  expires_in: number
  scope: string[]
  token_type: string
}

export interface DeviceResponse {
  device_code: string
  user_code: string
  verification_uri: string
  expires_in: number
  interval: number
}

export interface OAuthErrorBody {
  status?: number
  message?: string
}
