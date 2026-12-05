/**
 * Marker payload handling for Twitch's Get Stream Markers endpoint.
 *
 * The endpoint does **not** return a flat list of markers. It returns one entry
 * per user, each holding the videos and, inside those, the markers:
 *
 * {
 *   "data": [
 *     { "user_id": "…", "user_login": "…", "user_name": "…",
 *       "videos": [ { "video_id": "…", "markers": [ { id, created_at, position_seconds, description } ] } ] }
 *   ],
 *   "pagination": { "cursor": "…" }
 * }
 *
 * Treating `data` as markers (the original bug) produced one fake marker per user
 * with `position_seconds` undefined, so a VOD with 11 markers showed up as 1.
 *
 * Pure and dependency-free so `scripts/e2e-twitch.mts` can test it with fixtures.
 */
import type { Marker } from '@shared/types'
import type { HelixMarker, HelixMarkersVideo } from './types'

/** One raw marker -> the app's Marker. */
export function mapMarker(raw: HelixMarker, videoId: string): Marker {
  const positionSec = Math.max(0, Math.floor(Number(raw?.position_seconds) || 0))
  return {
    id: raw?.id ? String(raw.id) : `${videoId}-${positionSec}`,
    videoId,
    positionSec,
    description: raw?.description?.trim() ?? '',
    createdAt: raw?.created_at || null,
    source: 'twitch'
  }
}

/**
 * Flattens one page of `/helix/streams/markers` into markers for `videoId`.
 * Also tolerates a flat marker array (older/alternate shapes) so the app keeps
 * working if Twitch ever changes the envelope.
 */
export function flattenMarkers(payload: unknown, videoId: string): Marker[] {
  const items = Array.isArray(payload) ? (payload as Array<Record<string, unknown>>) : []
  const found: Marker[] = []

  for (const item of items) {
    const videos = item?.videos
    if (Array.isArray(videos)) {
      for (const video of videos as HelixMarkersVideo[]) {
        const owner = video?.video_id ? String(video.video_id) : ''
        if (owner && owner !== videoId) continue // a different broadcast in the same response
        for (const marker of video?.markers ?? []) found.push(mapMarker(marker, videoId))
      }
      continue
    }
    // Flat fallback: the entry already looks like a marker.
    if (item && typeof (item as unknown as HelixMarker).position_seconds !== 'undefined') {
      found.push(mapMarker(item as unknown as HelixMarker, videoId))
    }
  }

  // Pagination can repeat an entry; keep the first occurrence of each id.
  const seen = new Set<string>()
  const unique = found.filter((marker) => {
    if (seen.has(marker.id)) return false
    seen.add(marker.id)
    return true
  })

  return unique.sort((a, b) => a.positionSec - b.positionSec || a.id.localeCompare(b.id))
}
