import { describe, expect, it } from "vitest"
import type { FetchResult, MediaPlaylistResult } from "./inspect"
import { compareWithHistory, type PollHistory } from "./pollHistory"

const URL = "https://example.com/live.m3u8"

function live(first: number, count = 5, over: Partial<MediaPlaylistResult> = {}): MediaPlaylistResult {
  return {
    uri: URL,
    is_live: true,
    target_duration: 6,
    media_sequence: first,
    segments: Array.from({ length: count }, (_, i) => ({ uri: `https://example.com/${first + i}.ts`, duration: 6 })),
    ...over,
  }
}

const result = (...media_playlists: MediaPlaylistResult[]): FetchResult => ({
  url: URL, error: null, master: null, raw: null, media_playlists,
})

/** Run polls given as [seconds, ...playlists]; returns each poll's "kind: message" list. */
function run(...polls: [number, ...MediaPlaylistResult[]][]): string[][] {
  let history: PollHistory | undefined
  return polls.map(([at, ...playlists]) => {
    const compared = compareWithHistory(history, result(...playlists), { startedAt: at * 1000, finishedAt: at * 1000 })
    history = compared.history
    return compared.events.map((e) => `${e.kind}: ${e.message}`)
  })
}

describe("staleness", () => {
  it("warns after three target durations without a new segment, and clears on recovery", () => {
    expect(run([0, live(10)], [10, live(10)], [20, live(10)], [30, live(10)], [40, live(11)], [50, live(12)])).toEqual([
      [],
      [],
      ["staleness: Live playlist has not advanced for 20s (target duration 6s)"],
      ["staleness: Live playlist has not advanced for 30s (target duration 6s)"],
      [],
      [],
    ])
  })

  it("accepts a playlist that grows without sliding", () => {
    expect(run([0, live(0, 5)], [30, live(0, 10)]).flat()).toEqual([])
  })

  it("ignores ended playlists", () => {
    const ended = live(10, 5, { is_live: false })
    expect(run([0, live(10)], [30, ended], [60, ended]).flat()).toEqual([])
  })

  it("keeps counting across a failed poll", () => {
    const failed: MediaPlaylistResult = { error: "HTTP 503", segments: [] }
    expect(run([0, live(10)], [10, failed], [20, live(10)])[2]).toHaveLength(1)
  })

  it("still detects it when only the URL's token changes", () => {
    expect(run([0, live(10, 5, { uri: `${URL}?t=1` })], [20, live(10, 5, { uri: `${URL}?t=2` })])[1]).toHaveLength(1)
  })

  it("compares segment URIs when there is no media sequence", () => {
    const none = { media_sequence: undefined }
    expect(run([0, live(10, 5, none)], [20, live(13, 5, none)])[1]).toEqual([])
    expect(run([0, live(10, 5, none)], [20, live(10, 5, none)])[1]).toHaveLength(1)
  })

  it("names the variant when there are several", () => {
    const other = { uri: "https://example.com/low.m3u8" }
    expect(run([0, live(10), live(10, 5, other)], [20, live(13), live(10, 5, other)])[1]).toEqual([
      "staleness: Variant 2: Live playlist has not advanced for 20s (target duration 6s)",
    ])
  })
})

describe("continuity", () => {
  it("warns when the media sequence goes backwards", () => {
    expect(run([0, live(100)], [10, live(0)])[1]).toEqual(["continuity: Media sequence went backwards: 100 to 0"])
  })

  it("warns when the last segment is withdrawn", () => {
    expect(run([0, live(100, 5)], [10, live(100, 3)])[1]).toEqual([
      "continuity: Last segment went backwards: sequence 104 to 102",
    ])
  })

  it("warns when the sequence jumps further than the elapsed time allows", () => {
    expect(run([0, live(10)], [10, live(500)])[1]).toEqual([
      "continuity: Media sequence jumped from 14 to 500 (485 segments skipped)",
    ])
  })

  it("accepts a window that moved on completely between slow polls", () => {
    expect(run([0, live(10)], [60, live(20)])[1]).toEqual([])
  })

  it("warns when a segment changes under the same sequence number", () => {
    const rewritten = live(12)
    rewritten.segments[1].uri = "https://example.com/other.ts"
    expect(run([0, live(10)], [10, rewritten])[1]).toEqual([
      "continuity: Segment at media sequence 13 changed since the previous poll",
    ])
  })

  it("does not compare numbering across sessions", () => {
    expect(run([0, live(100, 5, { uri: `${URL}?s=1` })], [10, live(0, 5, { uri: `${URL}?s=2` })])[1]).toEqual([])
  })

  it("ignores a poll that overlaps the previous one", () => {
    const first = compareWithHistory(undefined, result(live(12)), { startedAt: 5000, finishedAt: 6000 })
    const late = compareWithHistory(first.history, result(live(10)), { startedAt: 0, finishedAt: 7000 })
    expect(late.events).toEqual([])
    expect(late.history.get(0)?.playlist.media_sequence).toBe(12)
  })
})
