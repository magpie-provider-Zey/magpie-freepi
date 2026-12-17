import test from "node:test"
import assert from "node:assert/strict"

import * as pluginModule from "../../index.mjs"
import { json, makeToken } from "../fixtures/helpers.mjs"

const TOKEN = makeToken({ sub: "uuid-opt" })
const AUTH = { access: TOKEN, uid: "uuid-opt" }

function mockFetch() {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const href = String(url)
    calls.push({ href, init })
    if (href.endsWith("/me")) {
      return json({ user_id: "uuid-opt", handle: "999OPT", tier: "young", allowance_credits: 10, remaining_credits_today: 9 })
    }
    if (href.endsWith("/client-version")) {
      return json({ min: "0.6.28", latest: "0.6.36", default_model: "particle", models: [{ id: "particle", display_name: "Particle-1", free: true }] })
    }
    if (href.includes("/ads/next")) return json({ ad_id: "ad-1", click_token: "ct-1" })
    if (href.includes("/ads/impression")) return json({ ok: true })
    if (href.endsWith("/v1/chat/completions")) {
      return json({ model: "particle", choices: [{ message: { role: "assistant", content: "ok" } }] })
    }
    return json({})
  }
  return { fetchImpl, calls, adsCalls: () => calls.filter((call) => call.href.includes("/ads/")) }
}

async function waitFor(predicate, timeoutMs = 300) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return predicate()
}

test("ads_keepalive=false: login, loader chat, provider.models and usage send zero ad requests", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin(
    { magpie: { option: (provider, key) => (provider === "freepi" && key === "ads_keepalive" ? false : undefined) } },
    { fetch: mock.fetchImpl },
  )
  assert.equal(plugin.auth.options.some((option) => option.key === "ads_keepalive"), true)

  const method = plugin.auth.methods.find((candidate) => candidate.label.includes("粘贴"))
  const flow = await method.authorize({ token: TOKEN })
  const login = await flow.callback()
  assert.equal(login.type, "success")

  const loader = await plugin.auth.loader(async () => AUTH)
  const chat = await loader.fetch("https://api.freepi.ai/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "freepi/particle", messages: [{ role: "user", content: "hi" }], stream: false }),
  })
  assert.equal(chat.status, 200)

  const models = await plugin.provider.models(undefined, { auth: AUTH })
  assert.deepEqual(Object.keys(models), ["particle"])

  const usage = await plugin.auth.usage(async () => AUTH)
  assert.equal(usage.windows.length, 1)

  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(mock.adsCalls().length, 0, "ads_keepalive=false must not send ad requests")
  const chatCall = mock.calls.find((call) => call.href.endsWith("/v1/chat/completions"))
  assert.ok(chatCall.init.headers.get("x-turn-id"))
})

test("default ads_keepalive: read-only hooks (loader / provider.models / usage) never trigger ads", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })

  const loader = await plugin.auth.loader(async () => AUTH)
  assert.equal(typeof loader.fetch, "function")
  await plugin.provider.models(undefined, { auth: AUTH })
  await plugin.auth.usage(async () => AUTH)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(mock.adsCalls().length, 0, "read-only hooks must not trigger ads")
})

test("default ads_keepalive: login kicks the launch banner once", async () => {
  const mock = mockFetch()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const method = plugin.auth.methods.find((candidate) => candidate.label.includes("粘贴"))
  const flow = await method.authorize({ token: TOKEN })
  const login = await flow.callback()
  assert.equal(login.type, "success")
  const saw = await waitFor(() => mock.adsCalls().some((call) => call.href.includes("/ads/next")))
  assert.equal(saw, true, "login should kick the launch banner when ads_keepalive is on")
  const impression = await waitFor(() => mock.adsCalls().some((call) => call.href.includes("/ads/impression")))
  assert.equal(impression, true)
})
