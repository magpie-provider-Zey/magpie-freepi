import test from "node:test"
import assert from "node:assert/strict"

import { createRelay } from "../../src/relay.mjs"
import { ApiError, CODES } from "../../src/errors.mjs"
import { createCooldownGate } from "../../src/cooldown.mjs"
import { createPacingGate } from "../../src/pacing.mjs"
import { json, sseResponse } from "../fixtures/helpers.mjs"

const CHAT_URL = "https://api.freepi.ai/v1/chat/completions"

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

function adsStub(ordered = []) {
  const state = { noteCalls: 0, waitCalls: 0, turnId: "turn-1" }
  return {
    state,
    ordered,
    async noteUserTurn() {
      state.noteCalls += 1
      ordered.push("ads-start")
      return state.turnId
    },
    turnIdFor() {
      return state.turnId
    },
    sessionFor() {
      return "magpie-test"
    },
    async waitForIdle() {
      state.waitCalls += 1
      ordered.push("ads-done")
      return true
    },
  }
}

function relayFor(client, extra = {}) {
  return createRelay({
    getAuth: async () => ({ access: "tok", uid: "uuid-1" }),
    client,
    adKeeper: adsStub(),
    sleepImpl: async () => {},
    random: () => 0,
    ...extra,
  })
}

const chatInit = (body) => ({ method: "POST", body: JSON.stringify(body) })

