import test from "node:test"
import assert from "node:assert/strict"

import { createRelay } from "../../src/relay.mjs"
import { MODEL_DEFS } from "../../src/provider.mjs"
import { json, sse } from "../fixtures/helpers.mjs"

const CHAT_URL = "https://api.freepi.ai/v1/chat/completions"

function clientFrom(sequence) {
  let index = 0
  const client = {
    chatCalls: [],
    resetCalls: [],
    async chat(args) {
      client.chatCalls.push(args)
      const item = sequence[Math.min(index, sequence.length - 1)]
      index += 1
      return typeof item === "function" ? item(args) : item
    },
    async sessionReset(token) {
      client.resetCalls.push({ token })
      return json({ released: true })
    },
  }
  return client
}

function adsStub() {
  const state = { turns: 0, forced: 0, turnId: "" }
  return {
    state,
    async noteUserTurn() {
      state.turns += 1
      state.turnId = `turn-test-${state.turns}`
      return state.turnId
    },
    turnIdFor() {
      return state.turnId || "turn-test"
    },
    async force() {
      state.forced += 1
      return { ok: true }
    },
    sessionFor() {
      return "magpie-test"
    },
  }
}

function relayFor(client, ads = adsStub()) {
  return {
    ads,
    fetch: createRelay({
      getAuth: async () => ({ access: "tok", uid: "uuid-1" }),
      client,
      adKeeper: ads,
      sleepImpl: async () => {},
    }),
  }
}

const chatInit = (body) => ({ method: "POST", body: JSON.stringify(body) })

test("/models 由插件自己回答，不打上游", async () => {
  const client = clientFrom([json({ nope: true }, 500)])
  const { fetch: relay } = relayFor(client)
  const response = await relay("https://api.freepi.ai/v1/models", { method: "GET" })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.object, "list")
  assert.equal(body.data.length, 9)
  assert.equal(body.data.some((m) => m.id === "kimi-k3.1-pro"), false)
  assert.equal(client.chatCalls.length, 0)
})

test("成功的流式响应经 SSE 安全网：内容保留并补齐缺失的 [DONE]", async () => {
  const upstream = sse('data: {"choices":[]}\n\n')
  const client = clientFrom([upstream])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({
    model: "freepi/deepseek-v4.1-flash-1214",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  }))

  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'data: {"choices":[]}\n\ndata: [DONE]\n\n')
  assert.equal(client.chatCalls.length, 1)
  assert.equal(client.chatCalls[0].stream, true)
  assert.equal(JSON.parse(client.chatCalls[0].bodyText).model, "deepseek-v4.1-flash")
})

test("409 concurrent_session：原样透传，不调用 /session/reset 也不重试", async () => {
  const client = clientFrom([json({ code: "concurrent_session", message: "another session is active" }, 409)])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 409)
  assert.equal((await response.json()).code, "concurrent_session")
  assert.equal(client.resetCalls.length, 0)
  assert.equal(client.chatCalls.length, 1)
})

test("429 concurrent：原样透传状态、正文与 Retry-After，不本地重试", async () => {
  const client = clientFrom([json({ code: "concurrent", message: "one request at a time" }, 429, { "retry-after": "30" })])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 429)
  assert.equal(response.headers.get("retry-after"), "30")
  const body = await response.json()
  assert.equal(body.code, "concurrent")
  assert.equal(body.message, "one request at a time")
  assert.equal(client.chatCalls.length, 1)
})

test("429 concurrent_session 同样原样透传", async () => {
  const client = clientFrom([json({ code: "concurrent_session" }, 429)])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 429)
  assert.equal((await response.json()).code, "concurrent_session")
  assert.equal(client.resetCalls.length, 0)
  assert.equal(client.chatCalls.length, 1)
})

test("429 ads_required 原样透传，不补刷广告也不重试", async () => {
  const client = clientFrom([json({ code: "ads_required", message: "watch an ad" }, 429)])
  const ads = adsStub()
  const { fetch: relay } = relayFor(client, ads)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 429)
  assert.equal((await response.json()).code, "ads_required")
  assert.equal(ads.state.forced, 0)
  assert.equal(client.chatCalls.length, 1)
})

test("403 ads_required 原样透传，不改 429 也不补刷广告", async () => {
  const client = clientFrom([json({ code: "ads_required" }, 403)])
  const ads = adsStub()
  const { fetch: relay } = relayFor(client, ads)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 403)
  assert.equal((await response.json()).code, "ads_required")
  assert.equal(ads.state.forced, 0)
  assert.equal(client.chatCalls.length, 1)
})

test("401 有登录失效证据：保留上游正文并加 expired 标记头", async () => {
  const client = clientFrom([json({ code: "unauthorized" }, 401)])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 401)
  assert.equal(response.headers.get("x-magpie-sign-in"), "expired")
  assert.equal((await response.json()).code, "unauthorized")
})

