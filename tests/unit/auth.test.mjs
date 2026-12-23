import test from "node:test"
import assert from "node:assert/strict"

import {
  completeLogin,
  expiresAt,
  handleOf,
  jwtPayload,
  newSessionId,
  normalizeToken,
  resetSessionIds,
  rotateSessionId,
  sessionIdOf,
  startDeviceFlow,
  tokenOf,
  uidOf,
} from "../../src/auth.mjs"
import { makeToken } from "../fixtures/helpers.mjs"

const TOKEN = makeToken({ sub: "225b3da0-718e-4c8b-8c6f-7bb276db403b", iat: 1_760_000_000, exp: 1_767_760_000 })

test("tokenOf 同时认 oauth 的 access 与 api 的 key", () => {
  assert.equal(tokenOf({ access: " a " }), "a")
  assert.equal(tokenOf({ key: "k" }), "k")
  assert.equal(tokenOf({}), "")
  assert.equal(tokenOf(null), "")
})

test("normalizeToken 去掉 Bearer 前缀", () => {
  assert.equal(normalizeToken("Bearer abc"), "abc")
  assert.equal(normalizeToken("  abc  "), "abc")
})

test("jwtPayload / expiresAt 读 sub 与 exp", () => {
  assert.equal(jwtPayload(TOKEN)?.sub, "225b3da0-718e-4c8b-8c6f-7bb276db403b")
  assert.equal(expiresAt(TOKEN), 1_767_760_000_000)
  assert.equal(jwtPayload("not-a-jwt"), null)
  assert.equal(expiresAt(""), 0)
})

test("uidOf 优先 auth.uid，其次 JWT sub", () => {
  assert.equal(uidOf({ uid: "meta" }, TOKEN), "meta")
  assert.equal(uidOf({}, TOKEN), "225b3da0-718e-4c8b-8c6f-7bb276db403b")
})

test("handleOf 只取 handle；UUID 不会混进 accountId", () => {
  assert.equal(handleOf({ handle: "999AAAXXX", user_id: "225b3da0-718e-4c8b-8c6f-7bb276db403b" }), "999AAAXXX")
  assert.equal(handleOf({ user_id: "225b3da0-718e-4c8b-8c6f-7bb276db403b" }), "")
})

test("sessionIdOf 每个进程给账号一个随机 uuid 会话 id、同一账号复用、不暴露 uid", () => {
  resetSessionIds()
  try {
    const a = sessionIdOf({ access: TOKEN })
    assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
    assert.equal(a, sessionIdOf({ access: TOKEN }))
    assert.ok(!a.startsWith("magpie-"))
    assert.ok(!a.includes("225b3da0718e"))
    assert.ok(!a.includes(TOKEN))
    const other = sessionIdOf({ access: "another-token-value" })
    assert.notEqual(other, a)

    const rotated = rotateSessionId({ access: TOKEN })
    assert.notEqual(rotated, a)
    assert.equal(sessionIdOf({ access: TOKEN }), rotated)
  } finally {
    resetSessionIds()
  }
})

