#!/usr/bin/env node
/**
 * Twitch payload handling: the Get Stream Markers envelope (markers live in
 * `data[].videos[].markers[]`), duration parsing and VOD id parsing.
 * Fixtures only — no network, no token.
 *
 *   npm run e2e-twitch
 */
import assert from 'node:assert/strict'
import { flattenMarkers, mapMarker } from '../src/main/twitch/markers.ts'
import { mapVod, parseTwitchDuration, parseVodId } from '../src/main/twitch/api.ts'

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
// The real envelope: one entry per user, each with videos and their markers.
// ---------------------------------------------------------------------------
const nested = [
  {
    user_id: '1',
    user_login: 'streamer',
    user_name: 'Streamer',
    videos: [
      {
        video_id: '100',
        markers: [
          { id: 'm2', created_at: '2026-12-05T00:50:00Z', description: 'second moment', position_seconds: 600 },
          { id: 'm1', created_at: '2026-12-05T00:45:00Z', description: '  first moment  ', position_seconds: 300 }
        ]
      },
      { video_id: '999', markers: [{ id: 'other', created_at: '', description: 'other vod', position_seconds: 5 }] }
    ]
  },
  {
    user_id: '2',
    videos: [{ markers: [{ id: 'm3', created_at: '', description: '', position_seconds: 120 }] }]
  }
]

{
  const markers = flattenMarkers(nested, '100')
  equal(markers.length, 3, 'all markers of the requested VOD are returned')
  equal(
    markers.map((marker) => marker.id),
    ['m3', 'm1', 'm2'],
    'markers are sorted by position'
  )
  equal(markers.map((marker) => marker.positionSec), [120, 300, 600], 'positions survive the nesting')
  equal(markers[1]?.description, 'first moment', 'descriptions are trimmed')
  check(!markers.some((marker) => marker.id === 'other'), 'markers of a different VOD are excluded')
  check(markers.every((marker) => marker.source === 'twitch'), 'markers are tagged as Twitch markers')
  check(markers.every((marker) => marker.videoId === '100'), 'each marker is tied to the VOD')
}

// The original bug: mapping the wrapper itself produced a ghost marker at 0:00.
{
  const wrappersOnly = [{ user_id: '1', user_login: 'x', videos: [] }]
  equal(flattenMarkers(wrappersOnly, '100').length, 0, 'a user entry without markers yields no marker')
  equal(flattenMarkers([{ user_id: '1', videos: [{ video_id: '100', markers: [] }] }], '100').length, 0, 'an empty marker list yields no marker')
}

// Flat fallback, in case the envelope ever changes.
{
  const flat = [
    { id: 'f1', created_at: '', description: 'flat', position_seconds: 10 },
    { id: 'f2', created_at: '', description: 'flat 2', position_seconds: 20 }
  ]
  equal(flattenMarkers(flat, '100').length, 2, 'a flat marker array still works')
  equal(flattenMarkers(flat, '100')[0]?.id, 'f1', 'flat markers keep their id')
}

// Pagination overlap and junk payloads.
{
  const duplicated = [
    { videos: [{ video_id: '100', markers: [{ id: 'dup', created_at: '', description: 'a', position_seconds: 30 }] }] },
    { videos: [{ video_id: '100', markers: [{ id: 'dup', created_at: '', description: 'a', position_seconds: 30 }] }] }
  ]
  equal(flattenMarkers(duplicated, '100').length, 1, 'a marker repeated across pages is kept once')
  equal(flattenMarkers(undefined, '100').length, 0, 'undefined payload yields no markers')
  equal(flattenMarkers({}, '100').length, 0, 'a non-array payload yields no markers')
  equal(flattenMarkers([null, 42, 'x'], '100').length, 0, 'junk entries are skipped')
}

// mapMarker details
{
  const marker = mapMarker({ id: '', created_at: '2026-12-05T00:00:00Z', description: 'x', position_seconds: 12.9 }, '100')
  equal(marker.positionSec, 12, 'fractional positions are floored')
  equal(marker.id, '100-12', 'a missing id is synthesised from the VOD and position')
  equal(mapMarker({ id: 'a', created_at: '', description: '', position_seconds: -5 }, '100').positionSec, 0, 'negative positions clamp to 0')
}

// ---------------------------------------------------------------------------
// VOD mapping and parsing that the marker screen depends on
// ---------------------------------------------------------------------------
equal(parseTwitchDuration('3h34m12s'), 12_852, 'hours/minutes/seconds duration')
equal(parseTwitchDuration('45m10s'), 2_710, 'minutes/seconds duration')
equal(parseTwitchDuration('10s'), 10, 'seconds duration')
equal(parseTwitchDuration(''), 0, 'empty duration')

equal(parseVodId('https://www.twitch.tv/videos/2949425063'), '2949425063', 'VOD URL')
equal(parseVodId('2949425063'), '2949425063', 'bare VOD id')
equal(parseVodId('https://www.twitch.tv/videos/2949425063?t=1h2m'), '2949425063', 'VOD URL with a timestamp')
equal(parseVodId('not a vod'), null, 'garbage is rejected')

{
  const vod = mapVod({
    id: '100',
    stream_id: null,
    user_id: '1',
    user_login: 'streamer',
    user_name: 'Streamer',
    title: 'A stream',
    description: '',
    created_at: '2026-12-05T00:00:00Z',
    published_at: '2026-12-05T00:00:00Z',
    url: 'https://www.twitch.tv/videos/100',
    thumbnail_url: 'https://example/thumb-%{width}x%{height}.jpg',
    viewable: 'public',
    view_count: 12,
    language: 'en',
    type: 'archive',
    duration: '39m11s'
  })
  equal(vod.durationSec, 2_351, 'VOD duration converted to seconds')
  check(vod.thumbnailUrl.includes('440x248'), 'thumbnail placeholders replaced')
  equal(vod.viewable, 'public', 'viewability mapped')
}

console.log(`\nAll ${checks} Twitch payload checks passed.`)
