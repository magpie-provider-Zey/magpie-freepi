import test from "node:test"
import assert from "node:assert/strict"

import { createRelay } from "../../src/relay.mjs"
import { createCooldownGate, DEFAULT_COOLDOWN_API_KEY_MS } from "../../src/cooldown.mjs"
import { json, sseResponse, streamOf } from "../fixtures/helpers.mjs"

const CHAT_URL = "https://api.freepi.ai/v1/chat/completions"
const REF = "SECRETREF123"
const NOTE =
  `Note from Freepi: this endpoint is for Freepi's own apps. To keep using Freepi from your own tool, create a free API key at https://freepi.ai/dashboard/api?ref=${REF}, then set the base URL to https://inference.freepi.ai/v1 and the model to deepseek-v4.1-flash. Requests from other tools to this endpoint will be blocked later.`

function clientFrom(sequence) {
  let index = 0
  const client = {
    chatCalls: [],
    async chat(args) {
      client.chatCalls.push(args)
      const item = sequence[Math.min(index, sequence.length - 1)]
      index += 1
      return typeof item === "function" ? item(args) : item
    },
  }
  return client
}

function adsStub() {
  return {
    async noteUserTurn() { return "turn-test" },
    turnIdFor() { return "turn-test" },
    sessionFor() { return "magpie-test" },
  }
}

function relayFor(client, extra = {}) {
  return createRelay({
    getAuth: async () => ({ access: "tok", uid: "uuid-1" }),
    client,
    adKeeper: adsStub(),
    sleepImpl: async () => {},
    ...extra,
  })
}

const chatInit = (body = { model: "deepseek-v4.1-flash-1214", messages: [{ role: "user", content: "hi" }] }) => ({
  method: "POST",
  body: JSON.stringify(body),
})

function assertNoteErrorPayload(body) {
  assert.equal(body.error.code, "api_key_required")
  assert.equal(body.error.status, 403)
  assert.equal(body.error.type, "upstream_error")
  assert.match(body.hint, /https:\/\/freepi\.ai\/dashboard\/api/u)
  assert.match(body.hint, /https:\/\/inference\.freepi\.ai\/v1/u)
  assert.match(body.hint, /deepseek-v4\.1-flash/u)
  assert.match(body.error.hint, /API Key/u)
  assert.match(body.upstream_message, /Note from Freepi/u)
  assert.match(body.upstream_message, /inference\.freepi\.ai\/v1/u)
  assert.equal(body.upstream_message.includes(REF), false, "referral code must be redacted")
  assert.equal(body.error.message.includes(REF), false, "referral code must be redacted")
}

test("non-stream JSON content with the notice becomes 403 api_key_required, not an assistant answer", async () => {
  const client = clientFrom([json({
    model: "deepseek-v4.1-flash",
    choices: [{ index: 0, message: { role: "assistant", content: NOTE }, finish_reason: "stop" }],
  })])
  const response = await relayFor(client)(CHAT_URL, chatInit())
  assert.equal(response.status, 403)
  assert.equal(response.headers.get("x-freepi-error-kind"), "api_key_required")
  const body = await response.json()
  assertNoteErrorPayload(body)
  assert.equal("choices" in body, false, "must not expose the notice as a normal completion")
  assert.equal(client.chatCalls.length, 1)
})

test("2xx non-stream notice cools the account; next request fails fast without hitting upstream", async () => {
  let clock = 1_000_000
  const gate = createCooldownGate({ now: () => clock })
  const client = clientFrom([
    json({
      model: "deepseek-v4.1-flash",
      choices: [{ index: 0, message: { role: "assistant", content: NOTE }, finish_reason: "stop" }],
    }),
    json({ model: "deepseek-v4.1-flash", choices: [{ message: { content: "pong" } }] }),
  ])
  const relay = relayFor(client, { now: () => clock, cooldownGate: gate })
  const first = await relay(CHAT_URL, chatInit())
  assert.equal(first.status, 403)
  assert.equal(gate.remaining("tok"), DEFAULT_COOLDOWN_API_KEY_MS)

  const second = await relay(CHAT_URL, chatInit())
  assert.equal(second.status, 429)
  assert.equal((await second.json()).error.code, "account_cooldown")
  assert.equal(second.headers.get("retry-after"), String(DEFAULT_COOLDOWN_API_KEY_MS / 1000))
  assert.equal(client.chatCalls.length, 1, "cooled request must not go upstream")

  clock += DEFAULT_COOLDOWN_API_KEY_MS
  const third = await relay(CHAT_URL, chatInit())
  assert.equal(third.status, 200)
  assert.equal(client.chatCalls.length, 2)
})

