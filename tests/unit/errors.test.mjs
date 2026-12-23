import test from "node:test"
import assert from "node:assert/strict"

import {
  HINT_TEXTS,
  asApiError,
  classifyUpstream,
  errorResponse,
  upstreamTextOf,
} from "../../src/errors.mjs"
import { CLIENT_VERSION } from "../../src/provider.mjs"

test("classifyUpstream: 403 variants, 404, 426/upgrade, 429, 5xx, 400, 402, 401", () => {
  assert.equal(classifyUpstream(403, { code: "ads_required" }).kind, "ads_required")
  assert.match(classifyUpstream(403, { code: "ads_required" }).hint, /广告保活/u)
  assert.equal(classifyUpstream(403, { code: "consent_required" }).kind, "consent_required")
  assert.equal(classifyUpstream(403, { code: "model_requires_credits" }).kind, "credits_required")
  assert.equal(classifyUpstream(403, { code: "premium_allowance" }).kind, "credits_required")
  assert.equal(classifyUpstream(403, { code: "reward_required" }).kind, "credits_required")
  const generic403 = classifyUpstream(403, { message: "forbidden" }, "forbidden")
  assert.equal(generic403.kind, "forbidden")
  assert.match(generic403.hint, /403/u)
  const ownership = classifyUpstream(
    403,
    { message: "This conversation belongs to another free-pi account. Sharing or rotating accounts isn't allowed; use one account per person." },
    "",
  )
  assert.equal(ownership.kind, "conversation_ownership")
  assert.match(ownership.hint, /原账号/u)

  const notFound = classifyUpstream(404, { message: "model not found" }, "")
  assert.equal(notFound.kind, "model_unavailable")
  assert.match(notFound.hint, /模型/u)

  const upgrade = classifyUpstream(426, { code: "upgrade_required" }, "")
  assert.equal(upgrade.kind, "upgrade_required")
  assert.ok(upgrade.hint.includes(CLIENT_VERSION))
  const unofficial = classifyUpstream(426, {
    code: "upgrade_required",
    message: "You are using an unofficial Freepi client, which is not supported.",
  }, "")
  assert.equal(unofficial.kind, "unofficial_client")
  assert.match(unofficial.hint, /会话 id/u)
  assert.equal(HINT_TEXTS.unofficial_client.includes(CLIENT_VERSION), false, "不把 unofficial 当成版本过旧")
  const upgrade503 = classifyUpstream(503, { code: "upgrade_required", message: "your free-pi-cli 0.6.23 is below the required minimum (0.6.28)" }, "")
  assert.equal(upgrade503.kind, "upgrade_required")
  assert.match(upgrade503.hint, /版本/u)

  const limited = classifyUpstream(429, { code: "concurrent", message: "one request at a time" }, "")
  assert.equal(limited.kind, "rate_limited")
  assert.match(limited.hint, /Retry-After/u)

  const server = classifyUpstream(500, { error: { message: "upstream exploded" } }, "")
  assert.equal(server.kind, "upstream_error")
  assert.match(server.hint, /5xx|上游/u)

  assert.equal(classifyUpstream(400, { error: { code: "bad_request" } }, "").kind, "bad_request")
  assert.equal(classifyUpstream(402, { code: "insufficient_credits" }).kind, "insufficient_credits")
  assert.equal(classifyUpstream(401, { code: "unauthorized" }).kind, "auth_expired")
  assert.equal(classifyUpstream(409, { code: "concurrent_session" }).kind, "concurrent_session")
  assert.equal(classifyUpstream(418, {}, "").kind, "")
})

test("classifyUpstream: every hint is non-empty Chinese for the required statuses", () => {
  for (const status of [402, 403, 404, 409, 426, 429, 500, 502, 503]) {
    const info = classifyUpstream(status, {}, "")
    assert.equal(typeof info.hint, "string", String(status))
    assert.ok(info.hint.length > 0, String(status))
    assert.match(info.hint, /[一-鿿]/u, String(status))
  }
  assert.match(HINT_TEXTS.rate_limited, /Retry-After/u)
  assert.match(HINT_TEXTS.upstream_error, /换账号/u)
})

test("asApiError timeout keeps 504 code and redacts message; upstreamTextOf redacts", () => {
  const timeout = asApiError(Object.assign(new Error("Bearer secret123456 timed out"), { name: "TimeoutError" }))
  assert.equal(timeout.status, 504)
  assert.equal(timeout.code, "upstream_timeout")
  assert.equal(timeout.message.includes("secret123456"), false)
  assert.match(timeout.message, /上游等待超时/u)

  const internal = asApiError(new Error("token=abc123 broke"))
  assert.equal(internal.status, 502)
  assert.equal(internal.message.includes("abc123"), false)

  assert.equal(upstreamTextOf({ text: "Bearer abcdef123456" }).includes("abcdef123456"), false)
})

test("errorResponse builds OpenAI error envelope with redaction", async () => {
  const res = errorResponse(418, "teapot", "short Bearer abcdef123456", { "x-extra": "1" })
  assert.equal(res.status, 418)
  assert.equal(res.headers.get("x-extra"), "1")
  const body = await res.json()
  assert.equal(body.error.code, "teapot")
  assert.equal(body.error.status, 418)
  assert.equal(body.error.message.includes("abcdef123456"), false)
})
