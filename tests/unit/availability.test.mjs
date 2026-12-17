import test from "node:test"
import assert from "node:assert/strict"

import {
  accessOf,
  filterModelsForAccount,
  hasPremiumAccess,
  isModelAvailable,
} from "../../src/availability.mjs"
import { modelsForProvider } from "../../src/provider.mjs"
import { buildAccount } from "../../src/usage.mjs"

test("buildAccount keeps only safe account permission fields", () => {
  const account = buildAccount({
    user_id: "uuid-1",
    handle: "999AAAXXX",
    tier: "new",
    allowance_credits: 4000,
    remaining_credits_today: 3500,
    bonus_credits: 200,
    premium_credits: 5000,
    premium_bought_credits: 4000,
    premium_gift_line: "ignored",
    credit_usd: 1.25,
    regular_wallet_credits: 300,
    subscription: { plan_id: "pro", plan_name: "Pro", period_end: "2027-01-01T00:00:00Z", has_portal: true },
    active_perks: [{ kind: "promo", models: ["gpt-6.3-astra"], ends_at: "2027-01-01T00:00:00Z" }],
  })
  assert.equal(account.known, true)
  assert.equal(account.tier, "new")
  assert.equal(account.remaining, 3500)
  assert.equal(account.allowance, 4000)
  assert.equal(account.bonusCredits, 200)
  assert.equal(account.premiumCredits, 5000)
  assert.equal(account.creditUsd, 1.25)
  assert.equal(account.regularWalletCredits, 300)
  assert.deepEqual(account.subscription, { planId: "pro", planName: "Pro", periodEnd: "2027-01-01T00:00:00Z" })
  assert.deepEqual(account.activePerks, [
    { kind: "promo", models: ["gpt-6.3-astra"], endsAt: "2027-01-01T00:00:00Z" },
  ])
  assert.equal("handle" in account, false)
  assert.equal("buy_url" in account, false)
  assert.deepEqual(buildAccount(undefined), { known: false })
})

test("accessOf uses catalog access, with conservative fallback", () => {
  assert.equal(accessOf({ access: "free_unlimited", free: true }), "free_unlimited")
  assert.equal(accessOf({ access: "free", free: false }), "free")
  assert.equal(accessOf({ access: "premium_only", free: false }), "premium_only")
  assert.equal(accessOf({ free: true }), "free_unlimited")
  assert.equal(accessOf({ free: false }), "premium_only")
})

test("premium_only is hidden without premium credits and shown with them", () => {
  const premium = { id: "gpt-6.3-astra", free: false, access: "premium_only" }
  assert.equal(isModelAvailable(premium, {}), false)
  assert.equal(isModelAvailable(premium, { premiumCredits: 0 }), false)
  assert.equal(isModelAvailable(premium, { premiumCredits: 5000 }), true)
  assert.equal(isModelAvailable(premium, { creditUsd: 0 }), false)
  assert.equal(isModelAvailable(premium, { creditUsd: 1.5 }), true)
  assert.equal(isModelAvailable(premium, { subscription: { planId: "pro" } }), true)
  assert.equal(isModelAvailable(premium, { premiumCredits: 0, subscription: { planId: "pro" } }), false)
  assert.equal(
    isModelAvailable(premium, {
      premiumCredits: 0,
      now: Date.parse("2026-12-18T00:00:00Z"),
      activePerks: [{ kind: "promo", models: ["gpt-6.3-astra"], endsAt: "2026-12-19T00:00:00Z" }],
    }),
    true,
  )
  assert.equal(
    isModelAvailable(premium, {
      premiumCredits: 0,
      now: Date.parse("2026-12-20T00:00:00Z"),
      activePerks: [{ kind: "promo", models: ["gpt-6.3-astra"], endsAt: "2026-12-19T00:00:00Z" }],
    }),
    false,
  )
  assert.equal(hasPremiumAccess({ premiumCredits: 0 }, premium), false)
})

test("filterModelsForAccount hides premium models for a free account and keeps order", () => {
  const source = {
    premium: { id: "premium", free: false, access: "premium_only", rate: "x15" },
    freeB: { id: "freeB", free: false, access: "free", rate: "x0.2" },
    unlimitedB: { id: "unlimitedB", free: true, access: "free_unlimited" },
    freeA: { id: "freeA", free: false, access: "free", rate: "x0.1" },
    unlimitedA: { id: "unlimitedA", free: true, access: "free_unlimited" },
  }
  const out = filterModelsForAccount(source, { premiumCredits: 0 })
  assert.deepEqual(Object.keys(out), ["unlimitedB", "unlimitedA", "freeB", "freeA"])
  assert.equal("access" in out.freeA, false)
  assert.equal("tag" in out.freeA, false)
  assert.equal("access" in source.freeA, true, "source entries stay untouched")
  assert.equal("premium" in out, false)
})

test("filterModelsForAccount includes premium models when account has premium credits", () => {
  const source = {
    premium: { id: "premium", free: false, access: "premium_only", rate: "x15" },
    free: { id: "free", free: false, access: "free", rate: "x0.2" },
    unlimited: { id: "unlimited", free: true, access: "free_unlimited" },
  }
  const out = filterModelsForAccount(source, { premiumCredits: 5000 })
  assert.deepEqual(Object.keys(out), ["unlimited", "free", "premium"])
  for (const model of Object.values(out)) {
    assert.equal("access" in model, false)
    assert.equal("tag" in model, false)
  }
})

test("static catalog: 32 raw models; free account sees 9; premium account sees 32", () => {
  const raw = modelsForProvider()
  assert.equal(Object.keys(raw).length, 32)
  assert.equal(raw["gpt-6.3-astra"].access, "premium_only")
  assert.equal(raw["kimi-k3.1-pro"].access, "premium_only")
  assert.equal(raw["hy4-flash"].access, "free")
  assert.equal(raw["particle"].access, "free_unlimited")

  const free = filterModelsForAccount(raw, {})
  const freeKeys = Object.keys(free)
  assert.equal(freeKeys.length, 9)
  assert.deepEqual(freeKeys.slice(0, 3), ["particle", "deepseek-v4.1-flash-1214", "glm-5.3-flash"])
  assert.equal("kimi-k3.1-pro" in free, false)
  assert.equal("gpt-6.3-astra" in free, false)
  assert.equal(free["hy4-flash"].access, undefined)
  for (const model of Object.values(free)) {
    assert.equal("tag" in model, false)
    assert.equal("access" in model, false)
  }

  const premium = filterModelsForAccount(raw, { premiumCredits: 5000 })
  assert.equal(Object.keys(premium).length, 32)
  assert.equal("gpt-6.3-astra" in premium, true)
  assert.equal("kimi-k3.1-pro" in premium, true)
  assert.equal(Object.keys(premium).at(-1), "uncensored-1.2")
})
