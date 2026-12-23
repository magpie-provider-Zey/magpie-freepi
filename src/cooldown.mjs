// Per-account short cooldown after 402/403/429 responses.
// During the cooldown the relay answers 429 account_cooldown locally without sending upstream.

export const DEFAULT_COOLDOWN_402_MS = 5 * 60_000
export const DEFAULT_COOLDOWN_403_MS = 60_000
export const DEFAULT_COOLDOWN_429_MS = 60_000
export const DEFAULT_COOLDOWN_API_KEY_MS = 60_000
export const MAX_COOLDOWN_MS = 30 * 60_000
export const MIN_COOLDOWN_MS = 1_000
export const DEFAULT_SESSION_RESET_INTERVAL_MS = 60_000

// 403 codes that only affect one model or one ad/consent step; do not cool the whole account.
const NO_ACCOUNT_COOLDOWN_403 = /^(?:model_requires_credits|premium_allowance|reward_required|ads_required|consent_required)$/i

export function retryAfterMsOf(headers, now = () => Date.now()) {
  const raw = headers?.get?.("retry-after") ?? headers?.["retry-after"] ?? headers?.["Retry-After"] ?? ""
  const text = String(raw ?? "").trim()
  if (!text) return 0
  if (/^\d+(?:\.\d+)?$/u.test(text)) {
    const seconds = Number(text)
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0
  }
  const at = Date.parse(text)
  if (!Number.isFinite(at)) return 0
  return Math.max(0, at - now())
}

// Milliseconds until /me refill_at; 0 when missing, unparseable, or already past.
export function refillRemainingMs(refillAt, now = () => Date.now()) {
  if (refillAt === null || refillAt === undefined || refillAt === "") return 0
  let at
  if (typeof refillAt === "number" && Number.isFinite(refillAt)) {
    at = refillAt < 1e12 ? refillAt * 1000 : refillAt
  } else if (refillAt instanceof Date) {
    at = refillAt.getTime()
  } else {
    at = Date.parse(String(refillAt))
  }
  if (!Number.isFinite(at)) return 0
  const left = at - now()
  return left > 0 ? left : 0
}

export function createCooldownGate({
  now = () => Date.now(),
  cooldown402Ms = DEFAULT_COOLDOWN_402_MS,
  cooldown403Ms = DEFAULT_COOLDOWN_403_MS,
  cooldown429Ms = DEFAULT_COOLDOWN_429_MS,
  cooldownApiKeyMs = DEFAULT_COOLDOWN_API_KEY_MS,
  maxCooldownMs = MAX_COOLDOWN_MS,
} = {}) {
  const untilByKey = new Map()

  function remaining(key) {
    if (!key) return 0
    const until = untilByKey.get(key)
    if (!until) return 0
    if (now() >= until) {
      untilByKey.delete(key)
      return 0
    }
    return until - now()
  }

  function apply(key, ms) {
    if (!key || !(ms > 0)) return 0
    const capped = Math.min(Math.max(ms, MIN_COOLDOWN_MS), maxCooldownMs)
    untilByKey.set(key, Math.max(untilByKey.get(key) ?? 0, now() + capped))
    return remaining(key)
  }

  /** Record a non-2xx upstream response; returns the remaining cooldown in ms (0 when not cooled). */
  function noteFailure(key, status, headers, { code = "", refillAt = "" } = {}) {
    if (!key) return 0
    const reason = String(code ?? "").trim()
    if (status === 402) {
      // 402 = daily allowance spent: cool until /me refill_at when known, else the 5 minute default.
      const hinted = refillRemainingMs(refillAt, now)
      return apply(key, hinted > 0 ? hinted : cooldown402Ms)
    }
    if (status === 403) {
      if (reason.toLowerCase() === "api_key_required") return apply(key, cooldownApiKeyMs)
      if (NO_ACCOUNT_COOLDOWN_403.test(reason)) return 0
      return apply(key, cooldown403Ms)
    }
    if (status === 429) {
      const hinted = retryAfterMsOf(headers, now)
      return apply(key, hinted > 0 ? hinted : cooldown429Ms)
    }
    return 0
  }

  function noteSuccess(key) {
    if (key) untilByKey.delete(key)
  }

  function reset() {
    untilByKey.clear()
  }

  return { remaining, noteFailure, noteSuccess, reset }
}

/** Per-account cap on automatic POST /session/reset (at most once per interval). */
export function createSessionResetLimiter({ now = () => Date.now(), intervalMs = DEFAULT_SESSION_RESET_INTERVAL_MS } = {}) {
  const lastByKey = new Map()

  function take(key) {
    if (!key) return false
    const at = now()
    const last = lastByKey.get(key)
    if (last !== undefined && at - last < intervalMs) return false
    lastByKey.set(key, at)
    return true
  }

  function reset() {
    lastByKey.clear()
  }

  return { take, reset }
}
