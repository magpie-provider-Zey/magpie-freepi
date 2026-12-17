// Per-account model visibility for the Magpie model list.
//
// free-pi's catalog marks every model with `access`:
// - free_unlimited -> Free Unlimited, usable without credits (spare capacity after the daily allowance)
// - free           -> free daily allowance models: once remaining_credits_today <= 0 they draw on
//                     bonus credits (bought/granted) or regular wallet credits; with no such balance
//                     the server refuses the request, so they are hidden.
// - premium_only   -> billed from premium credits (bought/gifted), not the daily allowance
//
// The model list only shows what the current account can actually use: free_unlimited always,
// free while the account has allowance or saved credits, premium_only only when the account has
// premium_credits > 0 or an active perk covering that model. If filtering leaves nothing (for
// example a catalog of only premium_only models for a free account), fall back to the full
// catalog so the list is never empty. Context tags are computed in provider.mjs and kept as-is.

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

/**
 * Premium models are billed from premium credits only (or an active perk covering the model).
 * Older /me responses without premium_credits are treated as no premium access (conservative:
 * do not list models that would 403).
 */
export function hasPremiumAccess(account = {}, model = {}) {
  const now = Number.isFinite(account?.now) ? account.now : Date.now()
  const ids = [model?.id, model?.api?.id].map((item) => String(item ?? "").trim())
  if ((Array.isArray(account?.activePerks) ? account.activePerks : []).some((perk) => perkCovers(perk, ids, now))) return true
  return Number.isFinite(account?.premiumCredits) && account.premiumCredits > 0
}

/**
 * Free models draw on today's allowance, then on bonus credits / regular wallet credits (and
 * purchased USD balance on older responses). Unknown account state keeps free models visible.
 */
export function hasFreeDailyAccess(account = {}) {
  if (account?.known !== true) return true
  const remaining = finiteNumber(account.remaining)
  if (remaining === undefined || remaining > 0) return true
  if (finiteNumber(account.bonusCredits) > 0) return true
  if (finiteNumber(account.regularWalletCredits) > 0) return true
  if (finiteNumber(account.creditUsd) > 0) return true
  return false
}

export function isModelAvailable(model, account = {}) {
  const access = accessOf(model)
  if (access === "premium_only") return hasPremiumAccess(account, model)
  if (access === "free") return hasFreeDailyAccess(account)
  return true
}

/**
 * Filter the catalog to models this account can use, ordered
 * free_unlimited -> free -> premium_only, keeping catalog order inside each
 * group. If nothing matches, fall back to the full catalog (still stripping
 * the internal `access` field) so the model list is never empty.
 */
export function filterModelsForAccount(models, account = {}) {
  const all = Object.entries(models ?? {}).map(([key, model], index) => ({ key, model, index, access: accessOf(model) }))
  if (all.length === 0) return {}
  const matched = all.filter((entry) => isModelAvailable(entry.model, account))
  const entries = (matched.length > 0 ? matched : all).slice().sort((left, right) => {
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
