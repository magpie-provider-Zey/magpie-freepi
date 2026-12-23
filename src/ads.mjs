import { rotateSessionId, sessionIdOf, tokenOf } from "./auth.mjs"
import { newTurnId } from "./ids.mjs"
import { createPacingGate } from "./pacing.mjs"
import { redactText } from "./redact.mjs"

const IMP_TIMEOUT_MS = 3_000
const INLINE_EVERY = 5
const LAUNCH_AD_MAX_AGE_MS = 60 * 60_000
const TURN_DEDUPE_MS = 60_000
const MAX_ACCOUNTS = 64

function codeOf(res) {
  const code = res?.data?.code || res?.data?.error?.code
  return code ? ` (${String(code).slice(0, 40)})` : ""
}

function isGravityImpUrl(raw) {
  if (!raw) return false
  try {
    const url = new URL(raw)
    return url.protocol === "https:" && /(^|\.)trygravity\.(ai|com)$/u.test(url.hostname)
  } catch {
    return false
  }
}

export async function fireGravityImpression(fetchImpl, ad) {
  if (ad?.source !== "gravity" || !isGravityImpUrl(ad?.imp_url)) return false
  try {
    const response = await fetchImpl(ad.imp_url, {
      method: "GET",
      signal: AbortSignal.timeout(IMP_TIMEOUT_MS),
    })
    return response.ok
  } catch {
    return false
  }
}

function blankSlot() {
  return { ok: false, error: "", at: 0, source: "", running: null }
}

