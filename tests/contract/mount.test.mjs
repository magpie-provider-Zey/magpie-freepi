import test from "node:test"
import assert from "node:assert/strict"

import * as pluginModule from "../../index.mjs"
import { CLIENT_VERSION, MODEL_DEFS } from "../../src/provider.mjs"
import { json, makeToken, sse } from "../fixtures/helpers.mjs"

const TOKEN = makeToken({ sub: "uuid-mount" })

function fetchMock(overrides = {}) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const href = String(url)
    calls.push({ href, init })
    if (overrides[href]) return overrides[href](init)
    if (href.endsWith("/me")) {
      return json({
        user_id: "uuid-mount",
        handle: "999AAAXXX",
        tier: "young",
        allowance_credits: 100,
        remaining_credits_today: 50,
        refill_at: "2026-11-13T00:00:00.000Z",
      })
    }
    if (href.includes("/ads/next")) return json({ ad_id: "ad-1", click_token: "ct-1" })
    if (href.includes("/ads/impression")) return json({ ok: true })
    if (href.endsWith("/v1/chat/completions")) return sse("data: {}\n\n")
    return json({})
  }
  return { fetchImpl, calls }
}

test("入口只导出一个函数（多导一个会被当成第二个插件）", () => {
  const exportedFunctions = Object.entries(pluginModule).filter(([, value]) => typeof value === "function")
  assert.deepEqual(exportedFunctions.map(([name]) => name), ["FreePiPlugin"])
})

test("config 钩子提供 provider 与免费静态模型表；用户已配置时不覆盖", async () => {
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: fetchMock().fetchImpl })

  const cfg = {}
  await plugin.config(cfg)
  const provider = cfg.provider.freepi
  assert.equal(provider.name, "free-pi")
  assert.equal(provider.npm, "@ai-sdk/openai-compatible")
  assert.equal(provider.api, "https://inference.freepi.ai/v1")
  assert.equal(provider.searches, false)
  assert.equal(Object.keys(provider.models).length, 9)
  assert.equal("kimi-k3.1-pro" in provider.models, false)

  const custom = { provider: { freepi: { name: "自定义", models: { x: { id: "x" } } } } }
  await plugin.config(custom)
  assert.equal(custom.provider.freepi.name, "自定义")
  assert.deepEqual(Object.keys(custom.provider.freepi.models), ["x"])
})

test("auth 钩子：API Key + 两条旧版登录方式、单账号并发 1、没有签到入口", async () => {
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: fetchMock().fetchImpl })
  assert.equal(plugin.auth.provider, "freepi")
  assert.equal(plugin.auth.maxConcurrency, 1)
  assert.equal(plugin.auth.methods.length, 3)
  const apiKeyMethod = plugin.auth.methods.find((method) => method.type === "api")
  assert.ok(apiKeyMethod)
  assert.match(apiKeyMethod.label, /API Key/u)
  assert.equal(apiKeyMethod.prompts[0].key, "key")
  const deviceMethod = plugin.auth.methods.find((method) => method.label.includes("设备码"))
  assert.ok(deviceMethod)
  assert.equal(deviceMethod.type, "oauth")
  assert.equal(deviceMethod.prompts, undefined)
  const pasteMethod = plugin.auth.methods.find((method) => method.label.includes("粘贴"))
  assert.equal(pasteMethod.prompts[0].key, "token")
  assert.equal(plugin.auth.checkin, undefined)
})

test("loader 返回 baseURL / fetch，并给上游带 Bearer token", async () => {
  const mock = fetchMock()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const loader = await plugin.auth.loader(async () => ({ access: TOKEN, uid: "uuid-mount" }))

  assert.equal(loader.baseURL, "https://api.freepi.ai/v1")
  assert.equal(typeof loader.fetch, "function")

  const response = await loader.fetch("https://api.freepi.ai/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "particle", messages: [], stream: true }),
  })
  assert.equal(response.status, 200)

  const chatCall = mock.calls.find((call) => call.href.endsWith("/v1/chat/completions"))
  assert.ok(chatCall)
  assert.equal(chatCall.init.headers.get("authorization"), `Bearer ${TOKEN}`)
  assert.equal(chatCall.init.headers.get("accept"), "text/event-stream")
  assert.match(chatCall.init.headers.get("x-session-id"), /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
  assert.equal(chatCall.init.headers.get("x-client-version"), CLIENT_VERSION)
  assert.match(chatCall.init.headers.get("x-turn-id"), /^[0-9a-f-]{36}$/u)
  assert.equal(chatCall.init.headers.get("x-ad-context"), "none")
})

