import test from "node:test"
import assert from "node:assert/strict"

import * as pluginModule from "../../index.mjs"
import { createClient } from "../../src/client.mjs"
import {
  BASE,
  INFERENCE_BASE,
  INFERENCE_ORIGIN,
  modelsFromInferenceIds,
  modelsForApiKey,
} from "../../src/provider.mjs"
import { json, makeToken } from "../fixtures/helpers.mjs"

const API_KEY = "test-key"
const API_AUTH = { type: "api", key: API_KEY }
const LEGACY_TOKEN = makeToken({ sub: "uuid-legacy" })
const LEGACY_AUTH = { access: LEGACY_TOKEN, uid: "uuid-legacy" }

function mockFetch(overrides = {}) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const href = String(url)
    calls.push({ href, init })
    if (overrides[href]) return overrides[href](init)
    if (href === `${INFERENCE_BASE}/models`) {
      return json({
        object: "list",
        data: [{ id: "deepseek-v4.1-flash", object: "model", created: 1724000000, owned_by: "freepi" }],
      })
    }
    if (href === `${INFERENCE_BASE}/chat/completions`) {
      return json({ model: "deepseek-v4.1-flash", choices: [{ message: { role: "assistant", content: "pong" } }] })
    }
    if (href.endsWith("/v1/chat/completions")) {
      return json({ model: "particle", choices: [{ message: { role: "assistant", content: "legacy pong" } }] })
    }
    if (href.endsWith("/me")) {
      return json({ user_id: "uuid-legacy", handle: "999AAAXXX", tier: "young", allowance_credits: 100, remaining_credits_today: 50 })
    }
    if (href.endsWith("/client-version")) {
      return json({ min: "0.6.28", latest: "0.6.36", default_model: "particle", models: [{ id: "particle", display_name: "Particle-1", free: true }] })
    }
    if (href.includes("/ads/next")) return json({ ad_id: "ad-1", click_token: "ct-1" })
    if (href.includes("/ads/impression")) return json({ ok: true })
    return json({})
  }
  return { fetchImpl, calls }
}

test("API Key auth method: type api, saves key without access/refresh, never logs key", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const method = plugin.auth.methods.find((item) => item.type === "api")
  assert.ok(method)
  assert.match(method.label, /API Key/u)
  assert.equal(method.prompts[0].key, "key")
  assert.match(method.prompts[0].message, /dashboard\/api/u)
  const result = await method.authorize({ key: `Bearer ${API_KEY}` })
  assert.equal(result.type, "success")
  assert.equal(result.key, API_KEY)
  assert.equal("access" in result, false)
  assert.equal("refresh" in result, false)
  assert.equal(result.metadata.site, INFERENCE_ORIGIN)
  assert.equal(JSON.stringify(result).includes(LEGACY_TOKEN), false)
  assert.equal(mock.calls.length, 0, "authorize must not make network calls")
})

test("loader baseURL selects official inference base for API key and legacy base for OAuth", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const apiLoader = await plugin.auth.loader(async () => API_AUTH)
  assert.equal(apiLoader.baseURL, INFERENCE_BASE)
  assert.equal(apiLoader.apiKey, "")
  const oauthLoader = await plugin.auth.loader(async () => LEGACY_AUTH)
  assert.equal(oauthLoader.baseURL, BASE)
  const noneLoader = await plugin.auth.loader(async () => null)
  assert.equal(noneLoader.baseURL, BASE)
  const noneRes = await noneLoader.fetch("https://api.freepi.ai/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(noneRes.status, 401)
})

