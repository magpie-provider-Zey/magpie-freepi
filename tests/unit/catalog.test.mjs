import test from "node:test"
import assert from "node:assert/strict"

import {
  API_MODEL_IDS,
  CLI_CONTEXT_WINDOW,
  CLIENT_VERSION,
  CLI_MAX_OUTPUT,
  MODEL_DEFS,
  MODEL_INPUTS,
  PUBLIC_MODEL_IDS,
  apiModelIdOf,
  modelsForConfig,
  modelsForProvider,
  publicModelIdOf,
  stripModelPrefix,
} from "../../src/provider.mjs"
import { catalogName, checkClientVersion, createCatalogReader, entryFromCatalog, modelsFromCatalog } from "../../src/catalog.mjs"

const FREE_IDS = ["deepseek-v4.1-flash-1214", "glm-5.3-flash", "particle"]

test("静态兜底表与 /client-version 的可用模型一致（2026-12-17 线上 32 条）", () => {
  const config = modelsForConfig()
  const provider = modelsForProvider()
  assert.equal(MODEL_DEFS.length, 32)
  assert.equal(Object.keys(config).length, MODEL_DEFS.length)
  assert.deepEqual(Object.keys(provider).sort(), Object.keys(config).sort())
  assert.equal(new Set(MODEL_DEFS.map((d) => d.id)).size, MODEL_DEFS.length, "id 不能重复")
  assert.equal("deepseek-v4-flash" in provider, false, "已下线的 deepseek-v4-flash 不能留在静态表")
})

test("free 只给官方 Free Unlimited 的 3 个，其余带 usage_x 倍率", () => {
  const models = modelsForProvider()
  for (const id of FREE_IDS) {
    assert.equal(models[id].free, true, `${id} 应免费`)
    assert.equal(models[id].rate, undefined, `${id} 不该有倍率`)
  }
  for (const [id, model] of Object.entries(models)) {
    if (FREE_IDS.includes(id)) continue
    assert.equal(model.free, false, `${id} 不该标免费`)
    assert.match(String(model.rate), /^x\d+(\.\d+)?$/u, `${id} 应有 usage_x 倍率`)
  }
})

test("上下文/输出/reasoning/工具按 CLI；输入模态按 MODEL_INPUTS", () => {
  for (const [id, model] of Object.entries(modelsForProvider())) {
    const inputs = MODEL_INPUTS[model.api.id] ?? ["text"]
    const attachment = inputs.some((inputModality) => inputModality !== "text")
    assert.equal(model.id, id)
    assert.equal(apiModelIdOf(id), model.api.id)
    assert.deepEqual(model.limit, { context: CLI_CONTEXT_WINDOW, output: CLI_MAX_OUTPUT }, id)
    assert.deepEqual(model.modalities.input, inputs, id)
    assert.equal(model.capabilities.input.image, inputs.includes("image"), id)
    assert.equal(model.capabilities.attachment, attachment, id)
    assert.equal(model.capabilities.reasoning, true, id)
    assert.equal(model.capabilities.toolcall, true, id)
    assert.equal(model.tool_call, true, id)
    assert.equal(model.toolcall, true, id)
    assert.deepEqual(model.cost, { input: 0, output: 0, cache: { read: 0, write: 0 } }, id)
  }
})

test("多模态只给实测/站点确认的 4 个模型", () => {
  const providerModels = modelsForProvider()
  assert.deepEqual(providerModels["deepseek-v4.1-flash-1214"].modalities.input, ["text", "image"])
  assert.deepEqual(providerModels["deepseek-v4.1-flash-1214"].api.id, "deepseek-v4.1-flash")
  assert.deepEqual(providerModels["glm-5.3-flash"].modalities.input, ["text", "image", "video"])
  assert.deepEqual(providerModels["kimi-k3.1-pro"].modalities.input, ["text", "image", "video"])
  assert.deepEqual(providerModels["mimo-v2.6-flash"].modalities.input, ["text", "image", "video"])
  for (const id of ["particle", "deepseek-v4-pro", "solar-pro-4", "uncensored-1.2"]) {
    assert.deepEqual(providerModels[id].modalities.input, ["text"], id)
    assert.equal(providerModels[id].capabilities.input.image, false, id)
  }
})