test("relay SSE: known echo model rewritten, reasoning double-written, DONE kept, content-length removed", async () => {
  const upstream = sseResponse([
    `data: {"model":"deepseek-v4-flash-202605","choices":[{"delta":{"reasoning_content":"think"}}]}\n\n`,
    `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"po"}}]}\r\n\r\n`,
    "data: [DONE]\n\n",
  ], { "content-length": "999", "content-encoding": "gzip" })
  const client = clientFrom([upstream])
  const relay = relayFor(client)
  const response = await relay(CHAT_URL, chatInit({
    model: "freepi/deepseek-v4.1-flash-1214",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-length"), null)
  assert.equal(response.headers.get("content-encoding"), null)
  const text = await response.text()
  assert.equal(text.includes("deepseek-v4-flash-202605"), false)
  assert.ok(text.includes("\r\n\r\n"))
  const first = JSON.parse(text.split("\n")[0].slice(6))
  assert.equal(first.model, "deepseek-v4.1-flash-1214")
  assert.equal(first.choices[0].delta.reasoning, "think")
  assert.equal(first.choices[0].delta.reasoning_content, "think")
  assert.ok(text.endsWith("data: [DONE]\n\n"))
  assert.equal(client.chatCalls.length, 1)
  assert.equal(JSON.parse(client.chatCalls[0].bodyText).model, "deepseek-v4.1-flash")
})

test("relay SSE: unknown model is rewritten to the requested public id and missing DONE is appended", async () => {
  const line = `data: {"model":"some-unknown","choices":[{"delta":{"content":"hi"}}]}\n\n`
  const client = clientFrom([sseResponse([line])])
  const relay = relayFor(client)
  const response = await relay(CHAT_URL, chatInit({
    model: "deepseek-v4.1-flash-1214",
    messages: [],
    stream: true,
  }))
  const text = await response.text()
  assert.equal(text, `data: {"model":"deepseek-v4.1-flash-1214","choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n`)
  assert.equal(text.includes("some-unknown"), false)
  assert.equal(JSON.parse(client.chatCalls[0].bodyText).model, "deepseek-v4.1-flash")
})

test("relay non-stream JSON: unknown and known echoes both rewritten to requested public id", async () => {
  const known = clientFrom([json({ model: "deepseek-v4-flash-202605", choices: [{ message: { content: "pong" } }] })])
  const knownRes = await relayFor(known)(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [] }))
  assert.equal(knownRes.status, 200)
  assert.equal((await knownRes.json()).model, "deepseek-v4.1-flash-1214")
  assert.equal(JSON.parse(known.chatCalls[0].bodyText).model, "deepseek-v4.1-flash")

  const upstream = json({ model: "some-unknown", choices: [{ message: { content: "pong" } }] })
  const unknown = clientFrom([upstream])
  const unknownRes = await relayFor(unknown)(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1214", messages: [] }))
  assert.notEqual(unknownRes, upstream, "unknown echo is rewritten into a new Response")
  const body = await unknownRes.json()
  assert.equal(body.model, "deepseek-v4.1-flash-1214")
  assert.equal(body.choices[0].message.content, "pong")
})

test("relay: unknown raw id / vendor prefix rewritten in both SSE and JSON; real swap also echoes requested id", async () => {
  const vendor = "deepseek-ai/deepseek-v4.1-flash-1214"
  const streamUpstream = sseResponse([
    `data: {"model":"${vendor}","choices":[{"delta":{"content":"hi"}}]}\n\n`,
    "data: [DONE]\n\n",
  ])
  const streamRes = await relayFor(clientFrom([streamUpstream]))(CHAT_URL, chatInit({
    model: "freepi/deepseek-v4.1-flash-1214",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  }))
  assert.equal(streamRes.status, 200)
  const streamText = await streamRes.text()
  assert.equal(streamText.includes(vendor), false)
  assert.equal(JSON.parse(streamText.split("\n")[0].slice(6)).model, "deepseek-v4.1-flash-1214")

  const jsonRes = await relayFor(clientFrom([json({ model: vendor, choices: [{ message: { content: "pong" } }] })]))(
    CHAT_URL,
    chatInit({ model: "deepseek-v4.1-flash-1214", messages: [] }),
  )
  assert.equal(jsonRes.status, 200)
  assert.equal((await jsonRes.json()).model, "deepseek-v4.1-flash-1214")

  const swapRes = await relayFor(clientFrom([json({ model: "deepseek-v4.1-flash", choices: [] })]))(
    CHAT_URL,
    chatInit({ model: "glm-5.3-flash", messages: [] }),
  )
  assert.equal((await swapRes.json()).model, "glm-5.3-flash", "served always matches the requested public id")
})

test("relay echo: vendor prefixes, unknown raw ids and legacy raw requests all normalize; usage/served stay consistent", async () => {
  const cases = [
    {
      requested: "glm-5.3-flash",
      upstreamModel: "z-ai/glm-5.3-flash",
      sentModel: "glm-5.3-flash",
      served: "glm-5.3-flash",
    },
    {
      requested: "gemini-4-neon",
      upstreamModel: "google/gemini-4-neon",
      sentModel: "gemini-4-neon",
      served: "gemini-4-neon",
    },
    {
      requested: "gpt-6.3-astra",
      upstreamModel: "openai/gpt-6.3-astra",
      sentModel: "gpt-6.3-astra",
      served: "gpt-6.3-astra",
    },
    {
      requested: "deepseek-v4.1-flash",
      upstreamModel: "deepseek-ai/deepseek-v4.1-flash",
      sentModel: "deepseek-v4.1-flash",
      served: "deepseek-v4.1-flash-1214",
    },
    {
      requested: "freepi/deepseek-v4.1-flash-1214",
      upstreamModel: "deepseek-ai/deepseek-v4.1-flash",
      sentModel: "deepseek-v4.1-flash",
      served: "deepseek-v4.1-flash-1214",
    },
  ]
  for (const item of cases) {
    const streamClient = clientFrom([sseResponse([
      `data: {"model":"${item.upstreamModel}","choices":[{"delta":{"content":"hi"}}]}\n\n`,
      "data: [DONE]\n\n",
    ])])
    const streamRes = await relayFor(streamClient)(CHAT_URL, chatInit({
      model: item.requested,
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    }))
    const streamText = await streamRes.text()
    assert.equal(JSON.parse(streamText.split("\n")[0].slice(6)).model, item.served, item.upstreamModel)
    assert.equal(streamText.includes(item.upstreamModel), false, item.upstreamModel)
    assert.equal(JSON.parse(streamClient.chatCalls[0].bodyText).model, item.sentModel, item.requested)

    const jsonClient = clientFrom([json({ model: item.upstreamModel, choices: [{ message: { content: "pong" } }] })])
    const jsonRes = await relayFor(jsonClient)(CHAT_URL, chatInit({ model: item.requested, messages: [] }))
    assert.equal((await jsonRes.json()).model, item.served, item.upstreamModel)
    assert.equal(JSON.parse(jsonClient.chatCalls[0].bodyText).model, item.sentModel, item.requested)
  }
})

test("relay 2xx non-200 JSON (201) also rewrites model to the requested public id", async () => {
  const client = clientFrom([json({ model: "some-unknown-vendor/model", choices: [] }, 201)])
  const response = await relayFor(client)(CHAT_URL, chatInit({ model: "glm-5.3-flash", messages: [] }))
  assert.equal(response.status, 201)
  assert.equal((await response.json()).model, "glm-5.3-flash")
})

test("relay SSE: first-chunk timeout produces error frame + DONE instead of hanging", async () => {
  const hanging = new Response(new ReadableStream({
    pull() {
      return new Promise(() => {})
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } })
  const relay = relayFor(clientFrom([hanging]), { firstChunkTimeoutMs: 20, idleTimeoutMs: 0 })
  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [], stream: true }))
  const text = await Promise.race([
    response.text(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("relay stream timeout test hung")), 1000)),
  ])
  assert.match(text, /"code":"stream_first_chunk_timeout"/u)
  assert.ok(text.endsWith("data: [DONE]\n\n"))
})

