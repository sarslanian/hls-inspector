import { afterEach, expect, it, vi } from "vitest"
import { runInspect } from "./store"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("turns a stream to warning once its live playlist stops advancing", async () => {
  vi.useFakeTimers()
  const text = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:6,\n10.ts\n"
  vi.stubGlobal("fetch", async () => new Response(text))
  const pushEvent = vi.fn()
  const poll = () => runInspect("id", "https://example.com/live.m3u8", null, pushEvent)

  expect((await poll()).status).toBe("healthy")
  vi.advanceTimersByTime(10_000)
  expect((await poll()).status).toBe("healthy")
  vi.advanceTimersByTime(10_000)
  expect((await poll()).status).toBe("warning")
  expect(pushEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "staleness" }))
})
