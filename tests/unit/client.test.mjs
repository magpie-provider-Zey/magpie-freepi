import test from "node:test"
import assert from "node:assert/strict"

import { createClient } from "../../src/client.mjs"

test("createClient: streaming chat uses first-byte timeout and clears it after headers", async () => {
  let seenSignal
  let aborted = false
  const fetchImpl = async (url, init) => {
    seenSignal = init.signal
    init.signal?.addEventListener("abort", () => {
      aborted = true
    })
    return new Response(new ReadableStream({
      async start(controller) {
        await new Promise((resolve) => setTimeout(resolve, 40))
        controller.enqueue(new TextEncoder().encode("data: after\n\n"))
        controller.close()
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } })
  }
  const client = createClient({ fetchImpl })
  const res = await client.chat({
    token: "tok",
    bodyText: JSON.stringify({ model: "particle", stream: true }),
    stream: true,
    firstByteTimeout: 20,
  })
  assert.equal(res.status, 200)
  assert.ok(seenSignal)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(aborted, false, "first-byte timer must not abort a stream after headers arrived")
  assert.equal(await res.text(), "data: after\n\n")
})

test("createClient: streaming chat rejects with TimeoutError when headers never arrive", async () => {
  const fetchImpl = (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason ?? new Error("aborted")), { once: true })
  })
  const client = createClient({ fetchImpl })
  await assert.rejects(
    () => client.chat({
      token: "tok",
      bodyText: JSON.stringify({ model: "particle", stream: true }),
      stream: true,
      firstByteTimeout: 20,
    }),
    (error) => error?.name === "TimeoutError" && /首包超时/u.test(error.message),
  )
})

test("createClient: non-stream chat works and there is no dead sessionReset method", async () => {
  const fetchImpl = async (url, init) => {
    assert.equal(init.headers.get("accept"), "application/json")
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
  }
  const client = createClient({ fetchImpl })
  const res = await client.chat({
    token: "tok",
    bodyText: JSON.stringify({ model: "particle" }),
    stream: false,
    headers: { "x-session-id": "magpie-test" },
  })
  assert.equal(res.status, 200)
  assert.equal("sessionReset" in client, false)
  assert.equal(typeof client.sessionReset, "undefined")
})