test("2xx SSE notice becomes HTTP 403 before any stream byte and cools the account", async () => {
  let clock = 2_000_000
  const gate = createCooldownGate({ now: () => clock })
  const frame = `data: ${JSON.stringify({ model: "deepseek-v4.1-flash", choices: [{ delta: { content: NOTE } }] })}\n\n`
  const client = clientFrom([
    sseResponse([frame]),
    json({ model: "deepseek-v4.1-flash", choices: [{ message: { content: "pong" } }] }),
  ])
  const relay = relayFor(client, { now: () => clock, cooldownGate: gate })
  const first = await relay(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }))
  assert.equal(first.status, 403)
  assert.equal(first.headers.get("x-freepi-error-kind"), "api_key_required")
  assertNoteErrorPayload(await first.json())
  assert.equal(gate.remaining("tok"), DEFAULT_COOLDOWN_API_KEY_MS)

  const second = await relay(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }))
  assert.equal(second.status, 429)
  assert.equal((await second.json()).error.code, "account_cooldown")
  assert.equal(client.chatCalls.length, 1, "cooled request must not go upstream")

  clock += DEFAULT_COOLDOWN_API_KEY_MS
  const third = await relay(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }))
  assert.equal(third.status, 200)
  assert.equal(client.chatCalls.length, 2)
})

test("non-stream text/plain response with the notice becomes 403 api_key_required", async () => {
  const client = clientFrom([new Response(NOTE, { status: 200, headers: { "content-type": "text/plain" } })])
  const response = await relayFor(client)(CHAT_URL, chatInit())
  assert.equal(response.status, 403)
  assert.equal(response.headers.get("x-freepi-error-kind"), "api_key_required")
  assertNoteErrorPayload(await response.json())
})

test("non-stream JSON with the notice still intercepted when requested model is empty/unknown", async () => {
  const client = clientFrom([json({ choices: [{ message: { content: NOTE } }] })])
  const response = await relayFor(client)(CHAT_URL, chatInit({ model: "freepi/deepseek-v4.1-flash-1214", messages: [] }))
  assert.equal(response.status, 403)
  assertNoteErrorPayload(await response.json())
})

test("SSE single data frame carrying the notice becomes HTTP 403 with no assistant delta", async () => {
  const frame = `data: ${JSON.stringify({ model: "deepseek-v4.1-flash", choices: [{ delta: { content: NOTE } }] })}\n\n`
  const client = clientFrom([sseResponse([frame])])
  const response = await relayFor(client)(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }))
  assert.equal(response.status, 403)
  assert.equal(response.headers.get("x-freepi-error-kind"), "api_key_required")
  const body = await response.json()
  assertNoteErrorPayload(body)
  assert.equal("choices" in body, false, "withheld/notice frame must not leak as assistant content")
  assert.equal(JSON.stringify(body).includes(REF), false, "referral code must be redacted")
})

test("SSE notice split across multiple frames and chunks is detected without leaking partial prefix", async () => {
  const partA = "Note from Freepi: this endpoint is for Freepi's own apps. To keep using Freepi from your own tool, create a free API key at "
  const partB = `https://freepi.ai/dashboard/api?ref=${REF}, then set the base URL to https://inference.freepi.ai/v1 and the model to `
  const partC = "deepseek-v4.1-flash. Requests from other tools to this endpoint will be blocked later."
  const chunks = [
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"role":"assistant"}}]}\n\n`,
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"${partA.slice(0, 12)}"}}]}\n\n`,
    `data: {"model":"deepseek-v4.1-fl`, // split JSON line across chunks
    `ash","choices":[{"delta":{"content":"${partA.slice(12)}"}}]}\n\n`,
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"${partB}"}}]}\n\n`,
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"${partC}"}}]}\n\n`,
    "data: [DONE]\n\n",
  ]
  const client = clientFrom([sseResponse(chunks)])
  const response = await relayFor(client)(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }))
  assert.equal(response.status, 403)
  const body = await response.json()
  assert.equal(body.error.code, "api_key_required")
  assert.equal(body.error.status, 403)
  assert.match(body.hint, /inference\.freepi\.ai\/v1/u)
  assert.match(body.upstream_message, /this endpoint is for Freepi/iu)
  assert.equal(body.upstream_message.includes(REF), false)
  assert.equal(JSON.stringify(body).includes('"delta"'), false, "role frame must be withheld with the notice")
})