test("API key chat: official base URL, Bearer test-key header, no legacy headers/ads/me/catalog calls, model mapping", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const loader = await plugin.auth.loader(async () => API_AUTH)

  const response = await loader.fetch(`${INFERENCE_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({
      model: "freepi/deepseek-v4.1-flash-1214",
      messages: [{ role: "user", content: "hi" }],
      stream: false,
    }),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.model, "deepseek-v4.1-flash-1214", "response echoes requested public id")
  assert.equal(body.choices[0].message.content, "pong")

  const chatCall = mock.calls.find((call) => call.href.endsWith("/chat/completions"))
  assert.ok(chatCall)
  assert.equal(chatCall.href, `${INFERENCE_ORIGIN}/v1/chat/completions`)
  assert.equal(chatCall.init.headers.get("authorization"), `Bearer ${API_KEY}`)
  for (const legacyHeader of ["x-client-version", "x-session-id", "x-ad-context", "x-turn-id"]) {
    assert.equal(chatCall.init.headers.get(legacyHeader), null, `${legacyHeader} must not be sent in API key mode`)
  }
  assert.equal(JSON.parse(chatCall.init.body).model, "deepseek-v4.1-flash")
  assert.equal(mock.calls.some((call) => call.href.includes("/ads/")), false, "API key mode skips ads")
  assert.equal(mock.calls.some((call) => call.href.endsWith("/me")), false, "API key mode does not call legacy /me")
  assert.equal(mock.calls.some((call) => call.href.endsWith("/client-version")), false, "API key mode does not call legacy catalog")
})

test("API key streaming chat uses official base and intercepts the Freepi notice too", async () => {
  const note = "Note from Freepi: this endpoint is for Freepi's own apps. create a free API key at https://freepi.ai/dashboard/api then set the base URL to https://inference.freepi.ai/v1 and the model to deepseek-v4.1-flash."
  const mock = mockFetch({
    [`${INFERENCE_BASE}/chat/completions`]: () => new Response(
      `data: ${JSON.stringify({ model: "deepseek-v4.1-flash", choices: [{ delta: { content: note } }] })}\n\n`,
      { status: 200, headers: { "content-type": "text/event-stream" } },
    ),
  })
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const loader = await plugin.auth.loader(async () => API_AUTH)
  const response = await loader.fetch(`${INFERENCE_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-v4.1-flash-1214", messages: [], stream: true }),
  })
  assert.equal(response.status, 403)
  assert.equal(response.headers.get("x-freepi-error-kind"), "api_key_required")
  const body = await response.json()
  assert.equal(body.error.code, "api_key_required")
  assert.equal(body.error.status, 403)
  assert.equal(JSON.stringify(body).includes('"delta"'), false)
})

test("provider.models for API key reads GET /v1/models on inference.freepi.ai and returns the official model", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const models = await plugin.provider.models(undefined, { auth: API_AUTH })
  assert.deepEqual(Object.keys(models), ["deepseek-v4.1-flash-1214"])
  const model = models["deepseek-v4.1-flash-1214"]
  assert.equal(model.id, "deepseek-v4.1-flash-1214")
  assert.equal(model.api.id, "deepseek-v4.1-flash")
  assert.equal(model.api.url, INFERENCE_BASE)
  assert.equal(model.default, true)
  assert.equal(model.free, true)
  assert.deepEqual(model.limit, { context: 1_000_000, output: 393216 })
  assert.equal("access" in model, false)
  const modelsCall = mock.calls.find((call) => call.href === `${INFERENCE_BASE}/models`)
  assert.ok(modelsCall)
  assert.equal(modelsCall.init.method, "GET")
  assert.equal(modelsCall.init.headers.get("authorization"), `Bearer ${API_KEY}`)
  assert.equal(modelsCall.init.headers.get("x-client-version"), null)
  assert.equal(mock.calls.some((call) => call.href.includes("api.freepi.ai")), false)
})

test("provider.models for API key falls back to the single static official model when /v1/models fails", async () => {
  const mock = mockFetch({
    [`${INFERENCE_BASE}/models`]: () => json({ error: { message: "down" } }, 500),
  })
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const models = await plugin.provider.models(undefined, { auth: API_AUTH })
  assert.deepEqual(Object.keys(models), ["deepseek-v4.1-flash-1214"])
  assert.equal(models["deepseek-v4.1-flash-1214"].default, true)
  assert.equal(models["deepseek-v4.1-flash-1214"].api.url, INFERENCE_BASE)
  assert.deepEqual(models["deepseek-v4.1-flash-1214"].limit, { context: 1_000_000, output: 393216 })
})

