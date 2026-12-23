import test from "node:test"
import assert from "node:assert/strict"

import { createClient } from "../../src/client.mjs"
import { CLIENT_VERSION, activeClientVersion, adoptClientVersion, resetClientVersion } from "../../src/provider.mjs"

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

test("createClient: non-stream chat works and sessionReset POSTs /session/reset with Bearer only", async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url).endsWith("/session/reset")) {
      return new Response(JSON.stringify({ released: true }), { status: 200, headers: { "content-type": "application/json" } })
    }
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
  assert.equal(calls[0].init.headers.get("accept"), "application/json")

  const reset = await client.sessionReset("tok")
  assert.equal(reset.status, 200)
  assert.equal(reset.data.released, true)
  assert.equal(calls[1].url, "https://api.freepi.ai/session/reset")
  assert.equal(calls[1].init.method, "POST")
  assert.equal(calls[1].init.headers.get("authorization"), "Bearer tok")
  assert.equal(calls[1].init.headers.get("x-client-version"), null)
  assert.equal(calls[1].init.body, undefined)
})

test("createClient: x-client-version follows the adopted /client-version latest and falls back to the static pin", async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push(init.headers.get("x-client-version"))
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
  }
  const client = createClient({ fetchImpl })
  try {
    resetClientVersion()
    await client.adsNext("tok", "magpie-test", "banner")
    assert.equal(seen[0], CLIENT_VERSION, "no latest adopted yet uses the static pin")

    adoptClientVersion("0.6.41")
    await client.adsNext("tok", "magpie-test", "banner")
    assert.equal(seen[1], "0.6.41", "app headers use the adopted latest")

    resetClientVersion()
    await client.adsNext("tok", "magpie-test", "banner")
    assert.equal(seen[2], CLIENT_VERSION, "reset returns to static pin")
    assert.equal(activeClientVersion(), CLIENT_VERSION)
  } finally {
    resetClientVersion()
  }
})