test("relay hints: 403/404/426/429/5xx preserve status/code/message/Retry-After and add Chinese hint", async () => {
  const cases = [
    { status: 403, body: { code: "forbidden", message: "denied" }, kind: "forbidden", pattern: /403/u },
    { status: 403, body: { code: "model_requires_credits", message: "This model is for credit users." }, kind: "credits_required", pattern: /积分|档位/u },
    { status: 404, body: { code: "model_not_found", message: "no such model" }, kind: "model_unavailable", pattern: /模型/u },
    { status: 426, body: { code: "upgrade_required", message: "below the required minimum" }, kind: "upgrade_required", pattern: /0\.6\.36/u, headers: { "retry-after": "3600" } },
    { status: 429, body: { code: "concurrent", message: "one request at a time" }, kind: "rate_limited", pattern: /Retry-After/u, headers: { "retry-after": "30" } },
    { status: 500, body: { error: { message: "upstream exploded" } }, kind: "upstream_error", pattern: /5xx/u },
  ]
  for (const item of cases) {
    const client = clientFrom([json(item.body, item.status, item.headers ?? {})])
    const response = await relayFor(client)(CHAT_URL, chatInit({ model: "particle", messages: [] }))
    assert.equal(response.status, item.status, String(item.status))
    if (item.headers?.["retry-after"]) assert.equal(response.headers.get("retry-after"), item.headers["retry-after"])
    assert.equal(response.headers.get("x-freepi-error-kind"), item.kind)
    const body = await response.json()
    assert.equal(body.hint.includes(""), true)
    assert.match(body.hint, item.pattern)
    if (item.body.error) {
      assert.equal(body.error.message, item.body.error.message, "upstream message preserved")
      assert.equal(body.error.hint, body.hint)
    } else {
      assert.equal(body.code, item.body.code)
      assert.equal(body.message, item.body.message)
    }
  }
})

test("relay cooldown: 402/403/429 cool the account; 429 account_cooldown without upstream; expires and success clears", async () => {
  let clock = 100_000
  const gate = createCooldownGate({ now: () => clock })
  const client = clientFrom([
    json({ code: "concurrent", message: "busy" }, 429, { "retry-after": "10" }),
    json({ model: "particle", choices: [] }),
    json({ model: "particle", choices: [] }),
  ])
  const relay = createRelay({
    getAuth: async () => ({ access: "tok-cool", uid: "uuid-1" }),
    client,
    adKeeper: adsStub(),
    sleepImpl: async () => {},
    random: () => 0,
    now: () => clock,
    cooldownGate: gate,
  })
  const first = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(first.status, 429)
  assert.equal((await first.json()).code, "concurrent")

  const second = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(second.status, 429)
  assert.equal(second.headers.get("retry-after"), "10")
  assert.equal((await second.json()).error.code, "account_cooldown")
  assert.equal(client.chatCalls.length, 1, "cooldown response must not hit upstream")

  clock += 11_000
  const third = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(third.status, 200)
  assert.equal(client.chatCalls.length, 2)
  assert.equal(gate.remaining("tok-cool"), 0, "success clears cooldown")
  const fourth = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(fourth.status, 200)
  assert.equal(client.chatCalls.length, 3)
})