test("默认模型与倍率抽查（2026-12-17 线上目录）", () => {
  const providerModels = modelsForProvider()
  assert.equal(providerModels["particle"].default, true)
  assert.equal(providerModels["deepseek-v4.1-flash-1214"].default, undefined)
  assert.equal(providerModels["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214")
  assert.equal(providerModels["deepseek-v4.1-flash-1214"].api.id, "deepseek-v4.1-flash")
  assert.equal("deepseek-v4.1-flash" in providerModels, false, "raw id 不能作为公开模型键")
  assert.equal(providerModels["hy4-flash"].rate, "x0.2")
  assert.equal(providerModels["solar-pro-4"].rate, "x0.9")
  assert.equal(providerModels["mimo-v2.6-flash"].rate, "x0.6")
  assert.equal(providerModels["qwen3.5-35b-darkbloom"].rate, "x1.6")
  assert.equal(providerModels["deepseek-v4-pro"].rate, "x5.9")
  assert.equal(providerModels["kimi-k3.1-pro"].rate, "x15")
  assert.equal(providerModels["kimi-k3.1-pro"].name, "Kimi K3.1 Pro")
  assert.match(providerModels["abliterated-large-v2"].name, /Defense/u)
  assert.equal(providerModels["abliterated-large-v2"].rate, "x73")
  assert.equal(providerModels["deepseek-v4.1-flash-1017-ultrafast"].rate, "x2.2")
  assert.equal(providerModels["deepseek-v4.1-flash-1017-ultrafast"].name, "DeepSeek V4.1 Flash 1017 Ultrafast")
  assert.equal(providerModels["amazon-ergo-1.0"].rate, "x4.3")
  assert.equal(providerModels["amazon-ergo-1.0"].name, "Amazon Ergo 1.0")
  assert.equal(providerModels["glm-5.3-flash"].name, "GLM-5.3-Flash")
  assert.equal(providerModels["glm-5.4"].rate, "x9.2")
  assert.equal(providerModels["glm-5.4"].name, "GLM-5.4")
  assert.equal(providerModels["mimo-v2.6-flash"].name, "MiMo V2.6 Flash")
  assert.equal(providerModels["gpt-6.3-astra"].rate, "x51")
  assert.equal(providerModels["qwen4-35b-a3b"].rate, "x0.3")
  assert.equal(providerModels["ultra-ultra-fast-credits"].rate, "x2.6")
  assert.equal(providerModels["gemini-4-neon"].rate, "x19")
  assert.equal(providerModels["gemini-4-carbon"].rate, "x13")
  assert.equal(providerModels["gemini-4-hydrogen"].rate, "x9.6")
})

test("所有模型显示名都包含公开 id 的字母数字，避免 UI 露出 raw id", () => {
  const alnum = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/gu, "")
  for (const [id, model] of Object.entries(modelsForProvider())) {
    assert.ok(alnum(model.name).includes(alnum(id)), `${id} 的显示名 ${model.name} 必须包含 id`)
  }
})

test("目录条目：free/usage_x/section/note/unavailable 的映射", () => {
  const catalog = {
    models: [
      { id: "particle", name: "Particle · 🔥 Free Unlimited: limited time", display_name: "Particle", free: true, usage_x: null },
      { id: "deepseek-v4.1-flash-1017-ultrafast", display_name: "DeepSeek V4.1 Flash 600tps", free: false, usage_x: "1.6" },
      { id: "uncensored-1.2", display_name: "Uncensored 1.2", free: false, usage_x: "20", section: "defense", note: null },
      { id: "kimi-k3.1-pro", display_name: "Kimi K3.1 Pro", free: false, usage_x: "22", note: "premium credits" },
      { id: "gemini-4-argon", display_name: "Gemini 4 Argon", free: false, usage_x: null, unavailable: true },
    ],
  }
  const models = modelsFromCatalog(catalog, { defaultId: "particle" })
  assert.equal(Object.keys(models).length, 4, "unavailable 的不列")
  assert.equal(models.particle.free, true)
  assert.equal(models.particle.default, true)
  assert.equal(models["deepseek-v4.1-flash-1017-ultrafast"].name, "DeepSeek V4.1 Flash 1017 Ultrafast")
  assert.equal(models["deepseek-v4.1-flash-1017-ultrafast"].rate, "x1.6")
  assert.equal(models["uncensored-1.2"].name, "Uncensored 1.2 · Defense")
  assert.equal(models["kimi-k3.1-pro"].name, "Kimi K3.1 Pro")
  assert.equal(models["kimi-k3.1-pro"].rate, "x22")
  assert.equal(entryFromCatalog(null), null)

  const autoSelected = modelsFromCatalog(catalog)
  assert.equal(autoSelected.particle.default, true)
  assert.equal(autoSelected["uncensored-1.2"].default, undefined)
})

test("catalogName 清理官方 name 里的用量后缀", () => {
  assert.equal(
    catalogName({ display_name: "DeepSeek V4 Flash", name: "DeepSeek V4 Flash · 🔥 Free Unlimited: limited time", free: true }),
    "DeepSeek V4 Flash",
  )
  assert.equal(
    catalogName({ name: "Solar Pro 4 · ~0.6x usage" }),
    "Solar Pro 4",
  )
  assert.equal(
    catalogName({ display_name: "Kimi K3.1 Pro", note: "premium credits" }),
    "Kimi K3.1 Pro · premium credits",
  )
})