test("usage 钩子从 /me 算出已用百分比", async () => {
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: fetchMock().fetchImpl })
  const usage = await plugin.auth.usage(async () => ({ access: TOKEN, uid: "uuid-mount" }))

  assert.equal(usage.user, "999AAAXXX")
  assert.equal(usage.plan, "young")
  const quota = usage.windows[0]
  assert.equal(quota.used, 50)
  assert.equal(quota.amount, 50)
  assert.equal(quota.limit, 100)
  assert.equal(quota.resetsAt, "2026-11-13T00:00:00.000Z")
})

test("usage 钩子对 401 保留上游文案并在有证据时标 signIn expired", async () => {
  const mock = fetchMock({
    "https://api.freepi.ai/me": () => json({ code: "unauthorized" }, 401),
  })
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const usage = await plugin.auth.usage(async () => ({ access: TOKEN, uid: "uuid-mount" }))
  assert.equal(usage.signIn, "expired")
  assert.match(usage.error, /unauthorized/u)
  assert.doesNotMatch(usage.error, /登录已失效/u)
})

test("usage 钩子对裸 401 不写 signIn、不编造登录失效文案", async () => {
  const mock = fetchMock({
    "https://api.freepi.ai/me": () => new Response("", { status: 401 }),
  })
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const usage = await plugin.auth.usage(async () => ({ access: TOKEN, uid: "uuid-mount" }))
  assert.equal("signIn" in usage, false)
  assert.match(usage.error, /HTTP 401/u)
})

test("设备码登录：authorize 返回 GitHub URL 和代码说明", async () => {
  const mock = fetchMock({
    "https://api.freepi.ai/auth/github/device": () => json({
      session_id: "sess-1",
      user_code: "ABCD-1234",
      verification_uri: "https://github.com/login/device",
      verification_uri_complete: "https://github.com/login/device?user_code=ABCD-1234",
      expires_in: 900,
      interval: 5,
    }),
  })
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const deviceMethod = plugin.auth.methods.find((candidate) => candidate.label.includes("设备码"))
  const flow = await deviceMethod.authorize()

  assert.equal(flow.url, "https://github.com/login/device?user_code=ABCD-1234")
  assert.equal(flow.opened, false)
  assert.match(flow.instructions, /ABCD-1234/u)
  assert.equal(typeof flow.callback, "function")
})

test("粘贴 token 登录：callback 验证后返回 success", async () => {
  const mock = fetchMock()
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const method = plugin.auth.methods.find((candidate) => candidate.label.includes("粘贴"))
  const flow = await method.authorize({ token: TOKEN })

  assert.equal(flow.opened, true)
  const result = await flow.callback()
  assert.equal(result.type, "success")
  assert.equal(result.accountId, "999AAAXXX")
  assert.equal(result.access, TOKEN)
})

test("provider.models 无登录时只返回免费模型（不列 premium_only）", async () => {
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: fetchMock().fetchImpl })
  const models = await plugin.provider.models(undefined, {})
  assert.equal(Object.keys(models).length, 9)
  assert.equal(models["deepseek-v4.1-flash-1214"].free, true)
  assert.equal(models["deepseek-v4.1-flash-1214"].api.id, "deepseek-v4.1-flash")
  assert.equal("tag" in models["deepseek-v4.1-flash-1214"], false)
  assert.equal("access" in models["deepseek-v4.1-flash-1214"], false)
  assert.deepEqual(models["deepseek-v4.1-flash-1214"].limit, { context: 1_000_000, output: 393216 })
  assert.equal(models["gpt-oss-20b"].tag, "131K")
  assert.deepEqual(models["gpt-oss-20b"].limit, { context: 131072, output: 117964 })
  assert.equal(models["ling-3.0-flash"].tag, "262K")
  assert.equal("limit" in models.particle, false, "particle 未核实上下文，不写 limit")
  assert.equal("tag" in models.particle, false)
  assert.equal("kimi-k3.1-pro" in models, false)
})