test("relay cooldown: 402 cools; model-level 403 does not cool the account", async () => {
  let clock = 0
  const gate = createCooldownGate({ now: () => clock })
  const client = clientFrom([json({ code: "insufficient_credits" }, 402), json({ model: "particle", choices: [] })])
  const relay = createRelay({
    getAuth: async () => ({ access: "tok-402", uid: "uuid-1" }),
    client,
    adKeeper: adsStub(),
    sleepImpl: async () => {},
    now: () => clock,
    cooldownGate: gate,
  })
  const first = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(first.status, 402)
  assert.equal(first.headers.get("x-magpie-sign-in"), "kept")
  const second = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(second.status, 429)
  assert.equal((await second.json()).error.code, "account_cooldown")
  assert.equal(client.chatCalls.length, 1)

  const modelClient = clientFrom([
    json({ code: "model_requires_credits", message: "credits" }, 403),
    json({ model: "particle", choices: [] }),
  ])
  const modelGate = createCooldownGate({ now: () => clock })
  const modelRelay = createRelay({
    getAuth: async () => ({ access: "tok-403", uid: "uuid-1" }),
    client: modelClient,
    adKeeper: adsStub(),
    sleepImpl: async () => {},
    now: () => clock,
    cooldownGate: modelGate,
  })
  const denied = await modelRelay(CHAT_URL, chatInit({ model: "kimi-k3.1-pro", messages: [] }))
  assert.equal(denied.status, 403)
  const ok = await modelRelay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(ok.status, 200)
  assert.equal(modelClient.chatCalls.length, 2)
})

test("relay waits for the turn's ad work before chat; adsEnabled=false skips ads and still sets turn id", async () => {
  const ordered = []
  const ads = adsStub(ordered)
  const client = {
    chatCalls: [],
    async chat(args) {
      ordered.push("chat")
      client.chatCalls.push(args)
      return json({ model: "particle", choices: [] })
    },
  }
  const relay = createRelay({
    getAuth: async () => ({ access: "tok-ads", uid: "uuid-1" }),
    client,
    adKeeper: ads,
    sleepImpl: async () => {},
    random: () => 0,
  })
  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [{ role: "user", content: "hi" }] }))
  assert.equal(response.status, 200)
  assert.deepEqual(ordered, ["ads-start", "ads-done", "chat"])
  assert.equal(client.chatCalls[0].headers["x-turn-id"], "turn-1")
  assert.equal(ads.state.noteCalls, 1)
  assert.equal(ads.state.waitCalls, 1)

  const ordered2 = []
  let touched = false
  const disabledAds = {
    async noteUserTurn() {
      touched = true
      return "turn-should-not-use"
    },
    turnIdFor() {
      touched = true
      return ""
    },
    sessionFor() {
      return "magpie-test"
    },
    async waitForIdle() {
      touched = true
      return true
    },
  }
  const client2 = {
    chatCalls: [],
    async chat(args) {
      ordered2.push("chat")
      client2.chatCalls.push(args)
      return json({ model: "particle", choices: [] })
    },
  }
  const relay2 = createRelay({
    getAuth: async () => ({ access: "tok-no-ads", uid: "uuid-1" }),
    client: client2,
    adKeeper: disabledAds,
    adsEnabled: () => false,
    sleepImpl: async () => {},
    random: () => 0,
  })
  const res2 = await relay2(CHAT_URL, chatInit({ model: "particle", messages: [{ role: "user", content: "hi" }] }))
  assert.equal(res2.status, 200)
  assert.deepEqual(ordered2, ["chat"])
  assert.equal(touched, false)
  assert.match(client2.chatCalls[0].headers["x-turn-id"], /^[0-9a-f-]{36}$/u)
})