test("usage for API key returns empty windows without calling legacy /me", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const usage = await plugin.auth.usage(async () => API_AUTH)
  assert.deepEqual(usage, { windows: [] })
  assert.equal(mock.calls.some((call) => call.href.endsWith("/me")), false)
})

test("relay /models for API key uses inference catalog (and static fallback), never legacy catalog/me", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const loader = await plugin.auth.loader(async () => API_AUTH)
  const res = await loader.fetch(`${INFERENCE_BASE}/models`, { method: "GET" })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.deepEqual(body.data.map((m) => m.id), ["deepseek-v4.1-flash-1214"])
  assert.equal(mock.calls.some((call) => call.href.includes("/client-version")), false)
  assert.equal(mock.calls.some((call) => call.href.endsWith("/me")), false)

  const failingMock = mockFetch({ [`${INFERENCE_BASE}/models`]: () => json({}, 503) })
  const failingPlugin = await pluginModule.FreePiPlugin({}, { fetch: failingMock.fetchImpl })
  const failingLoader = await failingPlugin.auth.loader(async () => API_AUTH)
  const fallbackRes = await failingLoader.fetch(`${INFERENCE_BASE}/models`, { method: "GET" })
  assert.equal(fallbackRes.status, 200)
  assert.deepEqual((await fallbackRes.json()).data.map((m) => m.id), ["deepseek-v4.1-flash-1214"])
})

test("legacy OAuth loader still targets api.freepi.ai with CLI headers and model mapping", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const loader = await plugin.auth.loader(async () => LEGACY_AUTH)
  const res = await loader.fetch(`${BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-v4.1-flash-1214", messages: [], stream: false }),
  })
  assert.equal(res.status, 200)
  const call = mock.calls.find((item) => item.href.endsWith("/v1/chat/completions"))
  assert.equal(call.href, `${BASE}/chat/completions`)
  assert.equal(call.init.headers.get("authorization"), `Bearer ${LEGACY_TOKEN}`)
  assert.ok(call.init.headers.get("x-client-version"))
  assert.equal(JSON.parse(call.init.body).model, "deepseek-v4.1-flash")
  assert.equal(JSON.parse(call.init.body).model === "particle", false)
})

test("createClient: chat uses custom origin and inferenceModels hits /v1/models with Bearer only", async () => {
  const calls = []
  const client = createClient({
    fetchImpl: async (url, init = {}) => {
      calls.push({ url: String(url), init })
      return json({ object: "list", data: [] })
    },
  })
  await client.inferenceModels(API_KEY)
  assert.equal(calls[0].url, `${INFERENCE_ORIGIN}/v1/models`)
  assert.equal(calls[0].init.headers.get("authorization"), `Bearer ${API_KEY}`)
  assert.equal(calls[0].init.headers.get("x-client-version"), null)
  assert.equal(calls[0].init.headers.get("accept"), "application/json")

  await client.chat({ token: API_KEY, origin: INFERENCE_ORIGIN, bodyText: "{}", stream: false, headers: {} })
  assert.equal(calls[1].url, `${INFERENCE_ORIGIN}/v1/chat/completions`)
  assert.equal(calls[1].init.headers.get("authorization"), `Bearer ${API_KEY}`)
  assert.equal(calls[1].init.headers.get("x-client-version"), null)
})

test("modelsFromInferenceIds: maps known ids to public ids, defaults only chosen model, supports unknown ids", () => {
  const models = modelsFromInferenceIds(["deepseek-v4.1-flash", "future-model"])
  assert.deepEqual(Object.keys(models), ["deepseek-v4.1-flash-1214", "future-model"])
  assert.equal(models["deepseek-v4.1-flash-1214"].default, true)
  assert.equal(models["future-model"].default, undefined)
  assert.equal(models["future-model"].name, "future-model")
  assert.equal(models["future-model"].api.id, "future-model")
  assert.equal(models["future-model"].api.url, INFERENCE_BASE)
  assert.equal("access" in models["deepseek-v4.1-flash-1214"], false)

  const fallback = modelsForApiKey()
  assert.deepEqual(Object.keys(fallback), ["deepseek-v4.1-flash-1214"])
  assert.equal(fallback["deepseek-v4.1-flash-1214"].default, true)
})
