import test from "node:test"
import assert from "node:assert/strict"

import { createPacingGate } from "../../src/pacing.mjs"

test("pacing gate: same key serializes and waits min interval + jitter", async () => {
  let clock = 0
  const sleeps = []
  const gate = createPacingGate({
    minIntervalMs: 100,
    jitterMs: 60,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms)
      clock += ms
    },
    random: () => 0.5,
  })

  const order = []
  const first = gate.acquire("a").then(() => order.push("first"))
  const second = gate.acquire("a").then(() => order.push("second"))
  await Promise.all([first, second])
  assert.deepEqual(order, ["first", "second"])
  assert.equal(sleeps.length, 1)
  assert.equal(sleeps[0], 100 + 30, "jitter = floor(0.5 * (60 + 1)) = 30")
})

test("pacing gate: different keys do not wait on each other", async () => {
  let clock = 0
  const sleeps = []
  const gate = createPacingGate({
    minIntervalMs: 100,
    jitterMs: 0,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms)
      clock += ms
    },
  })
  await Promise.all([gate.acquire("a"), gate.acquire("b")])
  assert.deepEqual(sleeps, [])
  await gate.acquire("a")
  assert.deepEqual(sleeps, [100])
})

test("pacing gate: no delay when clock already advanced past interval; reset clears state", async () => {
  let clock = 0
  const sleeps = []
  const gate = createPacingGate({
    minIntervalMs: 50,
    jitterMs: 0,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms)
      clock += ms
    },
  })
  await gate.acquire("k")
  clock += 100
  await gate.acquire("k")
  assert.deepEqual(sleeps, [])
  gate.reset()
  clock = 0
  await gate.acquire("k")
  assert.deepEqual(sleeps, [])
  assert.deepEqual(gate.snapshot().keys, ["k"])
})

test("pacing gate: random bounds keep wait within [min, min + jitter]", async () => {
  for (const r of [0, 1]) {
    let clock = 0
    const sleeps = []
    const gate = createPacingGate({
      minIntervalMs: 20,
      jitterMs: 10,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms)
        clock += ms
      },
      random: () => r,
    })
    await gate.acquire("k")
    await gate.acquire("k")
    assert.equal(sleeps.length, 1)
    assert.ok(sleeps[0] >= 20 && sleeps[0] <= 30, `${r} -> ${sleeps[0]}`)
  }
})