test("relay invalid JSON reports length only and never echoes the body", async () => {
  const client = clientFrom([json({}, 200)])
  const relay = relayFor(client)
  const response = await relay(CHAT_URL, { method: "POST", body: '{"model":"particle","token":"supersecret123456"' })
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.error.code, "invalid_request")
  assert.match(body.error.message, /字符/u)
  assert.equal(body.error.message.includes("supersecret123456"), false)
  assert.equal(body.error.message.includes("model"), false)
})

test("relay timeout message has a single prefix", async () => {
  const rawTimeout = clientFrom([() => Promise.reject(Object.assign(new Error("socket timed out"), { name: "TimeoutError" }))])
  const first = await relayFor(rawTimeout)(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(first.status, 504)
  const firstBody = await first.json()
  assert.equal(firstBody.error.code, "upstream_timeout")
  assert.match(firstBody.error.message, /^等待 free-pi 超时：socket timed out$/u)
  assert.equal(firstBody.error.message.includes("上游等待超时"), false)

  const prefixed = clientFrom([
    () => Promise.reject(new ApiError("上游等待超时：inner reason", { status: 504, code: CODES.upstreamTimeout })),
  ])
  const second = await relayFor(prefixed)(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  const secondBody = await second.json()
  assert.equal(secondBody.error.message, "等待 free-pi 超时：inner reason")
})

test("relay request body: developer role and max_completion_tokens normalize only when the target is absent", async () => {
  const client = clientFrom([json({ model: "particle", choices: [] })])
  const relay = relayFor(client)
  const response = await relay(CHAT_URL, chatInit({
    model: "particle",
    messages: [{ role: "developer", content: "be brief" }, { role: "user", content: "hi" }],
    max_completion_tokens: 64,
    unknown_field: { keep: true },
    parallel_tool_calls: false,
  }))
  assert.equal(response.status, 200)
  const sent = JSON.parse(client.chatCalls[0].bodyText)
  assert.equal(sent.messages[0].role, "system", "developer maps to system when no system message exists")
  assert.equal(sent.max_tokens, 64, "max_completion_tokens maps to max_tokens")
  assert.equal("max_completion_tokens" in sent, false)
  assert.deepEqual(sent.unknown_field, { keep: true }, "unknown fields stay untouched")
  assert.equal(sent.parallel_tool_calls, false)

  const bothClient = clientFrom([json({ model: "particle", choices: [] })])
  const bothResponse = await relayFor(bothClient)(CHAT_URL, chatInit({
    model: "particle",
    messages: [{ role: "developer", content: "dev" }, { role: "system", content: "sys" }, { role: "user", content: "hi" }],
    max_completion_tokens: 64,
    max_tokens: 128,
  }))
  assert.equal(bothResponse.status, 200)
  const bothSent = JSON.parse(bothClient.chatCalls[0].bodyText)
  assert.equal(bothSent.messages[0].role, "developer", "existing system message wins: developer is not rewritten")
  assert.equal(bothSent.messages[1].role, "system")
  assert.equal(bothSent.max_tokens, 128, "existing max_tokens is not overwritten")
  assert.equal(bothSent.max_completion_tokens, 64, "existing max_completion_tokens is preserved")
})

test("relay 402 uses /me refill_at as cooldown and falls back to 5 minutes when unknown", async () => {
  const base = Date.parse("2026-12-23T12:00:00Z")
  let clock = base
  const gate = createCooldownGate({ now: () => clock })
  const knownClient = clientFrom([json({ code: "insufficient_credits", message: "no credits" }, 402)])
  const knownRelay = createRelay({
    getAuth: async () => ({ access: "tok-402-refill", uid: "uuid-1" }),
    client: knownClient,
    adKeeper: adsStub(),
    sleepImpl: async () => {},
    now: () => clock,
    cooldownGate: gate,
    usageReader: { refillAt: () => new Date(base + 2 * 60_000).toISOString() },
  })
  const first = await knownRelay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(first.status, 402)
  assert.equal(gate.remaining("tok-402-refill"), 2 * 60_000)

  const cooled = await knownRelay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(cooled.status, 429)
  assert.equal(cooled.headers.get("retry-after"), "120")
  assert.equal((await cooled.json()).error.code, "account_cooldown")

  const unknownGate = createCooldownGate({ now: () => clock })
  const unknownClient = clientFrom([json({ code: "insufficient_credits" }, 402)])
  const unknownRelay = createRelay({
    getAuth: async () => ({ access: "tok-402-unknown", uid: "uuid-1" }),
    client: unknownClient,
    adKeeper: adsStub(),
    sleepImpl: async () => {},
    now: () => clock,
    cooldownGate: unknownGate,
  })
  const seconds = await unknownRelay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(seconds.status, 402)
  assert.equal(unknownGate.remaining("tok-402-unknown"), 5 * 60_000)
})

test("relay redacts auth errors and network retry uses delay + jitter", async () => {
  const failingAuth = createRelay({
    getAuth: async () => {
      throw new Error("Bearer supersecret123456 unreadable")
    },
    client: clientFrom([json({}, 500)]),
    adKeeper: adsStub(),
    sleepImpl: async () => {},
  })
  const authRes = await failingAuth(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(authRes.status, 503)
  const authBody = await authRes.json()
  assert.equal(authBody.error.message.includes("supersecret123456"), false)
  assert.match(authBody.error.message, /\[REDACTED\]/u)

  const sleeps = []
  const retryClient = clientFrom([
    () => Promise.reject(new Error("ECONNRESET")),
    json({ model: "particle", choices: [] }),
  ])
  const retryRelay = createRelay({
    getAuth: async () => ({ access: "tok-retry", uid: "uuid-1" }),
    client: retryClient,
    adKeeper: adsStub(),
    pacing: createPacingGate({ minIntervalMs: 0, jitterMs: 0, sleep: async () => {} }),
    sleepImpl: async (ms) => {
      sleeps.push(ms)
    },
    retryDelayMs: 600,
    retryJitterMs: 300,
    random: () => 1,
  })
  const retryRes = await retryRelay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(retryRes.status, 200)
  assert.deepEqual(sleeps, [900])
  assert.equal(retryClient.chatCalls.length, 2)
})

test("relay errors carry the upstream model id that failed: x-magpie-error-model header + error.model", async () => {
  const cases = [
    { status: 403, body: { code: "model_requires_credits", message: "This model needs premium credits." }, kind: "credits_required" },
    { status: 404, body: { code: "model_not_found", message: "no such model" }, kind: "model_unavailable" },
    { status: 400, body: { error: { message: "bad param", code: "bad_request" } }, kind: "bad_request" },
    { status: 429, body: { code: "concurrent", message: "one request at a time" }, kind: "rate_limited" },
  ]
  for (const item of cases) {
    const client = clientFrom([json(item.body, item.status)])
    const response = await relayFor(client)(CHAT_URL, chatInit({ model: "freepi/deepseek-v4.1-flash-1214", messages: [] }))
    assert.equal(response.status, item.status, String(item.status))
    assert.equal(response.headers.get("x-freepi-error-kind"), item.kind, String(item.status))
    assert.equal(response.headers.get("x-magpie-error-model"), "deepseek-v4.1-flash", String(item.status))
    const body = await response.json()
    assert.equal(body.model, "deepseek-v4.1-flash", "top-level error.model is the upstream id")
    if (item.body.error) assert.equal(body.error.model, "deepseek-v4.1-flash", "nested error.model is the upstream id")
    assert.equal(JSON.parse(client.chatCalls[0].bodyText).model, "deepseek-v4.1-flash", "upstream got raw id")
  }
})

test("relay errors for a model without an alias use the requested id as upstream model", async () => {
  const client = clientFrom([json({ code: "model_requires_credits", message: "credits" }, 403)])
  const response = await relayFor(client)(CHAT_URL, chatInit({ model: "kimi-k3.1-pro", messages: [] }))
  assert.equal(response.headers.get("x-magpie-error-model"), "kimi-k3.1-pro")
  const body = await response.json()
  assert.equal(body.model, "kimi-k3.1-pro")
})
