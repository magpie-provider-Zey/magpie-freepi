import test from "node:test"
import assert from "node:assert/strict"

import { isDoneLine, transformSseStream } from "../../src/sse.mjs"
import { streamOf } from "../fixtures/helpers.mjs"

const encoder = new TextEncoder()

async function collect(stream) {
  return new Response(stream).text()
}

test("isDoneLine recognizes data: [DONE] variants only", () => {
  assert.equal(isDoneLine("data: [DONE]"), true)
  assert.equal(isDoneLine("data:[DONE]"), true)
  assert.equal(isDoneLine("data: [DONE]  "), true)
  assert.equal(isDoneLine("data: [DONE] extra"), false)
  assert.equal(isDoneLine("data: [done]"), false)
  assert.equal(isDoneLine(""), false)
})

test("transformSseStream: untouched lines reproduce input byte-for-byte and missing DONE is appended", async () => {
  const input = [
    `data: {"id":"1","model":"some-model","choices":[]}\n\n`,
    `event: custom\r\n`,
    `id: 7\r\n\r\n`,
  ].join("")
  const out = await collect(transformSseStream(streamOf([input]), (line) => line))
  assert.equal(out, `${input}data: [DONE]\n\n`)
})

test("transformSseStream: existing DONE, CRLF, blank lines and trailing content preserved", async () => {
  const input = `data: {"a":1}\r\n\r\ndata: [DONE]\r\n\r\n`
  const out = await collect(transformSseStream(streamOf([input]), (line) => line))
  assert.equal(out, input)
})

test("transformSseStream: cross-chunk split line and split UTF-8 sequence are decoded", async () => {
  const bytes = encoder.encode(`data: {"model":"split","content":"你好"}\n\n`)
  const cut = bytes.length - 10
  const out = await collect(transformSseStream(streamOf([bytes.slice(0, cut), bytes.slice(cut)]), (line) => line))
  assert.equal(out, `${bytes.length ? new TextDecoder().decode(bytes) : ""}data: [DONE]\n\n`)
  assert.ok(out.includes("你好"))
})

test("transformSseStream: final line without trailing newline is flushed, then DONE on a new event", async () => {
  const out = await collect(transformSseStream(streamOf([`data: {"choices":[]}`]), (line) => line))
  assert.equal(out, `data: {"choices":[]}\n\ndata: [DONE]\n\n`)
})

test("transformSseStream: empty stream yields only DONE", async () => {
  assert.equal(await collect(transformSseStream(streamOf([]), (line) => line)), "data: [DONE]\n\n")
})

test("transformSseStream: supplementDone=false leaves EOF without adding DONE", async () => {
  const input = `data: {"a":1}\n\n`
  const out = await collect(transformSseStream(streamOf([input]), (line) => line, { supplementDone: false }))
  assert.equal(out, input)
})

test("transformSseStream: DONE stops reading and cancels upstream without waiting for close", async () => {
  let cancelled = false
  let pulls = 0
  const upstream = new ReadableStream({
    pull(controller) {
      pulls += 1
      if (pulls === 1) controller.enqueue(encoder.encode("data: {\"a\":1}\n\ndata: [DONE]\n\n"))
      // keep the stream open: the transformer must cancel after [DONE]
    },
    cancel() {
      cancelled = true
    },
  })
  const out = await Promise.race([
    collect(transformSseStream(upstream, (line) => line)),
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out waiting for DONE stop")), 1000)),
  ])
  assert.equal(out, "data: {\"a\":1}\n\ndata: [DONE]\n\n")
  assert.equal(cancelled, true)
  assert.equal(pulls >= 1, true)
})

test("transformSseStream: emits complete lines before upstream EOF", async () => {
  let controller
  const upstream = new ReadableStream({
    start(c) {
      controller = c
    },
  })
  const out = transformSseStream(upstream, (line) => line)
  const reader = out.getReader()
  controller.enqueue(encoder.encode(`data: {"a":1}\n\n`))
  const first = await Promise.race([
    reader.read(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out: buffered until EOF")), 1000)),
  ])
  assert.equal(first.done, false)
  assert.equal(new TextDecoder().decode(first.value), `data: {"a":1}\n`)
  controller.enqueue(encoder.encode("data: [DONE]\n\n"))
  controller.close()
  let rest = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    rest += new TextDecoder().decode(value)
  }
  assert.ok(rest.includes("[DONE]"))
})

test("transformSseStream: first-chunk timeout emits SSE error frame and DONE", async () => {
  const hanging = new ReadableStream({
    pull() {
      return new Promise(() => {})
    },
  })
  const out = await Promise.race([
    collect(transformSseStream(hanging, (line) => line, { firstChunkTimeoutMs: 20, idleTimeoutMs: 0 })),
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout test hung")), 1000)),
  ])
  assert.match(out, /"code":"stream_first_chunk_timeout"/u)
  assert.match(out, /"status":504/u)
  assert.ok(out.endsWith("data: [DONE]\n\n"))
})

test("transformSseStream: idle timeout after first line emits error frame and closes", async () => {
  let sent = false
  const slow = new ReadableStream({
    pull(controller) {
      if (!sent) {
        sent = true
        controller.enqueue(encoder.encode("data: {\"a\":1}\n\n"))
      }
      return new Promise(() => {})
    },
  })
  const out = await Promise.race([
    collect(transformSseStream(slow, (line) => line, { firstChunkTimeoutMs: 50, idleTimeoutMs: 20 })),
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout test hung")), 1000)),
  ])
  assert.ok(out.includes(`data: {"a":1}\n\n`))
  assert.match(out, /"code":"stream_idle_timeout"/u)
  assert.ok(out.endsWith("data: [DONE]\n\n"))
})

test("transformSseStream: read error after first line emits stream_error frame", async () => {
  let sent = false
  const failing = new ReadableStream({
    pull(controller) {
      if (!sent) {
        sent = true
        controller.enqueue(encoder.encode("data: {\"a\":1}\n\n"))
        return
      }
      controller.error(new Error("socket reset token=secretvalue"))
    },
  })
  const out = await collect(transformSseStream(failing, (line) => line))
  assert.match(out, /"code":"stream_error"/u)
  assert.equal(out.includes("secretvalue"), false, "error frame is redacted")
  assert.ok(out.endsWith("data: [DONE]\n\n"))
})

test("transformSseStream: transformLine is applied to each complete line", async () => {
  const input = `data: one\n\ndata: two\n\n`
  const out = await collect(transformSseStream(streamOf([input]), (line) => (line === "data: one" ? "data: 1" : line)))
  assert.equal(out, `data: 1\n\ndata: two\n\ndata: [DONE]\n\n`)
})
