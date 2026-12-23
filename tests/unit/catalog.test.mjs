import test from "node:test"
import assert from "node:assert/strict"

import {
  API_MODEL_IDS,
  CLIENT_VERSION,
  CONTEXT_NORMALIZED_LIMIT,
  MAX_CLIENT_VERSION,
  MODEL_DEFS,
  MODEL_INPUTS,
  MODEL_LIMITS,
  MODEL_TAG_MAX_LENGTH,
  PUBLIC_MODEL_IDS,
  activeClientVersion,
  adoptClientVersion,
  apiModelIdOf,
  compareClientVersions,
  mergeModelTag,
  modelEntry,
  modelsForConfig,
  modelsForProvider,
  publicModelIdOf,
  resetClientVersion,
  stripModelPrefix,
  usableClientVersion,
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

test("上下文/输出：>=1M 统一 1,000,000 且无 tag；<1M 保留真实值并带 K tag；未核实不写 limit", () => {
  const MILLION_IDS = [
    "deepseek-v4.1-flash-1214",
    "glm-5.3-flash",
    "amazon-ergo-1.0",
    "deepseek-v4-pro",
    "gemini-4-carbon",
    "gemini-4-hydrogen",
    "gemini-4-neon",
    "glm-5.4",
    "gpt-6.2-astra",
    "gpt-6.3-astra",
    "hy4-flash",
    "inkling-2-mini",
    "kimi-k3.1-pro",
    "ling-3.1-flash",
    "mimo-v2.6-flash",
    "qwen3.7-flash",
    "qwen4-35b-a3b",
  ]
  const SUB_MILLION = {
    "gpt-oss-20b": { context: 131_072, output: 117_964, tag: "131K" },
    "ling-3.0-flash": { context: 262_144, output: 32_768, tag: "262K" },
    "solar-pro-4": { context: 524_288, output: 131_072, tag: "524K" },
  }
  const UNKNOWN_IDS = [
    "particle",
    "abliterated-large-flash",
    "abliterated-large-v2",
    "deepseek-v4.1-flash-1017-ultrafast",
    "deepseek-v4.1-flash-abliterated",
    "gemma-4-uncensored",
    "glm-4.7-flash-heretic",
    "qwen3.5-35b-darkbloom",
    "qwen3.6-plus-uncensored",
    "solar-mini-4",
    "ultra-ultra-fast-credits",
    "uncensored-1.2",
  ]
  const models = modelsForProvider()
  assert.equal(MILLION_IDS.length + Object.keys(SUB_MILLION).length + UNKNOWN_IDS.length, MODEL_DEFS.length)
  assert.equal(Object.keys(MODEL_LIMITS).length, 20)

  for (const id of MILLION_IDS) {
    const model = models[id]
    assert.equal(model.limit.context, CONTEXT_NORMALIZED_LIMIT, id)
    assert.equal(model.limit.context, 1_000_000, id)
    assert.equal(model.limit.output, MODEL_LIMITS[model.api.id].output, id)
    assert.equal("tag" in model, false, `${id} 满 1M 不加上下文 tag`)
  }
  for (const [id, expected] of Object.entries(SUB_MILLION)) {
    const model = models[id]
    assert.deepEqual(model.limit, { context: expected.context, output: expected.output }, id)
    assert.equal(model.tag, expected.tag, id)
    assert.ok(model.tag.length <= MODEL_TAG_MAX_LENGTH, id)
  }
  for (const id of UNKNOWN_IDS) {
    const model = models[id]
    assert.equal("limit" in model, false, `${id} 未核实不应写 limit`)
    assert.equal("tag" in model, false, `${id} 未核实不应带上下文 tag`)
  }
})

test("modelEntry：1M 归一、K 值 tag 与已有 tag 合并（<=16 字）", () => {
  const million = modelEntry({ id: "x-million", name: "X Million", context: 1_048_576, output: 393_216 })
  assert.deepEqual(million.limit, { context: 1_000_000, output: 393_216 })
  assert.equal("tag" in million, false)
  const overMillion = modelEntry({ id: "x-1050k", name: "X 1050K", context: 1_050_000, output: 128_000 })
  assert.equal(overMillion.limit.context, 1_000_000)
  assert.equal("tag" in overMillion, false)
  const exactMillion = modelEntry({ id: "x-1m", name: "X 1M", context: 1_000_000 })
  assert.deepEqual(exactMillion.limit, { context: 1_000_000 })
  assert.equal("tag" in exactMillion, false)

  for (const [context, tag] of [[131_072, "131K"], [262_144, "262K"], [524_288, "524K"], [259_000, "259K"], [400_000, "400K"], [116_000, "116K"], [40_000, "40K"]]) {
    const entry = modelEntry({ id: `x-${context}`, name: `X ${context}`, context, output: 16_384 })
    assert.deepEqual(entry.limit, { context, output: 16_384 })
    assert.equal(entry.tag, tag)
    assert.ok(entry.tag.length <= MODEL_TAG_MAX_LENGTH)
  }

  const merged = modelEntry({ id: "x-merge", name: "X Merge", context: 131_072, tag: "Free" })
  assert.equal(merged.tag, "131K · Free")
  const longMerge = modelEntry({ id: "x-long", name: "X Long", context: 131_072, tag: "超长标签一二三四五六七八九十" })
  assert.ok(longMerge.tag.length <= MODEL_TAG_MAX_LENGTH, longMerge.tag)
  assert.ok(longMerge.tag.startsWith("131K · "))
  assert.equal(mergeModelTag("131K", "Free"), "131K · Free")
  assert.equal(mergeModelTag("131K", "131K"), "131K")
  assert.equal(mergeModelTag("", "Free"), "Free")
  assert.equal(mergeModelTag("131K", ""), "131K")

  // 无上下文 tag 时原 tag 也限制到 16 字，且不拆代理对。
  const longPlain = mergeModelTag("", "超长标签一二三四五六七八九十甲乙丙")
  assert.equal(longPlain.length <= MODEL_TAG_MAX_LENGTH, true, longPlain)
  assert.equal(longPlain, "超长标签一二三四五六七八九十甲乙丙…".slice(0, 15) + "…")
  assert.equal(mergeModelTag("", "Free"), "Free", "16 字以内的原 tag 原样保留")
  const sixteen = "1234567890123456"
  assert.equal(mergeModelTag("", sixteen), sixteen)
  assert.equal(mergeModelTag("", `${sixteen}7`), `${sixteen.slice(0, 15)}…`)
  const emojiPlain = mergeModelTag("", "abcdefghijklmno😀xyz")
  assert.equal(emojiPlain.length <= MODEL_TAG_MAX_LENGTH, true, emojiPlain)
  assert.equal(emojiPlain, "abcdefghijklmno…", "第 16 位是代理对时整对丢弃，不产生孤立代理")
  assert.equal(/[\uD800-\uDFFF]/u.test(emojiPlain.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/gu, "")), false)
  const emojiEntry = modelEntry({ id: "x-emoji", name: "X Emoji", tag: "abcdefghijklmno😀xyz" })
  assert.equal(emojiEntry.tag, "abcdefghijklmno…")
  assert.equal("limit" in emojiEntry, false)

  // 合并截断也不拆代理对，总长 <= 16。
  const emojiMerge = mergeModelTag("131K", "ab😀😀😀😀😀😀😀😀")
  assert.equal(emojiMerge.length <= MODEL_TAG_MAX_LENGTH, true, emojiMerge)
  assert.equal(emojiMerge, "131K · ab😀😀😀…")
  assert.equal([...emojiMerge].every((char) => !/[\uD800-\uDFFF]/u.test(char)), true)
  assert.equal(mergeModelTag("131K", "abcdefghijkl"), "131K · abcdefgh…", "截断后总长恰好 16 位")

  const millionTagged = modelEntry({ id: "x-m-tagged", name: "X M Tagged", context: 1_048_576, tag: "Free" })
  assert.equal(millionTagged.tag, "Free", ">=1M 不新加上下文 tag，原 tag 保留")
  const unknown = modelEntry({ id: "x-unknown", name: "X Unknown" })
  assert.equal("limit" in unknown, false)
  assert.equal("tag" in unknown, false)
  const unknownTagged = modelEntry({ id: "x-unknown-tag", name: "X Unknown Tag", tag: "Free" })
  assert.equal(unknownTagged.tag, "Free")
  assert.equal("limit" in unknownTagged, false)
})

