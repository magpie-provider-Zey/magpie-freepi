// Per-account outbound pacing gate shared by ads and chat in one plugin instance.
// Keeps a minimum spacing plus small jitter between request starts for the same account
// so ad requests and chat never burst the upstream concurrently.

export const DEFAULT_MIN_INTERVAL_MS = 60
export const DEFAULT_JITTER_MS = 60

export function createPacingGate({
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  jitterMs = DEFAULT_JITTER_MS,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
} = {}) {
  const chains = new Map()
  const lastStart = new Map()

  function delayFor(key) {
    const last = lastStart.get(key)
    if (last === undefined) return 0
    const jitter = jitterMs > 0 ? Math.floor(Math.min(Math.max(random(), 0), 1) * jitterMs) : 0
    const target = Math.max(0, minIntervalMs) + Math.max(0, jitter)
    return Math.max(0, target - Math.max(0, now() - last))
  }

  /** Serialize the start of one outbound request for `key`. */
  async function acquire(key) {
    const previous = chains.get(key) ?? Promise.resolve()
    let release
    const current = new Promise((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => current)
    chains.set(key, tail)
    try {
      await previous
      const wait = delayFor(key)
      if (wait > 0) await sleep(wait)
      lastStart.set(key, now())
    } finally {
      release()
      if (chains.get(key) === tail) chains.delete(key)
    }
  }

  function reset() {
    chains.clear()
    lastStart.clear()
  }

  function snapshot() {
    return { minIntervalMs, jitterMs, keys: [...lastStart.keys()] }
  }

  return { acquire, reset, snapshot }
}
