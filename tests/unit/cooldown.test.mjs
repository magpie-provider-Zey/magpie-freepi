import test from "node:test"
import assert from "node:assert/strict"

import {
  DEFAULT_COOLDOWN_402_MS,
  DEFAULT_COOLDOWN_403_MS,
  DEFAULT_COOLDOWN_429_MS,
  DEFAULT_COOLDOWN_API_KEY_MS,
  MAX_COOLDOWN_MS,
  createCooldownGate,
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
