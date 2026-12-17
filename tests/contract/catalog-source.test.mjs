import test from "node:test"
import assert from "node:assert/strict"

import * as pluginModule from "../../index.mjs"
import {
  MODEL_DEFS,
  modelsForConfig,
} from "../../src/provider.mjs"
import {
  catalogName,
  createCatalogReader,
  createCatalogStore,
  entryFromCatalog,
  modelsFromCatalog,
} from "../../src/catalog.mjs"
import { json, makeToken } from "../fixtures/helpers.mjs"

const TOKEN = makeToken({ sub: "uuid-src" })

test("modelsFromCatalog: default_model from catalog wins; missing/unavailable falls back to first main", () => {
  const catalog = {
    default_model: "kimi-k3.1-pro",
    models: [
      { id: "particle", display_name: "Particle-1", free: true },
      { id: "kimi-k3.1-pro", display_name: "Kimi K3.1 Pro", free: false, usage_x: "15", note: "premium credits" },
      { id: "gemini-4-argon", display_name: "Gemini 4 Argon", unavailable: true },
    ],
  }
  const models = modelsFromCatalog(catalog)
  assert.equal(models["kimi-k3.1-pro"].default, true)
  assert.equal(models.particle.default, undefined)

  const missing = modelsFromCatalog({ default_model: "not-there", models: catalog.models })
  assert.equal(missing.particle.default, true)
  assert.equal(missing["kimi-k3.1-pro"].default, undefined)

  const unavailable = modelsFromCatalog({ default_model: "gemini-4-argon", models: catalog.models })
  assert.equal(unavailable.particle.default, true)

  const explicit = modelsFromCatalog(catalog, { defaultId: "particle" })
  assert.equal(explicit.particle.default, true)
  assert.equal(explicit["kimi-k3.1-pro"].default, undefined)
})

test("cleanName strips leading decorative symbols and suffixes", () => {
  assert.equal(catalogName({ display_name: "✨ Qwen 4 35B A3B" }), "Qwen 4 35B A3B")
  assert.equal(catalogName({ display_name: "🔥 Foo Bar" }), "Foo Bar")
  assert.equal(
    catalogName({ name: "✨ Qwen 4 35B A3B · ~0.3x usage", display_name: "✨ Qwen 4 35B A3B" }),
    "Qwen 4 35B A3B",
  )
  assert.equal(
    catalogName({ display_name: "Particle · 🔥 Free Unlimited: limited time", name: "Particle" }),
    "Particle",
  )
  const staticModels = modelsForConfig()
  assert.equal(staticModels["qwen4-35b-a3b"].name, "Qwen 4 35B A3B")
  assert.equal(/^[\p{Extended_Pictographic}\p{So}\s]/u.test(staticModels["qwen4-35b-a3b"].name), false)
})

