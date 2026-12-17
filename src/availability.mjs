// Model availability labels for the Magpie model list.
//
// free-pi exposes 32 models, but an account cannot use every one of them:
// - free: true    -> Free Unlimited, usable without credits
// - premium: true -> premium credits only (young accounts get 403 model_requires_credits)
// - other paid    -> consumes today's credits at usage_x; unavailable when remaining is 0
//
// The plugin never sends ad/chat requests to classify models. Account state comes
// from the read-only /me response cached by the usage reader (60s TTL).

export const AVAILABILITY_TAGS = Object.freeze({
  free: "免费无限",
  creditsUsable: (rate) => (rate ? `可用 · 扣积分 ${rate}` : "可用 · 扣积分"),
  creditsUnknown: (rate) => (rate ? `需积分 ${rate}` : "需积分"),
  creditsExhausted: "今日不可用 · 积分不足",
  premium: "需高级积分",
  premiumLocked: "当前不可用 · 需高级积分",
})

function finiteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string" && value.trim()) {
    const number = Number(value)
    return Number.isFinite(number) ? number : undefined
  }
  return undefined
}

function rateNumber(model) {
  const raw = String(model?.rate ?? "").trim()
  if (!raw) return Number.POSITIVE_INFINITY
  const number = Number(raw.replace(/^x/iu, ""))
  return Number.isFinite(number) ? number : Number.POSITIVE_INFINITY
}

/** Derive the small account slice needed for model labels from auth.usage() output. */
export function accountStateOfUsage(usage) {
  const tier = String(usage?.plan ?? "").trim().toLowerCase()
  const windows = Array.isArray(usage?.windows) ? usage.windows : []
  const quota = windows.find((window) => window?.name === "今日额度") ?? windows[0]
  let remaining
  if (Number.isFinite(quota?.balance)) {
    remaining = quota.balance
  } else if (Number.isFinite(quota?.limit) && Number.isFinite(quota?.amount)) {
    remaining = Math.max(0, quota.limit - quota.amount)
  } else if (Number.isFinite(quota?.limit) && Number.isFinite(quota?.used)) {
    // Fallback for host-normalized windows: used is a percentage.
    remaining = Math.max(0, quota.limit * (1 - quota.used / 100))
  }
  const failed = Boolean(usage?.error)
  return {
    tier,
    remaining,
    known: !failed && remaining !== undefined,
  }
}

/** Return the label and ordering bucket for one model entry. */
export function availabilityOf(model, account = {}) {
  if (model?.free === true) {
    return { group: 0, tag: AVAILABILITY_TAGS.free, usable: true }
  }
  if (model?.premium === true) {
    const locked = String(account?.tier ?? "").toLowerCase() === "young"
    return {
      group: locked ? 3 : 2,
      tag: locked ? AVAILABILITY_TAGS.premiumLocked : AVAILABILITY_TAGS.premium,
      usable: !locked,
    }
  }
  const rate = String(model?.rate ?? "").trim()
  if (Number.isFinite(account?.remaining)) {
    if (account.remaining > 0) {
      return { group: 1, tag: AVAILABILITY_TAGS.creditsUsable(rate), usable: true }
    }
    return { group: 3, tag: AVAILABILITY_TAGS.creditsExhausted, usable: false }
  }
  return { group: 1, tag: AVAILABILITY_TAGS.creditsUnknown(rate), usable: null }
}

/**
 * Annotate every model with a host `tag`, and order the list so usable/free
 * models stay on top: free -> usable credits (cheapest first) -> premium ->
 * unavailable. Returns a new object; the catalog store is not mutated.
 */
export function annotateModels(models, account = {}) {
  const entries = Object.entries(models ?? {}).map(([key, model], index) => {
    const availability = availabilityOf(model, account)
    return { key, model, index, ...availability }
  })
  entries.sort((left, right) => {
    if (left.group !== right.group) return left.group - right.group
    if (left.group === 0) return left.index - right.index
    const rateDiff = rateNumber(left.model) - rateNumber(right.model)
    if (rateDiff !== 0 && Number.isFinite(rateDiff)) return rateDiff
    if (rateNumber(left.model) === rateNumber(right.model)) return left.index - right.index
    return rateDiff
  })
  const out = {}
  for (const entry of entries) {
    const { premium: _premium, ...rest } = entry.model
    out[entry.key] = { ...rest, tag: entry.tag }
  }
  return out
}
