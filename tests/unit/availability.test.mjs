import test from "node:test"
import assert from "node:assert/strict"

import {
  AVAILABILITY_TAGS,
  accountStateOfUsage,
  annotateModels,
  availabilityOf,
} from "../../src/availability.mjs"
import { modelsForProvider } from "../../src/provider.mjs"

test("accountStateOfUsage derives tier and remaining credits from usage output", () => {
  assert.deepEqual(
    accountStateOfUsage({ plan: "young", windows: [{ name: "今日额度", amount: 50, limit: 100 }] }),
    { tier: "young", remaining: 50, known: true },
  )
  assert.deepEqual(
    accountStateOfUsage({ plan: "pro", windows: [{ name: "今日额度", balance: 7 }] }),
    { tier: "pro", remaining: 7, known: true },
  )
  assert.deepEqual(
    accountStateOfUsage({ windows: [{ name: "今日额度", used: 25, limit: 100 }] }),
    { tier: "", remaining: 75, known: true },
  )
  assert.deepEqual(accountStateOfUsage({ error: "HTTP 503", windows: [] }), { tier: "", remaining: undefined, known: false })
  assert.deepEqual(accountStateOfUsage(undefined), { tier: "", remaining: undefined, known: false })
})

test("availabilityOf labels free, credit, exhausted and premium models", () => {
  const free = availabilityOf({ free: true, rate: undefined }, {})
  assert.equal(free.tag, AVAILABILITY_TAGS.free)
  assert.equal(free.group, 0)
  assert.equal(free.usable, true)

  const paidUsable = availabilityOf({ free: false, rate: "x0.3" }, { tier: "young", remaining: 50 })
  assert.equal(paidUsable.tag, "可用 · 扣积分 x0.3")
  assert.equal(paidUsable.group, 1)
  assert.equal(paidUsable.usable, true)

  const paidUnknown = availabilityOf({ free: false, rate: "x0.3" }, {})
  assert.equal(paidUnknown.tag, "需积分 x0.3")
  assert.equal(paidUnknown.usable, null)

  const paidExhausted = availabilityOf({ free: false, rate: "x0.3" }, { tier: "young", remaining: 0 })
  assert.equal(paidExhausted.tag, AVAILABILITY_TAGS.creditsExhausted)
  assert.equal(paidExhausted.group, 3)
  assert.equal(paidExhausted.usable, false)

  const premiumLocked = availabilityOf({ free: false, rate: "x15", premium: true }, { tier: "young", remaining: 50 })
  assert.equal(premiumLocked.tag, AVAILABILITY_TAGS.premiumLocked)
  assert.equal(premiumLocked.group, 3)
  assert.equal(premiumLocked.usable, false)

  const premiumOther = availabilityOf({ free: false, rate: "x15", premium: true }, { tier: "pro", remaining: 50 })
  assert.equal(premiumOther.tag, AVAILABILITY_TAGS.premium)
  assert.equal(premiumOther.group, 2)
  assert.equal(premiumOther.usable, true)
})

test("annotateModels adds tags, puts free first, sorts paid by rate, and does not mutate source", () => {
  const source = {
    premium: { id: "premium", free: false, premium: true, rate: "x15" },
    expensive: { id: "expensive", free: false, rate: "x5.9" },
    freeB: { id: "freeB", free: true },
    cheap: { id: "cheap", free: false, rate: "x0.3" },
    freeA: { id: "freeA", free: true },
  }
  const out = annotateModels(source, { tier: "young", remaining: 50 })
  assert.deepEqual(Object.keys(out), ["freeB", "freeA", "cheap", "expensive", "premium"])
  assert.equal(out.freeA.tag, AVAILABILITY_TAGS.free)
  assert.equal(out.cheap.tag, "可用 · 扣积分 x0.3")
  assert.equal(out.expensive.tag, "可用 · 扣积分 x5.9")
  assert.equal(out.premium.tag, AVAILABILITY_TAGS.premiumLocked)
  assert.equal("tag" in source.freeA, false, "source entries stay untouched")
})

test("annotateModels moves exhausted paid models below free models", () => {
  const source = {
    paid: { id: "paid", free: false, rate: "x1.6" },
    free: { id: "free", free: true },
  }
  const out = annotateModels(source, { tier: "young", remaining: 0 })
  assert.deepEqual(Object.keys(out), ["free", "paid"])
  assert.equal(out.paid.tag, AVAILABILITY_TAGS.creditsExhausted)
})

test("static catalog gets tags for every model and marks premium Kimi last", () => {
  const raw = modelsForProvider()
  assert.equal(raw["kimi-k3.1-pro"].premium, true)
  const models = annotateModels(raw, {})
  const keys = Object.keys(models)
  assert.equal(keys.length, 32)
  assert.deepEqual(keys.slice(0, 3), ["particle", "deepseek-v4.1-flash-1214", "glm-5.3-flash"])
  for (const [id, model] of Object.entries(models)) {
    assert.ok(model.tag, `${id} must have an availability tag`)
  }
  assert.equal(models["particle"].tag, AVAILABILITY_TAGS.free)
  assert.equal(models["deepseek-v4.1-flash-1214"].tag, AVAILABILITY_TAGS.free)
  assert.equal("premium" in models["kimi-k3.1-pro"], false)
  assert.equal(models["kimi-k3.1-pro"].tag, AVAILABILITY_TAGS.premium)
  assert.equal(keys.at(-1), "kimi-k3.1-pro")
})
