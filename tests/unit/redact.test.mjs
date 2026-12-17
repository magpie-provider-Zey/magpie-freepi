import test from "node:test"
import assert from "node:assert/strict"

import { redactHeaders, redactText } from "../../src/redact.mjs"
import { errorResponse } from "../../src/errors.mjs"

test("redactText masks bearer tokens, JWT and token fields", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1dWlkLTEyMzQ1Njc4OTAifQ.signaturevalue123456"
  const cases = [
    ["Authorization: Bearer abcdef123456", "Authorization: Bearer [REDACTED]"],
    [`JWT ${jwt} end`, "JWT [REDACTED] end"],
    ['{"access_token":"tok_verysecret","refresh_token":"rt_verysecret"}', '{"access_token":"[REDACTED]","refresh_token":"[REDACTED]"}'],
    ["accessToken=abc123 refreshToken=def456 token=ghi789", "accessToken=[REDACTED] refreshToken=[REDACTED] token=[REDACTED]"],
    ["https://x/y?token=abc123&x=1", "https://x/y?token=[REDACTED]&x=1"],
    ["key-1234567890abcdef and cpk-1234567890abcdef", "[REDACTED] and [REDACTED]"],
  ]
  for (const [input, expected] of cases) {
    assert.equal(redactText(input), expected, input)
  }
  assert.equal(redactText(undefined), "")
  assert.equal(redactText(123), "123")
  assert.equal(redactText("plain text token 太短"), "plain text token 太短")
})

test("redactHeaders masks sensitive header names for object, Headers and array inputs", () => {
  const out = redactHeaders({
    Authorization: "Bearer abcdef123",
    "X-Api-Key": "k123",
    Cookie: "a=b",
    "User-Agent": "magpie-freepi/0.1.11",
    "X-Other": "Bearer abcdef123",
  })
  assert.equal(out.Authorization, "[REDACTED]")
  assert.equal(out["X-Api-Key"], "[REDACTED]")
  assert.equal(out.Cookie, "[REDACTED]")
  assert.equal(out["User-Agent"], "magpie-freepi/0.1.11")
  assert.equal(out["X-Other"], "Bearer [REDACTED]")

  const h = new Headers({ authorization: "Bearer abcdef123", "x-plain": "ok" })
  assert.deepEqual(redactHeaders(h), { authorization: "[REDACTED]", "x-plain": "ok" })
  assert.deepEqual(redactHeaders([["Cookie", "x"], ["Accept", "*/*"]]), { Cookie: "[REDACTED]", Accept: "*/*" })
  assert.deepEqual(redactHeaders(), {})
})

test("errorResponse redacts secrets in message", async () => {
  const res = errorResponse(503, "upstream_unavailable", "连接失败：Bearer supersecret123456 token=abc123")
  const body = await res.json()
  assert.equal(body.error.message.includes("supersecret123456"), false)
  assert.equal(body.error.message.includes("abc123"), false)
  assert.match(body.error.message, /\[REDACTED\]/u)
})
