/**
 * Checks that need more than one poll: a live playlist that stops advancing (staleness)
 * and one whose sequence numbering is inconsistent between polls (continuity).
 */

import type { CheckEvent, FetchResult, MediaPlaylistResult } from "./inspect"

/** A live playlist is stale once it has not advanced for this many target durations. */
export const STALE_TARGET_DURATIONS = 3

/** When a poll's requests started and finished (epoch ms). */
export type PollTiming = { startedAt: number; finishedAt: number }

type Observation = {
  playlist: MediaPlaylistResult
  polledAt: PollTiming
  /** The poll that first saw the current last segment */
  advancedAt: PollTiming
}

/** Last good observation of each live playlist, by index in `media_playlists`. */
export type PollHistory = ReadonlyMap<number, Observation>

const stripQuery = (uri = "") => uri.replace(/[?#].*$/, "")
const fileName = (uri: string) => stripQuery(uri).split("/").pop() ?? ""
const lastSequence = (mp: MediaPlaylistResult) => (mp.media_sequence ?? 0) + mp.segments.length - 1

function sameTail(a: MediaPlaylistResult, b: MediaPlaylistResult): boolean {
  if (lastSequence(a) !== lastSequence(b)) return false
  if (a.media_sequence != null && b.media_sequence != null) return true
  // Without EXT-X-MEDIA-SEQUENCE a sliding window can keep the same length, so compare the segment itself.
  return stripQuery(a.segments.at(-1)?.uri) === stripQuery(b.segments.at(-1)?.uri)
}

function stalenessMessage(mp: MediaPlaylistResult, advancedAt: PollTiming, now: PollTiming): string | null {
  const target = mp.target_duration ?? 0
  // Finish of the earlier poll to start of this one: never overstates how long it has been.
  const idle = (now.startedAt - advancedAt.finishedAt) / 1000
  if (target <= 0 || idle < target * STALE_TARGET_DURATIONS) return null
  return `Live playlist has not advanced for ${Math.round(idle)}s (target duration ${target}s)`
}

function continuityMessages(prev: Observation, mp: MediaPlaylistResult, now: PollTiming): string[] {
  const before = prev.playlist
  // A changed query can mean a new session with its own numbering, so only compare identical URLs.
  if (before.uri !== mp.uri || before.media_sequence == null || mp.media_sequence == null) return []

  const prevLast = lastSequence(before)
  const last = lastSequence(mp)
  if (mp.media_sequence < before.media_sequence) {
    return [`Media sequence went backwards: ${before.media_sequence} to ${mp.media_sequence}`]
  }
  if (last < prevLast) {
    return [`Last segment went backwards: sequence ${prevLast} to ${last}`]
  }

  if (mp.media_sequence > prevLast + 1) {
    // No overlap is normal when the window is shorter than the time between polls.
    // It is a jump only if there was not enough time to produce that much media.
    const average = mp.segments.reduce((sum, s) => sum + s.duration, 0) / mp.segments.length
    const newMedia = (last - prevLast) * average
    const elapsed = (now.finishedAt - prev.advancedAt.startedAt) / 1000
    const slack = (mp.target_duration ?? 0) * STALE_TARGET_DURATIONS
    if (newMedia <= elapsed + slack) return []
    const skipped = mp.media_sequence - prevLast - 1
    return [`Media sequence jumped from ${prevLast} to ${mp.media_sequence} (${skipped} segments skipped)`]
  }

  // Segments in both polls must keep their number. File names only: hosts and tokens may vary.
  const offset = mp.media_sequence - before.media_sequence
  const changed = before.segments
    .slice(offset)
    .findIndex((s, i) => fileName(s.uri) !== fileName(mp.segments[i].uri))
  return changed === -1
    ? []
    : [`Segment at media sequence ${mp.media_sequence + changed} changed since the previous poll`]
}

/** Compare a poll with the stream's history. Returns the events found and the history for the next poll. */
export function compareWithHistory(
  history: PollHistory | undefined,
  fetchResult: FetchResult,
  now: PollTiming
): { events: CheckEvent[]; history: PollHistory } {
  const events: CheckEvent[] = []
  const next = new Map(history)
  const prefix = (i: number) => (fetchResult.media_playlists.length > 1 ? `Variant ${i + 1}: ` : "")

  fetchResult.media_playlists.forEach((mp, i) => {
    if (mp.error) return // keep the last good observation
    if (!mp.is_live) {
      next.delete(i)
      return
    }
    if (mp.segments.length === 0) return // reported by runHealthChecks

    const prev = next.get(i)
    if (!prev || stripQuery(prev.playlist.uri) !== stripQuery(mp.uri)) {
      next.set(i, { playlist: mp, polledAt: now, advancedAt: now })
      return
    }

    const stalled = sameTail(prev.playlist, mp)
    if (stalled) {
      const message = stalenessMessage(mp, prev.advancedAt, now)
      if (message) events.push({ kind: "staleness", message: prefix(i) + message, severity: "warning" })
    }
    // Overlapping polls can finish out of order, so their sequence numbers cannot be compared.
    if (now.startedAt < prev.polledAt.finishedAt) return

    for (const message of continuityMessages(prev, mp, now)) {
      events.push({ kind: "continuity", message: prefix(i) + message, severity: "warning" })
    }
    next.set(i, { playlist: mp, polledAt: now, advancedAt: stalled ? prev.advancedAt : now })
  })
  return { events, history: next }
}
