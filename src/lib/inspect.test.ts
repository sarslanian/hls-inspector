import { describe, expect, it } from "vitest"
import { extractScte35, type FetchResult } from "./inspect"
import { parseMedia } from "./m3u8"

function fetched(text: string): FetchResult {
  const url = "https://example.com/live.m3u8"
  const parsed = parseMedia(text, url)
  return {
    url,
    error: null,
    master: null,
    raw: text,
    media_playlists: [{ uri: url, segments: parsed.segments, raw: parsed.raw, raw_lines: parsed.rawLines }],
  }
}

const seg = (duration: number, name = "s") => `#EXTINF:${duration}, no desc\n${name}.ts`
const playlist = (...lines: string[]) => fetched(["#EXTM3U", "#EXT-X-TARGETDURATION:10", ...lines].join("\n"))
const ofType = (result: FetchResult, type: string) => extractScte35(result).filter((e) => e.type === type)

describe("CUE-OUT advertised duration", () => {
  it.each([
    ["#EXT-X-CUE-OUT:38.4", 38.4],
    ["#EXT-X-CUE-OUT:30", 30],
    ["#EXT-X-CUE-OUT: 30", 30],
    ["#EXT-X-CUE-OUT:DURATION=38.4", 38.4],
    ['#EXT-X-CUE-OUT:DURATION="38.4"', 38.4],
    ["#EXT-X-CUE-OUT:Duration=30,BREAKID=7", 30],
    ["#EXT-X-CUE-OUT:BREAKID=7,DURATION=30", 30],
    ["#EXT-X-CUE-OUT:30,SCTE35=/DAlAAA=", 30],
    ["#EXT-X-CUE-OUT", undefined],
    ["#EXT-X-CUE-OUT:BREAKID=7", undefined],
    ["#EXT-X-CUE-OUT:4F2A", undefined],
  ])("%s", (line, expected) => {
    const [cue] = ofType(playlist(line, seg(6)), "CUE-OUT")
    expect(cue.duration_advertised).toBe(expected)
  })

  it("does not treat CUE-OUT-CONT as a new break", () => {
    const result = playlist("#EXT-X-CUE-OUT:12", seg(6), "#EXT-X-CUE-OUT-CONT:6/12", seg(6), "#EXT-X-CUE-IN")
    expect(ofType(result, "CUE-OUT")).toHaveLength(1)
    expect(ofType(result, "AD_DURATION")).toMatchObject([{ advertised_seconds: 12, actual_seconds: 12 }])
  })

  it("keeps a CUE-OUT whose SCTE-35 payload contains CONT", () => {
    expect(ofType(playlist("#EXT-X-CUE-OUT:30,SCTE35=/DCONTA=", seg(6)), "CUE-OUT")).toHaveLength(1)
  })
})

describe("actual break duration", () => {
  it("sums the segments inside the break, not the first ones in the playlist", () => {
    const result = playlist(seg(10), seg(10), "#EXT-X-CUE-OUT:9", seg(4), seg(3.5), "#EXT-X-CUE-IN", seg(10))
    expect(ofType(result, "AD_DURATION")).toMatchObject([
      { advertised_seconds: 9, actual_seconds: 7.5, delta_seconds: -1.5 },
    ])
  })

  it("measures each break separately", () => {
    const result = playlist(
      "#EXT-X-CUE-OUT:4", seg(4), "#EXT-X-CUE-IN", seg(10),
      "#EXT-X-CUE-OUT:DURATION=6", seg(3), seg(5), "#EXT-X-CUE-IN"
    )
    expect(ofType(result, "AD_DURATION")).toMatchObject([
      { actual_seconds: 4, delta_seconds: 0 },
      { actual_seconds: 8, delta_seconds: 2 },
    ])
  })

  it("counts a segment whose cue sits between EXTINF and the URI", () => {
    const result = playlist(
      "#EXTINF:5,", "#EXT-X-CUE-OUT:5", "ad.ts",
      "#EXTINF:7,", "#EXT-X-CUE-IN", "content.ts"
    )
    expect(ofType(result, "AD_DURATION")).toMatchObject([{ actual_seconds: 5 }])
  })

  it("reports nothing for a break with its start or end outside the window", () => {
    expect(ofType(playlist(seg(6), "#EXT-X-CUE-IN", seg(6)), "AD_DURATION")).toEqual([])
    expect(ofType(playlist("#EXT-X-CUE-OUT:30", seg(6)), "AD_DURATION")).toEqual([])
  })
})