test("reasoning/工具/模态/cost 保持既有规则", () => {
  for (const [id, model] of Object.entries(modelsForProvider())) {
    const inputs = MODEL_INPUTS[model.api.id] ?? ["text"]
    const attachment = inputs.some((inputModality) => inputModality !== "text")
    assert.equal(model.id, id)
    assert.equal(apiModelIdOf(id), model.api.id)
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

  // /client-version 的 min/latest 版本校准：latest 在 0.6 系列上限内被采用为 x-client-version，不再告警。
  resetClientVersion()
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
  assert.equal(versionWarnings.length, 0, "latest 被采用后不再告警")
  assert.equal(activeClientVersion(), "0.6.41")
  const versionStatus = versionReader.versionStatus()
  assert.equal(versionStatus.current, "0.6.41")
  assert.equal(versionStatus.staticCurrent, CLIENT_VERSION)
  assert.equal(versionStatus.belowMin, false)
  assert.equal(versionStatus.behindLatest, false)
  assert.equal(versionStatus.lagging, false)

  // latest 超出上限：不采用，回落静态 CLIENT_VERSION 并告警一次。
  resetClientVersion()
  const cappedWarnings = []
  const cappedReader = createCatalogReader({
    client: {
      async clientVersion() {
        return {
          status: 200,
          data: {
            min: "0.6.28",
            latest: "0.6.100",
            models: [{ id: "particle", display_name: "Particle-1", free: true }],
          },
        }
      },
    },
    logger: (message) => cappedWarnings.push(message),
  })
  await cappedReader.read({ access: "tok-version-capped" })
  assert.equal(cappedWarnings.length, 1)
  assert.equal(activeClientVersion(), CLIENT_VERSION)
  assert.equal(cappedReader.versionStatus().current, CLIENT_VERSION)
  assert.equal(cappedReader.versionStatus().lagging, true)
  assert.match(cappedWarnings[0], /0\.6\.100/u)

  // latest 缺失 / 非版本号：回落静态值，min 落后时告警。
  resetClientVersion()
  const minOnlyWarnings = []
  const minOnlyReader = createCatalogReader({
    client: {
      async clientVersion() {
        return {
          status: 200,
          data: { min: "0.6.40", models: [{ id: "particle", display_name: "Particle-1", free: true }] },
        }
      },
    },
    logger: (message) => minOnlyWarnings.push(message),
  })
  await minOnlyReader.read({ access: "tok-version-min" })
  assert.equal(minOnlyWarnings.length, 1)
  assert.equal(activeClientVersion(), CLIENT_VERSION)
  assert.equal(minOnlyReader.versionStatus().belowMin, true)

  // 拉取失败：保留静态 CLIENT_VERSION。
  resetClientVersion()
  const failingReader = createCatalogReader({
    client: {
      async clientVersion() {
        throw new Error("network down")
      },
    },
  })
  await failingReader.read({ access: "tok-version-fail" })
  assert.equal(activeClientVersion(), CLIENT_VERSION)
  assert.equal(failingReader.versionStatus(), null)

  const behindOnly = checkClientVersion({ min: "0.6.28", latest: "0.6.40" })
  assert.equal(behindOnly.belowMin, false)
  assert.equal(behindOnly.behindLatest, true)
  assert.equal(behindOnly.lagging, true)
  assert.equal(behindOnly.current, CLIENT_VERSION)

  resetClientVersion()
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

test("usableClientVersion / adoptClientVersion：同 0.6 系列上限内单调采用，其余回落静态值", () => {
  resetClientVersion()
  assert.equal(MAX_CLIENT_VERSION, "0.6.99")
  assert.equal(compareClientVersions("0.6.36", "0.6.41"), -1)
  assert.equal(compareClientVersions("0.6.41", "0.6.41"), 0)
  assert.equal(compareClientVersions("0.6.41", "0.6.40"), 1)
  assert.equal(compareClientVersions("bad", "0.6.41"), null)

  assert.equal(usableClientVersion("0.6.41"), "0.6.41")
  assert.equal(usableClientVersion(" 0.6.36 "), "0.6.36")
  assert.equal(usableClientVersion("0.6.35"), "", "不能低于静态值")
  assert.equal(usableClientVersion("0.6.100"), "", "超出上限")
  assert.equal(usableClientVersion("0.7.0"), "", "跨系列")
  assert.equal(usableClientVersion("0.6"), "", "不是三段版本号")
  assert.equal(usableClientVersion("0.6.41-beta"), "")
  assert.equal(usableClientVersion(""), "")
  assert.equal(usableClientVersion(null), "")

  assert.equal(adoptClientVersion("0.6.41"), "0.6.41")
  assert.equal(activeClientVersion(), "0.6.41")
  assert.equal(adoptClientVersion("0.6.38"), "0.6.41", "不回退到旧 latest")
  assert.equal(adoptClientVersion("0.6.100"), "0.6.41", "超上限不变")
  assert.equal(adoptClientVersion("bad"), "0.6.41")
  assert.equal(resetClientVersion(), CLIENT_VERSION)
  assert.equal(activeClientVersion(), CLIENT_VERSION)
  assert.equal(adoptClientVersion(undefined), CLIENT_VERSION)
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