test("裸 401：原样透传，不加 X-Magpie-Sign-In", async () => {
  const client = clientFrom([new Response("", { status: 401 })])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 401)
  assert.equal(response.headers.get("x-magpie-sign-in"), null)
  assert.equal(client.chatCalls.length, 1)
})

test("402 加 kept 标记头，保留上游状态、正文与头", async () => {
  const client = clientFrom([json({ code: "insufficient_credits", message: "no credits" }, 402, { "x-upstream": "present" })])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 402)
  assert.equal(response.headers.get("x-magpie-sign-in"), "kept")
  assert.equal(response.headers.get("x-upstream"), "present")
  assert.equal((await response.json()).code, "insufficient_credits")
  assert.equal(client.chatCalls.length, 1)
})

test("403 model_requires_credits 原样透传，不改 429", async () => {
  const client = clientFrom([
    json({ code: "model_requires_credits", message: "This model is for credit users." }, 403),
  ])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "kimi-k3.1-pro", messages: [] }))
  assert.equal(response.status, 403)
  const body = await response.json()
  assert.equal(body.code, "model_requires_credits")
  assert.equal(body.message, "This model is for credit users.")
  assert.equal(client.chatCalls.length, 1)
})

test("426 / upgrade_required 原样透传 426，保留 Retry-After 与上游正文", async () => {
  const client = clientFrom([
    json({ code: "upgrade_required", message: "your free-pi-cli is out of date" }, 426, { "retry-after": "3600" }),
  ])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 426)
  assert.equal(response.headers.get("retry-after"), "3600")
  const body = await response.json()
  assert.equal(body.code, "upgrade_required")
  assert.equal(body.message, "your free-pi-cli is out of date")
})

test("403 premium_allowance / reward_required 原样透传 403", async () => {
  for (const code of ["premium_allowance", "reward_required"]) {
    const client = clientFrom([json({ code, message: "switch to the default model" }, 403)])
    const { fetch: relay } = relayFor(client)
    const response = await relay(CHAT_URL, chatInit({ model: "kimi-k3.1-pro", messages: [] }))
    assert.equal(response.status, 403, code)
    assert.equal((await response.json()).code, code)
  }
})

test("403 consent_required 原样透传 403", async () => {
  const client = clientFrom([json({ code: "consent_required", message: "consent required" }, 403)])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 403)
  assert.equal((await response.json()).code, "consent_required")
  assert.equal(response.headers.get("x-magpie-sign-in"), null)
})

test("5xx 原样透传，不改写为 503", async () => {
  const client = clientFrom([json({ error: { message: "upstream exploded" } }, 500)])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 500)
  assert.equal((await response.json()).error.message, "upstream exploded")
  assert.equal(client.chatCalls.length, 1)
})

test("其它上游错误原样透传（保留厂商 message）", async () => {
  const client = clientFrom([json({ error: { message: "unsupported parameter", code: "bad_request" } }, 400)])
  const { fetch: relay } = relayFor(client)

  const response = await relay(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.error.message, "unsupported parameter")
})

test("不支持的端点用 501，不用 404", async () => {
  const client = clientFrom([json({}, 200)])
  const { fetch: relay } = relayFor(client)
  const response = await relay("https://api.freepi.ai/v1/embeddings", { method: "POST", body: "{}" })
  assert.equal(response.status, 501)
  const body = await response.json()
  assert.equal(body.error.code, "not_implemented")
})

test("非法 JSON / 缺 model → 400 invalid_request", async () => {
  const client = clientFrom([json({}, 200)])
  const { fetch: relay } = relayFor(client)

  const bad = await relay(CHAT_URL, { method: "POST", body: "{oops" })
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).error.code, "invalid_request")

  const noModel = await relay(CHAT_URL, { method: "POST", body: JSON.stringify({ messages: [] }) })
  assert.equal(noModel.status, 400)
  assert.equal((await noModel.json()).error.code, "invalid_request")
})

test("网络错误 → 503（可重试），超时 → 504", async () => {
  const netClient = clientFrom([() => Promise.reject(new Error("ECONNRESET"))])
  const net = await relayFor(netClient).fetch(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(net.status, 503)
  assert.equal((await net.json()).error.code, "upstream_unavailable")

  const slowClient = clientFrom([() => Promise.reject(Object.assign(new Error("timeout"), { name: "TimeoutError" }))])
  const slow = await relayFor(slowClient).fetch(CHAT_URL, chatInit({ model: "particle", messages: [] }))
  assert.equal(slow.status, 504)
  assert.equal((await slow.json()).error.code, "upstream_timeout")
})