test("entryFromCatalog: catalog context/output wins; >=1M normalized, <1M keeps value + K tag, unknown omits limit", () => {
  const rich = entryFromCatalog({
    id: "deepseek-v4.1-flash",
    display_name: "DeepSeek V4.1 Flash 1214",
    free: true,
    context_window: 1048576,
    max_output_tokens: 393216,
    reasoning_efforts: ["low", "high"],
  })
  assert.deepEqual(rich.limit, { context: 1_000_000, output: 393216 })
  assert.equal("tag" in rich, false, ">=1M 不加上下文 tag")
  assert.equal(rich.id, "deepseek-v4.1-flash-1214")
  assert.equal(rich.api.id, "deepseek-v4.1-flash")
  assert.deepEqual(rich.capabilities.efforts, ["low", "high"])
  assert.deepEqual(rich.variants, {
    low: { reasoningEffort: "low" },
    high: { reasoningEffort: "high" },
  })

  const overMillion = entryFromCatalog({
    id: "gpt-6.2-astra",
    display_name: "GPT-6.2 Astra",
    free: false,
    usage_x: "51",
    context_length: 1050000,
    max_tokens: 128000,
  })
  assert.deepEqual(overMillion.limit, { context: 1_000_000, output: 128000 })
  assert.equal("tag" in overMillion, false)

  const overriddenSubMillion = entryFromCatalog({
    id: "solar-pro-4",
    display_name: "Solar Pro 4",
    free: false,
    usage_x: "0.9",
    context_window: 600000,
    max_output_tokens: 90000,
  })
  assert.deepEqual(overriddenSubMillion.limit, { context: 600000, output: 90000 }, "目录字段优先于静态实测表")
  assert.equal(overriddenSubMillion.tag, "600K")

  const maxInputSubMillion = entryFromCatalog({
    id: "solar-pro-4",
    display_name: "Solar Pro 4",
    free: false,
    usage_x: "0.9",
    max_input_tokens: 400000,
  })
  assert.deepEqual(maxInputSubMillion.limit, { context: 400000, output: 131072 }, "max_input_tokens 作为上下文来源，优先于静态表")
  assert.equal(maxInputSubMillion.tag, "400K")

  const maxInputMillion = entryFromCatalog({
    id: "particle",
    display_name: "Particle-1",
    free: true,
    max_input_tokens: 1048576,
  })
  assert.equal(maxInputMillion.limit.context, 1_000_000, "max_input_tokens >=1M 统一 1,000,000")
  assert.equal("tag" in maxInputMillion, false)

  const zeroFallthrough = entryFromCatalog({
    id: "solar-pro-4",
    display_name: "Solar Pro 4",
    free: false,
    usage_x: "0.9",
    context_window: 0,
    max_input_tokens: 300000,
  })
  assert.equal(zeroFallthrough.limit.context, 300000, "非正的 context_window 不应挡住 max_input_tokens")
  assert.equal(zeroFallthrough.tag, "300K")

  const windowWins = entryFromCatalog({
    id: "solar-pro-4",
    display_name: "Solar Pro 4",
    free: false,
    usage_x: "0.9",
    context_window: 500000,
    max_input_tokens: 300000,
  })
  assert.equal(windowWins.limit.context, 500000, "context_window 仍优先于 max_input_tokens")
  assert.equal(windowWins.tag, "500K")

  const staticSubMillion = entryFromCatalog({
    id: "ling-3.0-flash",
    display_name: "Ling 3.0 Flash",
    free: false,
    usage_x: "0.1",
  })
  assert.deepEqual(staticSubMillion.limit, { context: 262144, output: 32768 }, "目录没给时用静态实测表")
  assert.equal(staticSubMillion.tag, "262K")

  const merged = entryFromCatalog({
    id: "gpt-oss-20b",
    display_name: "GPT-OSS 20B",
    free: false,
    usage_x: "0.2",
    tag: "Old",
  })
  assert.deepEqual(merged.limit, { context: 131072, output: 117964 })
  assert.equal(merged.tag, "131K · Old")

  const millionTagged = entryFromCatalog({
    id: "hy4-flash",
    display_name: "Hy4 Flash",
    free: false,
    usage_x: "0.2",
    context_window: 1048576,
    tag: "Old",
  })
  assert.equal(millionTagged.limit.context, 1_000_000)
  assert.equal(millionTagged.tag, "Old", ">=1M 保留原 tag、不新增上下文 tag")

  const plain = entryFromCatalog({ id: "particle", display_name: "Particle-1", free: true })
  assert.equal("limit" in plain, false, "particle 未核实上下文/输出，不猜")
  assert.equal("tag" in plain, false)
  assert.deepEqual(plain.capabilities.efforts, [])
  assert.equal("variants" in plain, false)
  const premium = entryFromCatalog({ id: "kimi-k3.1-pro", display_name: "Kimi K3.1 Pro", free: false, usage_x: "22", note: "premium credits" })
  assert.equal(premium.access, "premium_only")
  assert.deepEqual(premium.limit, { context: 1_000_000, output: 693000 })
  assert.equal("tag" in premium, false)
  assert.equal(entryFromCatalog({ id: "hy4-flash", display_name: "Hy4 Flash", free: false, access: "free", usage_x: "0.2" }).access, "free")
  assert.equal(entryFromCatalog({ id: "x", unavailable: true }), null)
})

