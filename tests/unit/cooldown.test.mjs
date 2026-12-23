import test from "node:test"
import assert from "node:assert/strict"

import {
  DEFAULT_COOLDOWN_402_MS,
  DEFAULT_COOLDOWN_403_MS,
  DEFAULT_COOLDOWN_429_MS,
  DEFAULT_COOLDOWN_API_KEY_MS,
  DEFAULT_SESSION_RESET_INTERVAL_MS,
  MAX_COOLDOWN_MS,
  createCooldownGate,
  createSessionResetLimiter,
  refillRemainingMs,
  retryAfterMsOf,
} from "../../src/cooldown.mjs"

function headersOf(values) {
  return new Headers(values)
}

test("retryAfterMsOf parses seconds and HTTP dates", () => {
  assert.equal(retryAfterMsOf(headersOf({ "retry-after": "30" })), 30_000)
  assert.equal(retryAfterMsOf(headersOf({ "retry-after": "1.5" })), 1_500)
  assert.equal(retryAfterMsOf(headersOf({ "retry-after": "soon" })), 0)
  assert.equal(retryAfterMsOf(headersOf({})), 0)
  const now = () => Date.parse("2026-12-17T00:00:00Z")
  assert.equal(retryAfterMsOf(headersOf({ "retry-after": "Thu, 17 Dec 2026 00:01:00 GMT" }), now), 60_000)
  assert.equal(retryAfterMsOf(headersOf({ "retry-after": "Thu, 17 Dec 2026 00:00:00 GMT" }), now), 0)
})

test("402 cools the account for the default duration and expires with the clock", () => {
  let clock = 1_000_000
  const gate = createCooldownGate({ now: () => clock })
  const remaining = gate.noteFailure("tok", 402, headersOf({}), { code: "insufficient_credits" })
  assert.equal(remaining, DEFAULT_COOLDOWN_402_MS)
  assert.equal(gate.remaining("tok"), DEFAULT_COOLDOWN_402_MS)
  assert.equal(gate.remaining("other"), 0)
  clock += DEFAULT_COOLDOWN_402_MS
  assert.equal(gate.remaining("tok"), 0)

  gate.noteFailure("tok2", 402, headersOf({}))
  gate.noteSuccess("tok2")
  assert.equal(gate.remaining("tok2"), 0)
})

test("403 cools generic risk blocks but not model/ads/consent codes", () => {
  let clock = 5_000
  const gate = createCooldownGate({ now: () => clock })
  assert.equal(gate.noteFailure("a", 403, headersOf({}), { code: "forbidden" }), DEFAULT_COOLDOWN_403_MS)
  for (const code of ["model_requires_credits", "premium_allowance", "reward_required", "ads_required", "consent_required"]) {
    assert.equal(gate.noteFailure("b", 403, headersOf({}), { code }), 0, code)
    assert.equal(gate.remaining("b"), 0, code)
  }
  clock += DEFAULT_COOLDOWN_403_MS
  assert.equal(gate.remaining("a"), 0)
})

test("403 api_key_required cools for the dedicated longer window", () => {
  let clock = 10_000
  const gate = createCooldownGate({ now: () => clock, cooldownApiKeyMs: 123_456 })
  assert.equal(gate.noteFailure("k", 403, headersOf({}), { code: "api_key_required" }), 123_456)
  assert.equal(gate.remaining("k"), 123_456)
  assert.equal(DEFAULT_COOLDOWN_API_KEY_MS, 60_000)
  clock += 123_456
  assert.equal(gate.remaining("k"), 0)
})

test("429 uses Retry-After with min/max clamp, default when missing", () => {
  let clock = 0
  const gate = createCooldownGate({ now: () => clock })
  assert.equal(gate.noteFailure("r1", 429, headersOf({ "retry-after": "5" })), 5_000)
  assert.equal(gate.noteFailure("r2", 429, headersOf({})), DEFAULT_COOLDOWN_429_MS)
  assert.equal(gate.noteFailure("r3", 429, headersOf({ "retry-after": "99999" })), MAX_COOLDOWN_MS)
  assert.equal(gate.noteFailure("r4", 429, headersOf({ "retry-after": "0.1" })), 1_000, "clamped to min 1s")

  assert.equal(gate.noteFailure("", 429, headersOf({ "retry-after": "5" })), 0)
  gate.reset()
  assert.equal(gate.remaining("r1"), 0)
})

