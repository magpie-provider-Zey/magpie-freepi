import test from "node:test"
import assert from "node:assert/strict"

import { createRelay } from "../../src/relay.mjs"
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

test("SSE single data frame carrying the notice becomes an SSE error frame + DONE, with no assistant delta", async () => {
  const frame = `data: ${JSON.stringify({ model: "deepseek-v4.1-flash", choices: [{ delta: { content: NOTE } }] })}\n\n`
  const client = clientFrom([sseResponse([frame])])
  const response = await relayFor(client)(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }))
  assert.equal(response.status, 200)
  const text = await response.text()
  assert.equal(text.includes('"delta"'), false, "withheld/notice frame must not leak as assistant content")
  assert.equal(text.includes(REF), false, "referral code must be redacted")
  assert.ok(text.endsWith("data: [DONE]\n\n"))
  const dataLines = text.split("\n").filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
  assert.equal(dataLines.length, 1)
  const payload = JSON.parse(dataLines[0].slice(6))
  assert.equal(payload.error.code, "api_key_required")
  assert.equal(payload.error.status, 403)
  assert.match(payload.error.hint, /https:\/\/inference\.freepi\.ai\/v1/u)
  assert.match(payload.upstream_message, /Note from Freepi/u)
  assert.equal(payload.upstream_message.includes(REF), false)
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
  const text = await response.text()
  assert.equal(text.includes(REF), false)
  assert.ok(text.endsWith("data: [DONE]\n\n"))
  const dataLines = text.split("\n").filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
  assert.equal(dataLines.length, 2, "role frame may pass, but notice frames must be withheld")
  const payloads = dataLines.map((line) => JSON.parse(line.slice(6)))
  for (const payload of payloads) {
    for (const choice of payload.choices ?? []) {
      assert.equal(String(choice.delta?.content ?? "").includes("Note from"), false, "notice content must not appear as an assistant delta")
    }
  }
  const errorPayload = payloads.find((payload) => payload.error)
  assert.ok(errorPayload)
  assert.equal(errorPayload.error.code, "api_key_required")
  assert.match(errorPayload.upstream_message, /deepseek-v4\.1-flash/u)
})

test("streamed text/plain notice with cross-chunk lines becomes an SSE error frame", async () => {
  const chunks = ["Note from Freepi: this endpoint is for Freepi's own apps.\n", `create a free API key at https://freepi.ai/dashboard/api?ref=${REF}, then set the base URL to https://inference.freepi.ai/v1 and the model to deepseek-v4.1-flash.\n`]
  const upstream = new Response(streamOf(chunks), { status: 200, headers: { "content-type": "text/plain" } })
  const client = clientFrom([upstream])
  const response = await relayFor(client)(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }))
  const text = await response.text()
  assert.equal(text.includes(REF), false)
  const dataLines = text.split("\n").filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
  assert.equal(dataLines.length, 1)
  const payload = JSON.parse(dataLines[0].slice(6))
  assert.equal(payload.error.code, "api_key_required")
  assert.match(payload.upstream_message, /Note from Freepi/u)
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

test("non-stream normal JSON answer still works and notice guard keeps model echo rewrite", async () => {
  const normal = await relayFor(clientFrom([json({ model: "deepseek-v4.1-flash", choices: [{ message: { content: "pong" } }] })]))(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [] }),
  )
  assert.equal(normal.status, 200)
  assert.equal((await normal.json()).model, "deepseek-v4.1-flash-1214")
})