test("provider.models 有登录时使用 /client-version 的动态目录并按账号权限筛选", async () => {
  const mock = fetchMock({
    "https://api.freepi.ai/client-version": () => json({
      min: "0.6.21",
      latest: "0.6.22",
      models: [
        { id: "deepseek-v4.1-flash", display_name: "DeepSeek V4.1 Flash", free: true, access: "free_unlimited" },
        { id: "hy4-flash", display_name: "Hy4 Flash", free: false, access: "free", usage_x: "0.2" },
        { id: "kimi-k3.1-pro", display_name: "Kimi K3.1 Pro", free: false, access: "premium_only", usage_x: "15" },
        { id: "gemini-4-argon", display_name: "Gemini 4 Argon", unavailable: true },
      ],
    }),
    "https://api.freepi.ai/me": () => json({
      user_id: "uuid-mount",
      handle: "999AAAXXX",
      tier: "new",
      allowance_credits: 4000,
      remaining_credits_today: 4000,
      premium_credits: 0,
    }),
  })
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const models = await plugin.provider.models(undefined, { auth: { access: TOKEN, uid: "uuid-mount" } })

  assert.deepEqual(Object.keys(models), ["deepseek-v4.1-flash-1214", "hy4-flash"])
  assert.equal(models["deepseek-v4.1-flash-1214"].free, true)
  assert.equal(models["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214")
  assert.equal(models["deepseek-v4.1-flash-1214"].api.id, "deepseek-v4.1-flash")
  assert.equal("tag" in models["deepseek-v4.1-flash-1214"], false)
  assert.deepEqual(models["deepseek-v4.1-flash-1214"].limit, { context: 1_000_000, output: 393216 })
  assert.equal("kimi-k3.1-pro" in models, false)
})

test("provider.models 对带 premium credits 的账号列出 premium_only 模型", async () => {
  const mock = fetchMock({
    "https://api.freepi.ai/client-version": () => json({
      min: "0.6.28",
      latest: "0.6.36",
      models: [
        { id: "particle", display_name: "Particle-1", free: true, access: "free_unlimited" },
        { id: "hy4-flash", display_name: "Hy4 Flash", free: false, access: "free", usage_x: "0.2" },
        { id: "kimi-k3.1-pro", display_name: "Kimi K3.1 Pro", free: false, access: "premium_only", usage_x: "15" },
      ],
    }),
    "https://api.freepi.ai/me": () => json({
      user_id: "uuid-premium",
      handle: "999AAAXXX",
      tier: "established",
      allowance_credits: 15000,
      remaining_credits_today: 15000,
      premium_credits: 5000,
    }),
  })
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const models = await plugin.provider.models(undefined, { auth: { access: TOKEN, uid: "uuid-premium" } })
  assert.deepEqual(Object.keys(models), ["particle", "hy4-flash", "kimi-k3.1-pro"])
  assert.equal(models["kimi-k3.1-pro"].name, "Kimi K3.1 Pro")
  assert.equal("tag" in models["kimi-k3.1-pro"], false)
  assert.equal("access" in models["kimi-k3.1-pro"], false)
  assert.deepEqual(models["kimi-k3.1-pro"].limit, { context: 1_000_000, output: 693000 })
  assert.equal("limit" in models.particle, false)
})

test("provider.models 额度与 bonus 耗尽时隐藏 free 模型", async () => {
  const mock = fetchMock({
    "https://api.freepi.ai/client-version": () => json({
      min: "0.6.28",
      latest: "0.6.36",
      models: [
        { id: "particle", display_name: "Particle-1", free: true, access: "free_unlimited" },
        { id: "hy4-flash", display_name: "Hy4 Flash", free: false, access: "free", usage_x: "0.2" },
        { id: "kimi-k3.1-pro", display_name: "Kimi K3.1 Pro", free: false, access: "premium_only", usage_x: "15" },
      ],
    }),
    "https://api.freepi.ai/me": () => json({
      user_id: "uuid-empty",
      handle: "999AAAXXX",
      tier: "new",
      allowance_credits: 4000,
      remaining_credits_today: 0,
      bonus_credits: 0,
      premium_credits: 0,
    }),
  })
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const models = await plugin.provider.models(undefined, { auth: { access: TOKEN, uid: "uuid-empty" } })
  assert.deepEqual(Object.keys(models), ["particle"])
  assert.equal("hy4-flash" in models, false)
})

test("provider.models 过滤结果为空时回退原目录（剥离 access）", async () => {
  const mock = fetchMock({
    "https://api.freepi.ai/client-version": () => json({
      min: "0.6.28",
      latest: "0.6.36",
      models: [
        { id: "hy4-flash", display_name: "Hy4 Flash", free: false, access: "free", usage_x: "0.2" },
        { id: "kimi-k3.1-pro", display_name: "Kimi K3.1 Pro", free: false, access: "premium_only", usage_x: "15" },
      ],
    }),
    "https://api.freepi.ai/me": () => json({
      user_id: "uuid-empty2",
      handle: "999AAAXXX",
      tier: "new",
      allowance_credits: 4000,
      remaining_credits_today: 0,
      bonus_credits: 0,
      premium_credits: 0,
    }),
  })
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: mock.fetchImpl })
  const models = await plugin.provider.models(undefined, { auth: { access: TOKEN, uid: "uuid-empty2" } })
  assert.deepEqual(Object.keys(models), ["hy4-flash", "kimi-k3.1-pro"])
  for (const model of Object.values(models)) assert.equal("access" in model, false)
})