test("other statuses and missing key never cool", () => {
  const gate = createCooldownGate()
  assert.equal(gate.noteFailure("x", 500, headersOf({})), 0)
  assert.equal(gate.noteFailure("x", 404, headersOf({})), 0)
  assert.equal(gate.noteFailure("", 402, headersOf({})), 0)
  assert.equal(gate.remaining(""), 0)
})

test("402 cooling uses refill_at when known, falls back to 5 minutes when unknown, clamp to maxCooldownMs", () => {
  const base = Date.parse("2026-12-23T12:00:00Z")
  let clock = base
  const gate = createCooldownGate({ now: () => clock })
  const in2min = new Date(base + 2 * 60_000).toISOString()
  assert.equal(gate.noteFailure("known", 402, headersOf({}), { refillAt: in2min }), 2 * 60_000)
  assert.equal(gate.remaining("known"), 2 * 60_000)

  assert.equal(gate.noteFailure("unknown", 402, headersOf({})), DEFAULT_COOLDOWN_402_MS)
  assert.equal(gate.remaining("unknown"), DEFAULT_COOLDOWN_402_MS)
  assert.equal(gate.noteFailure("bad", 402, headersOf({}), { refillAt: "not a date" }), DEFAULT_COOLDOWN_402_MS)
  assert.equal(gate.noteFailure("empty", 402, headersOf({}), { refillAt: "" }), DEFAULT_COOLDOWN_402_MS)

  // Expired refill_at (already past) falls back to the default, not MIN_COOLDOWN_MS.
  const past = new Date(base - 60_000).toISOString()
  assert.equal(refillRemainingMs(past, () => clock), 0)
  assert.equal(gate.noteFailure("expired", 402, headersOf({}), { refillAt: past }), DEFAULT_COOLDOWN_402_MS)
  assert.equal(gate.remaining("expired"), DEFAULT_COOLDOWN_402_MS)

  // refill_at beyond maxCooldownMs is clamped to the ceiling.
  const far = new Date(base + 3 * 60 * 60_000).toISOString()
  assert.equal(gate.noteFailure("far", 402, headersOf({}), { refillAt: far }), MAX_COOLDOWN_MS)
  assert.equal(gate.remaining("far"), MAX_COOLDOWN_MS)

  // refill_at sooner than MIN_COOLDOWN_MS is lifted to the floor.
  const soon = new Date(base + 200).toISOString()
  assert.equal(refillRemainingMs(soon, () => clock), 200)
  assert.equal(gate.noteFailure("soon", 402, headersOf({}), { refillAt: soon }), 1_000)

  // Numeric epoch (seconds and milliseconds) also parses.
  assert.equal(refillRemainingMs(Math.floor((base + 90_000) / 1000), () => clock), 90_000)
  assert.equal(refillRemainingMs(base + 90_000, () => clock), 90_000)

  // 429 stays rate-limit short cooling: no refill_at used.
  assert.equal(gate.noteFailure("rl", 429, headersOf({ "retry-after": "5" }), { refillAt: far }), 5_000)
})

test("createSessionResetLimiter allows one reset per account per interval", () => {
  let clock = 100_000
  const limiter = createSessionResetLimiter({ now: () => clock })
  assert.equal(DEFAULT_SESSION_RESET_INTERVAL_MS, 60_000)
  assert.equal(limiter.take(""), false)
  assert.equal(limiter.take("a"), true)
  assert.equal(limiter.take("a"), false, "second reset inside the interval is refused")
  assert.equal(limiter.take("b"), true, "other accounts are independent")
  clock += 60_000
  assert.equal(limiter.take("a"), true, "allowed again after the interval")
  limiter.reset()
  assert.equal(limiter.take("a"), true)
})
