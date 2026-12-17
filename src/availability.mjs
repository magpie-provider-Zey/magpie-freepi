// Per-account model visibility for the Magpie model list.
//
// free-pi's catalog marks every model with `access`:
// - free_unlimited -> Free Unlimited, usable without credits
// - free           -> free daily allowance models
// - premium_only   -> billed from premium credits (bought/gifted), not the daily allowance
//
// Like magpie-monkeycode's tier filter, the model list only shows what the
// current account can actually use: free models always, premium_only models
// only when the account has premium credits (or an active perk for that model).
// No labels/tags are added to model names or entries.

export const MODEL_ACCESS = Object.freeze({
  freeUnlimited: "free_unlimited",
  free: "free",
  premiumOnly: "premium_only",
})

const ACCESS_ORDER = Object.freeze({
  free_unlimited: 0,
  free: 1,
  premium_only: 2,
})

function normalizeAccess(value) {
  const text = String(value ?? "").trim()
  return text === "free_unlimited" || text === "free" || text === "premium_only" ? text : ""
}

export function accessOf(model) {
  const explicit = normalizeAccess(model?.access)
  if (explicit) return explicit
  if (model?.free === true) return "free_unlimited"
  return "premium_only"
}

function finiteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string" && value.trim()) {
    const number = Number(value)
    return Number.isFinite(number) ? number : undefined
  }
  return undefined
}

function perkCovers(perk, ids, now) {
  if (!perk || typeof perk !== "object") return false
  const endsAt = Date.parse(String(perk.endsAt ?? perk.ends_at ?? ""))
  if (Number.isFinite(endsAt) && endsAt <= now) return false
  const models = Array.isArray(perk.models) ? perk.models.map((item) => String(item ?? "").trim()) : []
  return ids.some((id) => id && models.includes(id))
}

/** Premium access comes from premium credits, active model perks, or (older servers) purchased USD balance / subscription. */
export function hasPremiumAccess(account = {}, model = {}) {
  const now = Number.isFinite(account?.now) ? account.now : Date.now()
  const ids = [model?.id, model?.api?.id].map((item) => String(item ?? "").trim())
  if ((Array.isArray(account?.activePerks) ? account.activePerks : []).some((perk) => perkCovers(perk, ids, now))) return true
  if (Number.isFinite(account?.premiumCredits)) return account.premiumCredits > 0
  if (Number.isFinite(account?.creditUsd)) return account.creditUsd > 0
  if (account?.subscription && typeof account.subscription === "object") return true
  return false
}

export function isModelAvailable(model, account = {}) {
  const access = accessOf(model)
  if (access !== "premium_only") return true
  return hasPremiumAccess(account, model)
}

/**
 * Filter the catalog to models this account can use, ordered
 * free_unlimited -> free -> premium_only, keeping catalog order inside each
 * group. Returns a new object without the internal `access` field.
 */
export function filterModelsForAccount(models, account = {}) {
  const entries = Object.entries(models ?? {})
    .map(([key, model], index) => ({ key, model, index, access: accessOf(model) }))
    .filter((entry) => isModelAvailable(entry.model, account))
  entries.sort((left, right) => {
    const groupDiff = (ACCESS_ORDER[left.access] ?? 9) - (ACCESS_ORDER[right.access] ?? 9)
    return groupDiff !== 0 ? groupDiff : left.index - right.index
  })
  const out = {}
  for (const entry of entries) {
    const { access: _access, ...rest } = entry.model
    out[entry.key] = rest
  }
  return out
}