test("SSE notice stops as soon as the signature matches even if upstream never sends the rest", async () => {
  const frame = `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"Note from Freepi: this endpoint is for Freepi's own apps."}}]}\n\n`
  const hanging = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(frame))
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } })
  const response = await Promise.race([
    relayFor(clientFrom([hanging]))(
      CHAT_URL,
      chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }),
    ),
    new Promise((_, reject) => setTimeout(() => reject(new Error("note guard waited for the rest of the notice")), 1000)),
  ])
  assert.equal(response.status, 403)
  const body = await response.json()
  assert.equal(body.error.code, "api_key_required")
  assert.match(body.upstream_message, /this endpoint is for Freepi/iu)
})

test("streamed text/plain notice with cross-chunk lines becomes HTTP 403", async () => {
  const chunks = ["Note from Freepi: this endpoint is for Freepi's own apps.\n", `create a free API key at https://freepi.ai/dashboard/api?ref=${REF}, then set the base URL to https://inference.freepi.ai/v1 and the model to deepseek-v4.1-flash.\n`]
  const upstream = new Response(streamOf(chunks), { status: 200, headers: { "content-type": "text/plain" } })
  const client = clientFrom([upstream])
  const response = await relayFor(client)(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }))
  assert.equal(response.status, 403)
  const body = await response.json()
  assert.equal(body.error.code, "api_key_required")
  assert.match(body.upstream_message, /Note from Freepi/u)
  assert.equal(JSON.stringify(body).includes(REF), false)
})

test("non-2xx notice preserves status and adds api_key_required hint + redaction", async () => {
  const client = clientFrom([json({ code: "forbidden", message: NOTE }, 403)])
  const response = await relayFor(client)(CHAT_URL, chatInit())
  assert.equal(response.status, 403)
  assert.equal(response.headers.get("x-freepi-error-kind"), "api_key_required")
  const body = await response.json()
  assert.equal(body.code, "forbidden", "upstream code preserved")
  assert.equal(body.message.includes(REF), false, "upstream message redacted")
  assert.match(body.message, /Note from Freepi/u)
  assert.match(body.hint, /https:\/\/freepi\.ai\/dashboard\/api/u)
  assert.match(body.hint, /https:\/\/inference\.freepi\.ai\/v1/u)
  assert.match(body.hint, /deepseek-v4\.1-flash/u)
})

test("non-2xx plain-text notice preserves status, redacts body and sets kind header", async () => {
  const client = clientFrom([new Response(NOTE, { status: 400, headers: { "content-type": "text/plain" } })])
  const response = await relayFor(client)(CHAT_URL, chatInit())
  assert.equal(response.status, 400)
  assert.equal(response.headers.get("x-freepi-error-kind"), "api_key_required")
  const text = await response.text()
  assert.equal(text.includes(REF), false)
  assert.match(text, /Note from Freepi/u)
})

test("401 notice is not marked sign-in expired; it gets the api_key_required hint", async () => {
  const client = clientFrom([json({ message: NOTE }, 401)])
  const response = await relayFor(client)(CHAT_URL, chatInit())
  assert.equal(response.status, 401)
  assert.equal(response.headers.get("x-magpie-sign-in"), null)
  assert.equal(response.headers.get("x-freepi-error-kind"), "api_key_required")
  assert.equal((await response.json()).message.includes(REF), false)
})