test("createCatalogStore + reader: successful live read updates shared snapshot; clear falls back to static", async () => {
  const store = createCatalogStore()
  assert.equal(Object.keys(store.current()).length, MODEL_DEFS.length)
  const reader = createCatalogReader({
    client: {
      async clientVersion() {
        return {
          status: 200,
          data: {
            default_model: "kimi-k3.1-pro",
            models: [
              { id: "particle", display_name: "Particle-1", free: true },
              { id: "kimi-k3.1-pro", display_name: "Kimi K3.1 Pro", free: false, usage_x: "15" },
            ],
          },
        }
      },
    },
    store,
  })
  const live = await reader.read({ access: "tok-store" })
  assert.deepEqual(Object.keys(live).sort(), ["kimi-k3.1-pro", "particle"])
  assert.deepEqual(Object.keys(store.current()).sort(), ["kimi-k3.1-pro", "particle"])
  assert.equal(store.current()["kimi-k3.1-pro"].default, true)
  store.clear()
  assert.equal(store.snapshot(), null)
  assert.equal(Object.keys(store.current()).length, MODEL_DEFS.length)
})

test("config and provider.models share the plugin instance catalog store", async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    const href = String(url)
    calls.push(href)
    if (href.endsWith("/client-version")) {
      return json({
        min: "0.6.28",
        latest: "0.6.36",
        default_model: "kimi-k3.1-pro",
        models: [
          { id: "deepseek-v4.1-flash", display_name: "DeepSeek V4.1 Flash 1214", free: true, access: "free_unlimited" },
          { id: "hy4-flash", display_name: "Hy4 Flash Live", free: false, access: "free", usage_x: "0.2" },
          { id: "kimi-k3.1-pro", display_name: "Kimi K3.1 Pro", free: false, access: "premium_only", usage_x: "15", note: "premium credits" },
          { id: "qwen4-35b-a3b", display_name: "✨ Qwen 4 35B A3B", free: false, access: "premium_only", usage_x: "0.3" },
          { id: "gemini-4-argon", display_name: "Gemini 4 Argon", unavailable: true },
        ],
      })
    }
    return json({ user_id: "uuid-src", handle: "999AAAXXX", tier: "established", premium_credits: 5000 }, 200)
  }
  const plugin = await pluginModule.FreePiPlugin({}, { fetch: fetchImpl })
  const cfgBefore = {}
  await plugin.config(cfgBefore)
  assert.equal(Object.keys(cfgBefore.provider.freepi.models).length, 9)

  const live = await plugin.provider.models(undefined, { auth: { access: TOKEN, uid: "uuid-src" } })
  assert.deepEqual(Object.keys(live).sort(), ["deepseek-v4.1-flash-1214", "hy4-flash", "kimi-k3.1-pro", "qwen4-35b-a3b"])
  assert.equal(live["deepseek-v4.1-flash-1214"].api.id, "deepseek-v4.1-flash")
  assert.deepEqual(live["deepseek-v4.1-flash-1214"].limit, { context: 1_000_000, output: 393216 })
  assert.equal("tag" in live["deepseek-v4.1-flash-1214"], false)
  assert.deepEqual(live["hy4-flash"].limit, { context: 1_000_000, output: 65536 })
  assert.equal("tag" in live["hy4-flash"], false)
  assert.equal(live["kimi-k3.1-pro"].default, true)
  assert.equal(live["qwen4-35b-a3b"].name, "Qwen 4 35B A3B")

  const cfgAfter = {}
  await plugin.config(cfgAfter)
  assert.deepEqual(Object.keys(cfgAfter.provider.freepi.models).sort(), ["deepseek-v4.1-flash-1214", "hy4-flash"])
  assert.equal(cfgAfter.provider.freepi.models["hy4-flash"].name, "Hy4 Flash Live")

  const loader = await plugin.auth.loader(async () => ({ access: TOKEN, uid: "uuid-src" }))
  const modelsRes = await loader.fetch("https://api.freepi.ai/v1/models", { method: "GET" })
  assert.equal(modelsRes.status, 200)
  const body = await modelsRes.json()
  assert.deepEqual(body.data.map((m) => m.id).sort(), ["deepseek-v4.1-flash-1214", "hy4-flash", "kimi-k3.1-pro", "qwen4-35b-a3b"])
})
