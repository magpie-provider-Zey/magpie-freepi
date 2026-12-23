import { ME_TTL_MS } from "./provider.mjs"
import { ApiError, CODES, detailOf, signInExpiredEvidence, upstreamFailure, upstreamTextOf } from "./errors.mjs"
import { tokenOf } from "./auth.mjs"
import { redactText } from "./redact.mjs"

function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string" && value.trim()) {
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function fmt(value) {
  return Number.isFinite(value) ? value.toLocaleString("en-US") : "—"
}

export function toIso(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  return undefined
}

export function buildAccount(me) {
  if (!me || typeof me !== "object") return { known: false }
  const subscription = me.subscription && typeof me.subscription === "object"
    ? {
        planId: String(me.subscription.plan_id ?? ""),
        planName: String(me.subscription.plan_name ?? ""),
        periodEnd: String(me.subscription.period_end ?? ""),
      }
    : null
  const activePerks = Array.isArray(me.active_perks)
    ? me.active_perks
        .filter((perk) => perk && typeof perk === "object")
        .map((perk) => ({
          kind: String(perk.kind ?? ""),
          models: Array.isArray(perk.models) ? perk.models.map((item) => String(item ?? "")) : [],
          endsAt: String(perk.ends_at ?? ""),
        }))
    : []
  return {
    known: true,
    tier: String(me.tier ?? "").trim().toLowerCase(),
    remaining: finite(me.remaining_credits_today),
    allowance: finite(me.allowance_credits),
    bonusCredits: finite(me.bonus_credits),
    premiumCredits: finite(me.premium_credits),
    creditUsd: finite(me.credit_usd),
    regularWalletCredits: finite(me.regular_wallet_credits),
    subscription,
    activePerks,
  }
}

export function buildUsage({ auth, me } = {}) {
  const windows = []

  const allowance = finite(me?.allowance_credits)
  const remaining = finite(me?.remaining_credits_today)

  let quota
  if (allowance !== undefined && allowance > 0 && remaining !== undefined) {
    const amount = Math.max(0, allowance - remaining)
    quota = {
      name: "今日额度",
      used: (amount / allowance) * 100,
      amount,
      limit: allowance,
      unit: "积分",
      display: `${fmt(remaining)} / ${fmt(allowance)} 积分`,
    }
  } else if (remaining !== undefined) {
    quota = {
      name: "今日额度",
      balance: remaining,
      unit: "积分",
      display: `${fmt(remaining)} 积分（上限未知）`,
    }
  }

  if (quota) {
    const resetsAt = toIso(me?.refill_at)
    if (resetsAt) quota.resetsAt = resetsAt
    windows.push(quota)
  }

  return {
    ...(me?.handle ? { user: String(me.handle) } : auth?.accountId ? { user: String(auth.accountId) } : {}),
    ...(me?.tier ? { plan: String(me.tier) } : {}),
    windows,
  }
}

export function createUsageReader({ client, adKeeper, ttlMs = ME_TTL_MS, now = () => Date.now() } = {}) {
  if (!client) throw new Error("createUsageReader 需要 client")

  const cache = new Map()
  const inflight = new Map()
  const MAX_ENTRIES = 64

  function prune() {
    while (cache.size > MAX_ENTRIES) {
      const oldest = [...cache.entries()].sort((left, right) => left[1].until - right[1].until)[0]
      if (!oldest) break
      cache.delete(oldest[0])
    }
  }

  async function fetchMe(token) {
    const running = inflight.get(token)
    if (running) return running
    const task = (async () => {
      const res = await client.me(token)
      if (res.status !== 200 || !res.data) {
        const error = upstreamFailure("读取 free-pi 额度失败", res)
        error.expired = res.status === 401 && signInExpiredEvidence(res.data, res.text)
        error.upstreamText = upstreamTextOf(res) || `HTTP ${res.status}`
        throw error
      }
      return res.data
    })().finally(() => inflight.delete(token))
    inflight.set(token, task)
    return task
  }

  async function load(auth) {
    prune()
    const token = tokenOf(auth)
    if (!token) return { error: { message: "未登录", status: 0, expired: false, upstreamText: "" }, token: "" }

    // Usage is a read-only hook: never trigger ad requests here.
    const hit = cache.get(token)
    if (hit && now() < hit.until) return { me: hit.me, token }

    try {
      const me = await fetchMe(token)
      cache.set(token, { me, until: now() + ttlMs })
      prune()
      return { me, token }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) cache.delete(token)
      return { error, hit, token }
    }
  }

  async function read(auth) {
    const loaded = await load(auth)
    if (loaded.me) return buildUsage({ auth, me: loaded.me })
    const error = loaded.error
    if (error instanceof ApiError && error.status === 401) {
      return {
        error: error.upstreamText || error.message,
        ...(error.expired ? { signIn: "expired" } : {}),
        windows: [],
      }
    }
    if (loaded.hit?.me) return buildUsage({ auth, me: loaded.hit.me })
    return { error: redactText(String(error?.message ?? error)), windows: [] }
  }

  async function account(auth) {
    const loaded = await load(auth)
    const me = loaded.me ?? loaded.hit?.me
    return me ? buildAccount(me) : { known: false }
  }

  /** Cached /me refill_at (ISO) for this account, or "" when unloaded or stale. No network call. */
  function refillAt(auth) {
    const token = tokenOf(auth)
    if (!token) return ""
    const hit = cache.get(token)
    if (!hit || now() >= hit.until) return ""
    return typeof hit.me?.refill_at === "string" ? hit.me.refill_at : ""
  }

  return { read, account, refillAt }
}
