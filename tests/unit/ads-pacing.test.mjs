import test from "node:test"
import assert from "node:assert/strict"

import { createAdKeeper } from "../../src/ads.mjs"
import { makeToken } from "../fixtures/helpers.mjs"

const AUTH = { access: makeToken({ sub: "225b3da0-3333-4c8b-8c6f-7bb276db403b" }) }

function keeperWith(client, overrides = {}) {
  return createAdKeeper({
    client,
    fetchImpl: async () => new Response("ok"),
    now: () => 1_000_000,
    sleepImpl: async () => {},
    random: () => 0,
    ...overrides,
  })
}

test("ad keeper: waitForIdle resolves after banner work finishes and is true with no work", async () => {
  let calls = 0
  const client = {
    async adsNext() {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 5))
      return { status: 200, data: { ad_id: "ad-1", click_token: "ct-1" } }
    },
    async adsImpression() {
      return { status: 200, data: { ok: true } }
    },
  }
  const keeper = keeperWith(client)
  assert.equal(await keeper.waitForIdle(AUTH), true)
  await keeper.noteUserTurn(AUTH)
  assert.equal(await keeper.waitForIdle(AUTH, { timeoutMs: 1000 }), true)
  assert.equal(calls, 1)
  assert.equal(keeper.statusFor(AUTH).ok, true)
})

test("ad keeper: waitForIdle returns false when ad work exceeds timeout", async () => {
  const client = {
    adsNext() {
      return new Promise(() => {})
    },
    async adsImpression() {
      return { status: 200, data: { ok: true } }
    },
  }
  const keeper = keeperWith(client)
  keeper.kick(AUTH)
  assert.equal(await keeper.waitForIdle(AUTH, { timeoutMs: 20 }), false)
})

test("ad keeper: same-account ad flows are serialized and never overlap", async () => {
  let active = 0
  let maxActive = 0
  const client = {
    async adsNext(token, session, slot) {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 2))
      active -= 1
      return { status: 200, data: { ad_id: `ad-${slot}`, click_token: "ct" } }
    },
    async adsImpression() {
      return { status: 200, data: { ok: true } }
    },
  }
  const keeper = keeperWith(client)
  for (let i = 0; i < 5; i += 1) await keeper.noteUserTurn(AUTH)
  await keeper.waitForIdle(AUTH, { timeoutMs: 1000 })
  assert.equal(maxActive, 1, "only one ad request may be in flight per account")
  const rec = keeper.accounts.get(AUTH.access)
  assert.equal(Boolean(rec.banner.running || rec.inline.running), false)
})

test("ad keeper: errors are redacted before storing or logging", async () => {
  const logged = []
  const client = {
    async adsNext() {
      throw new Error("Bearer supersecret123456 failed")
    },
    async adsImpression() {
      return { status: 200, data: { ok: true } }
    },
  }
  const keeper = keeperWith(client, { logger: (line) => logged.push(line) })
  await keeper.force(AUTH)
  const error = keeper.statusFor(AUTH).error
  assert.match(error, /\[REDACTED\]/u)
  assert.equal(error.includes("supersecret123456"), false)
})

test("ad keeper: pacing gate is shared and exposed", async () => {
  const client = {
    async adsNext() {
      return { status: 200, data: { ad_id: "a", click_token: "c" } }
    },
    async adsImpression() {
      return { status: 200, data: { ok: true } }
    },
  }
  const sleeps = []
  const keeper = keeperWith(client, {
    minIntervalMs: 50,
    jitterMs: 0,
    sleepImpl: async (ms) => {
      sleeps.push(ms)
    },
  })
  await keeper.force(AUTH)
  await keeper.force(AUTH)
  assert.equal(typeof keeper.pacing?.acquire, "function")
  assert.equal(sleeps.length, 1, "second ad flow waits for the pacing interval")
  assert.equal(sleeps[0], 50)
})