test("notice detection does not break normal answers that merely start with N/Note", async () => {
  const normalFrames = [
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"N"}}]}\n\n`,
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"ice to meet you"}}]}\n\n`,
    "data: [DONE]\n\n",
  ]
  const normal = await relayFor(clientFrom([sseResponse(normalFrames)]))(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }),
  )
  const normalText = await normal.text()
  assert.equal(normalText.includes('"code":"api_key_required"'), false)
  assert.match(normalText, /"content":"N"/u)
  assert.match(normalText, /"content":"ice to meet you"/u)

  const quoted = await relayFor(clientFrom([sseResponse([
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"Note from Freepi: hello"}}]}\n\n`,
    "data: [DONE]\n\n",
  ])]))(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }))
  const quotedText = await quoted.text()
  assert.equal(quotedText.includes('"code":"api_key_required"'), false, "partial marker is not the full notice")
  assert.match(quotedText, /Note from Freepi: hello/u)
})

test("normal SSE with a role-only frame before content still returns 200 and keeps every frame", async () => {
  const roleFrame = `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"role":"assistant"}}]}\n\n`
  const contentFrame = `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"pong"}}]}\n\n`
  const response = await relayFor(clientFrom([sseResponse([roleFrame, contentFrame, "data: [DONE]\n\n"])]))(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }),
  )
  assert.equal(response.status, 200)
  const text = await response.text()
  assert.match(text, /"role":"assistant"/u)
  assert.match(text, /"content":"pong"/u)
  assert.ok(text.endsWith("data: [DONE]\n\n"))
  assert.equal(text.includes("api_key_required"), false)
})

test("SSE event metadata lines are not mistaken for normal content when the notice follows", async () => {
  const frames = [
    "event: message\n",
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"${NOTE}"}}]}\n\n`,
  ]
  const response = await relayFor(clientFrom([sseResponse(frames)]))(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }),
  )
  assert.equal(response.status, 403)
  assertNoteErrorPayload(await response.json())
})

test("text/plain SSE keepalive comments before the notice still become HTTP 403", async () => {
  const frames = [
    ": keepalive\n\n",
    ": keepalive\n\n",
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"role":"assistant","content":""}}]}\n\n`,
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"${NOTE}"}}]}\n\n`,
  ]
  const client = clientFrom([sseResponse(frames, { "content-type": "text/plain; charset=utf-8" })])
  const response = await relayFor(client)(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }),
  )
  assert.equal(response.status, 403)
  assertNoteErrorPayload(await response.json())
})

test("text/plain SSE event metadata before the notice still becomes HTTP 403", async () => {
  const frames = [
    "event: message\n",
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"${NOTE}"}}]}\n\n`,
  ]
  const client = clientFrom([sseResponse(frames, { "content-type": "text/plain; charset=utf-8" })])
  const response = await relayFor(client)(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }),
  )
  assert.equal(response.status, 403)
  assertNoteErrorPayload(await response.json())
})

test("text/plain SSE keepalive before a normal answer returns 200 and keeps every frame", async () => {
  const frames = [
    ": keepalive\n\n",
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"pong"}}]}\n\n`,
    "data: [DONE]\n\n",
  ]
  const client = clientFrom([sseResponse(frames, { "content-type": "text/plain; charset=utf-8" })])
  const response = await relayFor(client)(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }),
  )
  assert.equal(response.status, 200)
  const text = await response.text()
  assert.match(text, /: keepalive/u)
  assert.match(text, /"content":"pong"/u)
  assert.ok(text.endsWith("data: [DONE]\n\n"))
})

test("SSE notice after the opening answer was already streamed still becomes an SSE error frame", async () => {
  const frames = [
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"hello"}}]}\n\n`,
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"${NOTE}"}}]}\n\n`,
    "data: [DONE]\n\n",
  ]
  const response = await relayFor(clientFrom([sseResponse(frames)]))(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }),
  )
  assert.equal(response.status, 200)
  const text = await response.text()
  assert.match(text, /"content":"hello"/u)
  assert.match(text, /"code":"api_key_required"/u)
  assert.equal(text.includes(REF), false)
})

test("non-stream normal JSON answer still works and notice guard keeps model echo rewrite", async () => {
  const normal = await relayFor(clientFrom([json({ model: "deepseek-v4.1-flash", choices: [{ message: { content: "pong" } }] })]))(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [] }),
  )
  assert.equal(normal.status, 200)
  assert.equal((await normal.json()).model, "deepseek-v4.1-flash-1214")
})