test("newSessionId 是带当前毫秒时间戳的 uuidv7", () => {
  const at = 1_800_000_000_000
  const sid = newSessionId(at)
  assert.match(sid, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
  assert.equal(parseInt(sid.replace(/-/gu, "").slice(0, 12), 16), at)
  assert.notEqual(newSessionId(at), newSessionId(at))
})

test("completeLogin 用 handle 当名字，UUID 只进 uid", async () => {
  const client = {
    async me() {
      return {
        status: 200,
        data: {
        user_id: "225b3da0-718e-4c8b-8c6f-7bb276db403b",
        handle: "999AAAXXX",
        tier: "young",
        allowance_credits: 15_000,
        remaining_credits_today: 14_989,
        },
      }
    },
  }
  let launched = 0
  const adKeeper = {
    kick() {
      launched += 1
    },
  }

  const result = await completeLogin(TOKEN, { client, adKeeper })
  assert.equal(result.type, "success")
  assert.equal(result.access, TOKEN)
  assert.equal(result.refresh, "")
  assert.equal(result.accountId, "999AAAXXX")
  assert.equal(result.uid, "225b3da0-718e-4c8b-8c6f-7bb276db403b")
  assert.equal(result.expires, 1_767_760_000_000)
  assert.equal(result.metadata.tier, "young")
  assert.equal(launched, 1)
})

test("completeLogin 对 401 抛 sessionExpired，对网络错误抛 upstreamUnavailable", async () => {
  await assert.rejects(
    () => completeLogin(TOKEN, { client: { me: async () => ({ status: 401, data: { code: "unauthorized" } }) } }),
    (error) => error.code === "session_expired" && error.status === 401,
  )
  await assert.rejects(
    () => completeLogin(TOKEN, { client: { me: async () => { throw new Error("ECONNRESET") } } }),
    (error) => error.code === "upstream_unavailable" && error.status === 503,
  )
})

test("completeLogin network error redacts token-like text", async () => {
  await assert.rejects(
    () => completeLogin(TOKEN, {
      client: {
        async me() {
          throw new Error("Bearer supersecret123456 refused")
        },
      },
    }),
    (error) => error.code === "upstream_unavailable" && !error.message.includes("supersecret123456") && /\[REDACTED\]/u.test(error.message),
  )
})

test("设备码：pending 两次后拿到 token", async () => {
  let polls = 0
  const client = {
    async deviceStart() {
      return { status: 200, data: {
        session_id: "sess-1",
        user_code: "259F-5565",
        verification_uri: "https://github.com/login/device",
        verification_uri_complete: "https://github.com/login/device?user_code=259F-5565",
        interval: 5,
        expires_in: 900,
      } }
    },
    async deviceToken(sessionId) {
      assert.equal(sessionId, "sess-1")
      polls += 1
      return polls < 3
        ? { status: 404, data: { code: "authorization_pending" } }
        : { status: 200, data: { token: "tok-1" } }
    },
  }

  const flow = await startDeviceFlow({ client })
  assert.equal(flow.userCode, "259F-5565")
  assert.equal(flow.verificationUriComplete, "https://github.com/login/device?user_code=259F-5565")

  const waits = []
  const token = await flow.waitForToken({
    sleepImpl: async (ms) => {
      waits.push(ms)
    },
  })
  assert.equal(token, "tok-1")
  assert.deepEqual(waits, [5_000, 5_000, 5_000])
})

test("设备码：access_denied 立刻失败，不再空转到过期", async () => {
  const client = {
    async deviceStart() {
      return { status: 200, data: { session_id: "s", user_code: "C", interval: 5, expires_in: 900 } }
    },
    async deviceToken() {
      return { status: 400, data: { code: "access_denied" } }
    },
  }
  const flow = await startDeviceFlow({ client })
  await assert.rejects(
    () => flow.waitForToken({ sleepImpl: async () => {} }),
    (error) => error.code === "sign_in_required",
  )
})

function deviceFlowWith(responses, { interval = 5, expires_in = 900 } = {}) {
  let index = 0
  const client = {
    async deviceStart() {
      return { status: 200, data: { session_id: "sess-1", user_code: "C", interval, expires_in } }
    },
    async deviceToken() {
      assert.ok(index < responses.length, "deviceToken 调用次数超过预期")
      const next = responses[index]
      index += 1
      return typeof next === "function" ? next() : next
    },
  }
  return startDeviceFlow({ client })
}

function fakeClock(step) {
  let t = 0
  return {
    now: () => t,
    sleepImpl: async (ms) => {
      step(ms)
      t += ms
    },
  }
}

test("设备码：发起失败给出上游原文", async () => {
  const client = {
    async deviceStart() {
      return { status: 503, data: { message: "github unavailable" } }
    },
  }
  await assert.rejects(
    () => startDeviceFlow({ client }),
    (error) => error.message.includes("github unavailable"),
  )
})

test("设备码：HTTP 200 status pending 两次后拿到 token", async () => {
  const flow = await deviceFlowWith([
    { status: 200, data: { status: "pending" } },
    { status: 200, data: { status: "PENDING" } },
    { status: 200, data: { token: "tok-200" } },
  ])
  const waits = []
  const token = await flow.waitForToken({ sleepImpl: async (ms) => { waits.push(ms) } })
  assert.equal(token, "tok-200")
  assert.deepEqual(waits, [5_000, 5_000, 5_000])
})

test("设备码：retry_after 拉长等待且粘性不回落", async () => {
  const flow = await deviceFlowWith([
    { status: 200, data: { status: "pending", retry_after: 10 } },
    { status: 200, data: { status: "pending" } },
    { status: 200, data: { token: "tok-slow" } },
  ])
  const waits = []
  const token = await flow.waitForToken({ sleepImpl: async (ms) => { waits.push(ms) } })
  assert.equal(token, "tok-slow")
  assert.deepEqual(waits, [5_000, 10_000, 10_000])
})

test("设备码：retry_after 超过剩余期限时按期限截断，过期后不再多轮询一次", async () => {
  const flow = await deviceFlowWith(
    [
      { status: 200, data: { status: "pending", retry_after: 600 } },
      { status: 200, data: { token: "should-not-be-reached" } },
    ],
    { interval: 5, expires_in: 20 },
  )
  let t = 0
  const waits = []
  await assert.rejects(
    () => flow.waitForToken({ now: () => t, sleepImpl: async (ms) => { waits.push(ms); t += ms } }),
    (error) => error.code === "sign_in_required" && error.message.includes("设备码已过期"),
  )
  assert.deepEqual(waits, [5_000, 15_000], "第二次等待被截到剩余期限，不睡满 retry_after")
  assert.equal(t, 20_000, "时钟停在 deadline，不越过 expires_in")
})

test("设备码：一直 pending 到过期报 sign_in_required 且提示设备码已过期", async () => {
  const flow = await deviceFlowWith(
    Array.from({ length: 10 }, () => ({ status: 200, data: { status: "pending" } })),
    { interval: 5, expires_in: 10 },
  )
  const clock = fakeClock(() => {})
  await assert.rejects(
    () => flow.waitForToken({ now: clock.now, sleepImpl: clock.sleepImpl }),
    (error) => error.code === "sign_in_required"
      && error.status === 401
      && error.message.includes("设备码已过期"),
  )
})

test("设备码：200 空对象两次后拿到 token；连续两次 data:null 报 upstream_error", async () => {
  const okFlow = await deviceFlowWith([
    { status: 200, data: {} },
    { status: 200, data: {} },
    { status: 200, data: { token: "tok-empty" } },
  ])
  assert.equal(await okFlow.waitForToken({ sleepImpl: async () => {} }), "tok-empty")

  const badFlow = await deviceFlowWith([
    { status: 200, data: null },
    { status: 200, data: null },
  ])
  await assert.rejects(
    () => badFlow.waitForToken({ sleepImpl: async () => {} }),
    (error) => error.code === "upstream_error" && error.status === 502,
  )
})

test("设备码：200 空正文之间夹一次可识别响应会清零异常计数", async () => {
  const flow = await deviceFlowWith([
    { status: 200, data: null },
    { status: 200, data: { status: "pending" } },
    { status: 200, data: null },
    { status: 200, data: { token: "tok-reset" } },
  ])
  assert.equal(await flow.waitForToken({ sleepImpl: async () => {} }), "tok-reset")
})

test("设备码：200 的 code/error 为 authorization_pending 也继续", async () => {
  const byCode = await deviceFlowWith([
    { status: 200, data: { code: "authorization_pending" } },
    { status: 200, data: { code: "authorization_pending" } },
    { status: 200, data: { token: "tok-code" } },
  ])
  assert.equal(await byCode.waitForToken({ sleepImpl: async () => {} }), "tok-code")

  const byError = await deviceFlowWith([
    { status: 200, data: { error: "authorization_pending" } },
    { status: 200, data: { token: "tok-error" } },
  ])
  assert.equal(await byError.waitForToken({ sleepImpl: async () => {} }), "tok-error")
})

test("设备码：502 的 expired_token / access_denied 立即失败", async () => {
  for (const terminal of ["expired_token", "access_denied"]) {
    const flow = await deviceFlowWith([
      { status: 502, data: { code: "upstream_error", message: terminal } },
    ])
    await assert.rejects(
      () => flow.waitForToken({ sleepImpl: async () => {} }),
      (error) => error.code === "sign_in_required"
        && error.status === 401
        && error.message.includes(terminal),
    )
  }
})

test("设备码：403 consent_required 立即失败并带上游 message", async () => {
  const flow = await deviceFlowWith([
    { status: 403, data: { code: "consent_required", message: "consent version 4 not accepted" } },
  ])
  await assert.rejects(
    () => flow.waitForToken({ sleepImpl: async () => {} }),
    (error) => error.code === "sign_in_required"
      && error.status === 401
      && error.message.includes("consent_required")
      && error.message.includes("consent version 4 not accepted"),
  )
})

test("设备码：200 的 consent_required 立即失败", async () => {
  const flow = await deviceFlowWith([
    { status: 200, data: { status: "consent_required" } },
  ])
  await assert.rejects(
    () => flow.waitForToken({ sleepImpl: async () => {} }),
    (error) => error.code === "sign_in_required" && error.message.includes("需要同意"),
  )
})

test("设备码：429 account_ceiling 立即失败并带上游 message", async () => {
  const flow = await deviceFlowWith([
    { status: 429, data: { code: "account_ceiling", message: "too many accounts today" } },
  ])
  await assert.rejects(
    () => flow.waitForToken({ sleepImpl: async () => {} }),
    (error) => error.code === "rate_limited"
      && error.status === 429
      && error.message.includes("too many accounts today"),
  )
})

test("设备码：非 200 slow_down 仍加 5 秒", async () => {
  const flow = await deviceFlowWith([
    { status: 400, data: { code: "slow_down" } },
    { status: 200, data: { token: "tok-slowdown" } },
  ])
  const waits = []
  const token = await flow.waitForToken({ sleepImpl: async (ms) => { waits.push(ms) } })
  assert.equal(token, "tok-slowdown")
  assert.deepEqual(waits, [5_000, 10_000])
})

test("设备码：非 200 连续 6 次 5xx 报 503，中途 200 会清零", async () => {
  const failing = await deviceFlowWith(Array.from({ length: 6 }, () => ({ status: 500, data: { message: "boom" } })))
  await assert.rejects(
    () => failing.waitForToken({ sleepImpl: async () => {} }),
    (error) => error.code === "upstream_unavailable" && error.status === 503,
  )

  const responses = [
    ...Array.from({ length: 5 }, () => ({ status: 500, data: {} })),
    { status: 200, data: { status: "pending" } },
    ...Array.from({ length: 5 }, () => ({ status: 502, data: {} })),
    { status: 200, data: { token: "tok-after-5xx" } },
  ]
  const recovering = await deviceFlowWith(responses)
  assert.equal(await recovering.waitForToken({ sleepImpl: async () => {} }), "tok-after-5xx")
})