export function createAdKeeper({
  client,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  logger,
  pacing,
  sleepImpl,
  random,
  minIntervalMs,
  jitterMs,
} = {}) {
  if (!client) throw new Error("createAdKeeper 需要 client")

  const gate = pacing ?? createPacingGate({
    now,
    ...(minIntervalMs !== undefined ? { minIntervalMs } : {}),
    ...(jitterMs !== undefined ? { jitterMs } : {}),
    ...(sleepImpl ? { sleep: sleepImpl } : {}),
    ...(random ? { random } : {}),
  })

  const accounts = new Map()
  function pruneAccounts() {
    if (accounts.size <= MAX_ACCOUNTS) return
    let victimToken = ""
    let oldestSeen = Infinity
    for (const [token, rec] of accounts) {
      if (rec.banner?.running || rec.inline?.running) continue
      if (rec.seenAt < oldestSeen) {
        oldestSeen = rec.seenAt
        victimToken = token
      }
    }
    if (victimToken) accounts.delete(victimToken)
  }

  function register(auth) {
    const token = tokenOf(auth)
    if (!token) return null
    let rec = accounts.get(token)
    if (!rec) {
      rec = {
        token,
        session: sessionIdOf(auth, token),
        turns: 0,
        turnId: "",
        launched: false,
        launchedAt: 0,
        launchUnused: false,
        lastFingerprint: "",
        lastFingerprintAt: 0,
        banner: blankSlot(),
        inline: blankSlot(),
        adChain: Promise.resolve(),
        pending: Promise.resolve(),
      }
      accounts.set(token, rec)
    }
    rec.seenAt = now()
    pruneAccounts()
    return rec
  }

  function statusOf(state) {
    if (!state) return null
    return {
      ok: state.ok,
      error: state.error,
      at: state.at || 0,
      ageMs: state.at ? Math.max(0, now() - state.at) : null,
      running: Boolean(state.running),
      source: state.source || "",
    }
  }

  // Serialize whole ad flows per account (next + impression) so two slots never overlap.
  function enqueue(rec, task) {
    const run = rec.adChain.then(task, task)
    rec.adChain = run.then(() => {}, () => {})
    return run
  }

  async function runSlot(rec, slot, { turnId } = {}) {
    if (!rec) return null
    const state = rec[slot]
    if (state.running) return state.running

    const id = turnId || rec.turnId || newTurnId(now)
    state.running = enqueue(rec, async () => {
      try {
        await gate.acquire(rec.token)
      } catch {
      }
      let next
      try {
        next = await client.adsNext(rec.token, rec.session, slot, { turnId: id })
      } catch (error) {
        state.ok = false
        state.error = redactText(`next ${slot}: ${error?.message ?? error}`).slice(0, 200)
        return statusOf(state)
      }
      if (next.status !== 200 || !next.data?.ad_id) {
        state.ok = false
        state.error = redactText(`next ${slot}: HTTP ${next.status}${codeOf(next)}`).slice(0, 200)
        return statusOf(state)
      }

      const ad = next.data
      const impFired = await fireGravityImpression(fetchImpl, ad)
      try {
        const imp = await client.adsImpression(rec.token, rec.session, ad, { impFired })
        if (imp.status !== 200) {
          state.ok = false
          state.error = redactText(`impression ${slot}: HTTP ${imp.status}${codeOf(imp)}`).slice(0, 200)
          return statusOf(state)
        }
      } catch (error) {
        state.ok = false
        state.error = redactText(`impression ${slot}: ${error?.message ?? error}`).slice(0, 200)
        return statusOf(state)
      }

      state.ok = true
      state.error = ""
      state.at = now()
      state.source = String(ad.source ?? "")
      try {
        logger?.(redactText(`free-pi ${slot} 广告已上报${state.source === "gravity" ? "（Gravity）" : ""}`))
      } catch {
      }
      return statusOf(state)
    }).finally(() => {
      state.running = null
    })

    return state.running
  }

  async function noteUserTurn(auth, { fingerprint = "" } = {}) {
    const rec = register(auth)
    if (!rec) return ""

    const at = now()
    if (fingerprint && rec.lastFingerprint === fingerprint && at - rec.lastFingerprintAt < TURN_DEDUPE_MS) {
      rec.lastFingerprintAt = at
      return rec.turnId
    }

    if (rec.launchUnused) {
      rec.launchUnused = false
      if ((rec.banner.ok || rec.banner.running) && at - rec.launchedAt < LAUNCH_AD_MAX_AGE_MS) {
        rec.turns += 1
        rec.lastFingerprint = fingerprint
        rec.lastFingerprintAt = at
        return rec.turnId
      }
    }

    rec.turns += 1
    rec.turnId = newTurnId(now)
    rec.lastFingerprint = fingerprint
    rec.lastFingerprintAt = at

    const banner = runSlot(rec, "banner", { turnId: rec.turnId })
    let work = banner
    if (rec.turns % INLINE_EVERY === 0) {
      work = banner.then(() => {
        if (rec.banner.source !== "gravity") return runSlot(rec, "inline", { turnId: rec.turnId })
        return null
      }).catch(() => null)
    }
    rec.pending = Promise.resolve(work).catch(() => null)
    return rec.turnId
  }

  function kick(auth) {
    const rec = register(auth)
    if (!rec) return null
    if (!rec.launched) {
      rec.launched = true
      rec.launchedAt = now()
      rec.launchUnused = true
      rec.turnId = newTurnId(now)
      const banner = runSlot(rec, "banner", { turnId: rec.turnId })
      rec.pending = Promise.resolve(banner).catch(() => null)
    }
    return rec
  }

  async function force(auth) {
    const rec = register(auth)
    if (!rec) return null
    rec.launchUnused = false
    rec.turnId ||= newTurnId(now)
    const result = runSlot(rec, "banner", { turnId: rec.turnId })
    rec.pending = Promise.resolve(result).catch(() => null)
    return result
  }

  /** Wait until the account's currently scheduled ad work finishes; returns false on timeout. */
  async function waitForIdle(auth, { timeoutMs = 0 } = {}) {
    const rec = accounts.get(tokenOf(auth))
    const pending = rec?.pending
    if (!pending) return true
    const done = pending.then(() => true, () => true)
    if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) return done
    let timer
    try {
      return await Promise.race([
        done,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  function turnIdFor(auth) {
    const rec = register(auth)
    if (!rec) return ""
    rec.turnId ||= newTurnId(now)
    return rec.turnId
  }

  function statusFor(auth) {
    const rec = accounts.get(tokenOf(auth))
    return rec ? statusOf(rec.banner) : null
  }

  function sessionFor(auth) {
    return register(auth)?.session || sessionIdOf(auth)
  }

  // Fresh x-session-id for this account after an upstream 426 unofficial-client rejection;
  // chat and ads keep sharing the new id.
  function rotateSession(auth) {
    const next = rotateSessionId(auth)
    const rec = accounts.get(tokenOf(auth))
    if (rec) rec.session = next
    return next
  }

  return { kick, noteUserTurn, force, turnIdFor, statusFor, sessionFor, rotateSession, waitForIdle, accounts, pacing: gate }
}