test("createCatalogReader：缓存、stale 回退、失败负缓存、并发合并", async () => {
  let calls = 0
  let fail = false
  const client = {
    async clientVersion() {
      calls += 1
      if (fail) throw new Error("network down")
      return {
        status: 200,
        data: { models: [{ id: "particle", display_name: "Particle", free: true }] },
      }
    },
  }
  let clock = 0
  const reader = createCatalogReader({ client, ttlMs: 1000, failureTtlMs: 1000, now: () => clock })
  const auth = { access: "tok" }

  const [firstRead, secondRead] = await Promise.all([reader.read(auth), reader.read(auth)])
  assert.equal(Object.keys(firstRead).length, 1)
  assert.equal(Object.keys(secondRead).length, 1)
  assert.equal(calls, 1, "并发只打一次上游")

  clock = 500
  await reader.read(auth)
  assert.equal(calls, 1, "TTL 内走缓存")

  clock = 2000
  fail = true
  const fallback = await reader.read(auth)
  assert.equal(Object.keys(fallback).length, 1, "失败回上次成功的表")
  await new Promise((resolve) => setTimeout(resolve, 0))
  const callsAfterFailure = calls

  clock = 2500
  const negative = await reader.read(auth)
  assert.equal(Object.keys(negative).length, 1)
  assert.equal(calls, callsAfterFailure, "失败 TTL 内不再请求 /client-version")

  const empty = createCatalogReader({ client, ttlMs: 1000, failureTtlMs: 1000, now: () => clock })
  assert.equal(await empty.read({ access: "other" }), null)
  const callsAfterEmptyFailure = calls
  assert.equal(await empty.read({ access: "other" }), null)
  assert.equal(calls, callsAfterEmptyFailure)

  // /client-version 的 min/latest 版本校验：落后时告警一次，不改请求头（CLIENT_VERSION 仍为 0.6.36）。
  const versionWarnings = []
  const versionClient = {
    async clientVersion() {
      return {
        status: 200,
        data: {
          min: "0.6.40",
          latest: "0.6.41",
          models: [{ id: "particle", display_name: "Particle-1", free: true }],
        },
      }
    },
  }
  const versionReader = createCatalogReader({ client: versionClient, logger: (message) => versionWarnings.push(message) })
  const versionModels = await versionReader.read({ access: "tok-version-lag" })
  assert.equal(Object.keys(versionModels).length, 1)
  assert.equal(versionWarnings.length, 1)
  assert.match(versionWarnings[0], /0\.6\.36/u)
  assert.match(versionWarnings[0], /0\.6\.40/u)
  assert.match(versionWarnings[0], /0\.6\.41/u)
  const versionStatus = versionReader.versionStatus()
  assert.equal(versionStatus.current, CLIENT_VERSION)
  assert.equal(versionStatus.current, "0.6.36", "请求头版本常量不能被 catalog 改掉")
  assert.equal(versionStatus.belowMin, true)
  assert.equal(versionStatus.behindLatest, true)
  assert.equal(versionStatus.lagging, true)

  const behindOnly = checkClientVersion({ min: "0.6.28", latest: "0.6.40" })
  assert.equal(behindOnly.belowMin, false)
  assert.equal(behindOnly.behindLatest, true)
  assert.equal(behindOnly.lagging, true)

  const okWarnings = []
  const okReader = createCatalogReader({
    client: {
      async clientVersion() {
        return {
          status: 200,
          data: {
            min: "0.6.28",
            latest: "0.6.36",
            models: [{ id: "particle", display_name: "Particle-1", free: true }],
          },
        }
      },
    },
    logger: (message) => okWarnings.push(message),
  })
  await okReader.read({ access: "tok-version-ok" })
  assert.equal(okWarnings.length, 0)
  assert.equal(okReader.versionStatus().lagging, false)
  assert.equal(okReader.versionStatus().belowMin, false)
  assert.equal(okReader.versionStatus().behindLatest, false)
})

test("stripModelPrefix 去掉 magpie 的 provider 前缀；公开 id 与 raw id 双向映射", () => {
  assert.equal(stripModelPrefix("freepi/deepseek-v4.1-flash"), "deepseek-v4.1-flash")
  assert.equal(stripModelPrefix("deepseek-v4.1-flash"), "deepseek-v4.1-flash")
  assert.equal(stripModelPrefix("  freepi/particle  "), "particle")
  assert.equal(stripModelPrefix(""), "")
  assert.equal(PUBLIC_MODEL_IDS["deepseek-v4.1-flash"].id, "deepseek-v4.1-flash-1214")
  assert.equal(API_MODEL_IDS["deepseek-v4.1-flash-1214"], "deepseek-v4.1-flash")
  assert.equal(publicModelIdOf("deepseek-v4.1-flash"), "deepseek-v4.1-flash-1214")
  assert.equal(publicModelIdOf("freepi/deepseek-v4.1-flash"), "deepseek-v4.1-flash-1214")
  assert.equal(publicModelIdOf("deepseek-v4.1-flash-1214"), "deepseek-v4.1-flash-1214")
  assert.equal(apiModelIdOf("deepseek-v4.1-flash-1214"), "deepseek-v4.1-flash")
  assert.equal(apiModelIdOf("freepi/deepseek-v4.1-flash-1214"), "deepseek-v4.1-flash")
  assert.equal(publicModelIdOf("glm-5.3-flash"), "glm-5.3-flash")
  assert.equal(apiModelIdOf("glm-5.3-flash"), "glm-5.3-flash")
})
