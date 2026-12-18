import {
  CLIENT_VERSION,
  OFFICIAL_API_MODEL_ID,
  PUBLIC_MODEL_IDS,
  modelEntry,
  modelsForConfig,
  modelsFromInferenceIds,
  publicModelIdOf,
} from "./provider.mjs"
import { tokenOf } from "./auth.mjs"
import { messageOfBody } from "./errors.mjs"
import { redactText } from "./redact.mjs"

const CATALOG_TTL_MS = 10 * 60_000
const CATALOG_FAILURE_TTL_MS = 30_000

function versionParts(value) {
  const raw = String(value ?? "").trim()
  if (!/^\d+(?:\.\d+)*$/u.test(raw)) return null
  return raw.split(".").map((part) => Number(part))
}

function compareVersions(left, right) {
  const a = versionParts(left)
  const b = versionParts(right)
  if (!a || !b) return null
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

export function checkClientVersion(catalog, current = CLIENT_VERSION) {
  const min = catalog?.min === null || catalog?.min === undefined ? "" : String(catalog.min).trim()
  const latest = catalog?.latest === null || catalog?.latest === undefined ? "" : String(catalog.latest).trim()
  const belowMin = min ? compareVersions(current, min) === -1 : false
  const behindLatest = latest ? compareVersions(current, latest) === -1 : false
  const lagging = belowMin || behindLatest
  const message = lagging
    ? `free-pi 客户端版本落后：当前发送 x-client-version ${current}，/client-version 要求 min=${min || "?"} latest=${latest || "?"}；请更新 src/provider.mjs 的 CLIENT_VERSION（只告警，不改请求头）`
    : ""
  return {
    current: String(current ?? ""),
    min,
    latest,
    belowMin,
    behindLatest,
    lagging,
    message,
  }
}

function cleanName(value) {
  return String(value ?? "")
    .replace(/^[\s​-‍︎️\p{Extended_Pictographic}\p{So}\p{Sk}\p{Cf}]+/u, "")
    .replace(/\s*·\s*🔥?\s*Free Unlimited: limited time\s*$/iu, "")
    .replace(/\s*·\s*daily limit(?:\s*·\s*~\d+(?:\.\d+)?x usage)?\s*$/iu, "")
    .replace(/\s*·\s*~\d+(?:\.\d+)?x usage\s*$/iu, "")
    .replace(/\s*·\s*unavailable\s*$/iu, "")
    .replace(/\s*🔥+$/u, "")
    .trim()
}

export function catalogName(model) {
  const base = cleanName(model?.display_name || model?.name || model?.id)
  const parts = [base]
  if (model?.section === "defense") parts.push("Defense")
  if (model?.note) parts.push(String(model.note))
  return parts.filter(Boolean).join(" · ")
}

function positiveNumber(value) {
  if (value === null || value === undefined || value === "") return undefined
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.round(number) : undefined
}

function firstPositive(...values) {
  for (const value of values) {
    const number = positiveNumber(value)
    if (number !== undefined) return number
  }
  return undefined
}

function stringList(value) {
  if (!Array.isArray(value)) return undefined
  const out = []
  for (const item of value) {
    const text = String(item ?? "").trim()
    if (text && !out.includes(text)) out.push(text)
  }
  return out
}

export function normalizeCatalogAccess(model, free = model?.free === true) {
  const access = String(model?.access ?? "").trim()
  if (access === "free_unlimited" || access === "free" || access === "premium_only") return access
  if (free === true) return "free_unlimited"
  if (/premium\s*credits/iu.test(String(model?.note ?? ""))) return "premium_only"
  // Older catalogs did not expose access: treat unknown non-free models as premium-only (safe default).
  return "premium_only"
}

export function entryFromCatalog(model, { defaultId } = {}) {
  const id = String(model?.id ?? "").trim()
  if (!id || model?.unavailable === true) return null
  const publicId = publicModelIdOf(id)
  const mappedName = PUBLIC_MODEL_IDS[id]?.name

  const free = model?.free === true
  const access = normalizeCatalogAccess(model, free)
  const usage = model?.usage_x === null || model?.usage_x === undefined
    ? ""
    : String(model.usage_x).trim()
  // Per-model capability fields from the catalog win over the static measured table; missing
  // or non-positive ones fall through (max_input_tokens is the OpenRouter-style input window).
  // modelEntry normalizes >=1M context to 1,000,000 and derives the K-value tag for verified
  // sub-1M windows.
  const context = firstPositive(
    model?.context_window,
    model?.context_length,
    model?.max_input_tokens,
    model?.context,
    model?.limit?.context,
  )
  const output = positiveNumber(model?.max_output_tokens ?? model?.max_tokens ?? model?.output ?? model?.limit?.output)
  const efforts = stringList(model?.reasoning_efforts ?? model?.efforts ?? model?.capabilities?.efforts)
  const tag = typeof model?.tag === "string" && model.tag.trim() ? model.tag.trim() : undefined

  return modelEntry({
    id,
    name: mappedName ?? catalogName(model),
    free,
    rate: free || !usage ? undefined : `x${usage}`,
    ...(access ? { access } : {}),
    default: publicId === publicModelIdOf(defaultId),
    ...(context ? { context } : {}),
    ...(output ? { output } : {}),
    ...(efforts ? { efforts } : {}),
    ...(tag ? { tag } : {}),
  })
}

export function modelsFromCatalog(catalog, { defaultId } = {}) {
  const out = {}
  const list = Array.isArray(catalog?.models) ? catalog.models : []
  const firstMain = list.find((m) => m?.section !== "defense" && m?.unavailable !== true)
  let chosenDefault = ""
  for (const candidate of [defaultId, catalog?.default_model]) {
    const id = String(candidate ?? "").trim()
    if (!id) continue
    const hit = list.find((m) => String(m?.id ?? "").trim() === id && m?.unavailable !== true)
    if (hit) {
      chosenDefault = String(hit.id)
      break
    }
  }
  if (!chosenDefault && firstMain?.id) chosenDefault = String(firstMain.id)
  for (const model of list) {
    const entry = entryFromCatalog(model, { defaultId: chosenDefault })
    if (entry) out[entry.id] = entry
  }
  return out
}

/** Shared per-plugin catalog snapshot: config (no token) and provider.models read the same source. */
export function createCatalogStore({ fallback = modelsForConfig } = {}) {
  let snapshot = null
  return {
    remember(models) {
      if (!models || typeof models !== "object") return
      if (Object.keys(models).length === 0) return
      snapshot = models
    },
    current() {
      return snapshot ?? fallback()
    },
    snapshot() {
      return snapshot
    },
    clear() {
      snapshot = null
    },
  }
}

export function createCatalogReader({ client, ttlMs = CATALOG_TTL_MS, failureTtlMs = CATALOG_FAILURE_TTL_MS, now = () => Date.now(), logger, store } = {}) {
  if (!client) throw new Error("createCatalogReader 需要 client")

  const cache = new Map()
  const inflight = new Map()
  const failures = new Map()
  const MAX_ENTRIES = 64
  let versionState = null
  let lastVersionWarnKey = ""

  function emitWarning(message) {
    try {
      if (typeof logger === "function") logger(message)
      else console.warn(message)
    } catch {
    }
  }

  // /client-version 带 min/latest：CLIENT_VERSION 落后时只告警，不改请求头。
  function noteVersion(catalog) {
    const status = checkClientVersion(catalog)
    if (!status.min && !status.latest) return
    versionState = { ...status, checkedAt: now() }
    if (!status.lagging) return
    const key = `${status.current}|${status.min}|${status.latest}`
    if (key === lastVersionWarnKey) return
    lastVersionWarnKey = key
    emitWarning(status.message)
  }

  function prune() {
    while (cache.size > MAX_ENTRIES) {
      const oldest = [...cache.entries()].sort((left, right) => left[1].at - right[1].at)[0]
      if (!oldest) break
      cache.delete(oldest[0])
    }
    while (failures.size > MAX_ENTRIES) {
      const oldest = [...failures.entries()].sort((left, right) => left[1].at - right[1].at)[0]
      if (!oldest) break
      failures.delete(oldest[0])
    }
  }

  async function fetchCatalog(token) {
    const running = inflight.get(token)
    if (running) return running
    const task = (async () => {
      const res = await client.clientVersion(token)
      if (res.status !== 200 || !res.data) {
        const message = redactText(messageOfBody(res.data))
        throw new Error(`/client-version HTTP ${res.status}${message ? ` · ${message.slice(0, 120)}` : ""}`)
      }
      return res.data
    })().finally(() => inflight.delete(token))
    inflight.set(token, task)
    return task
  }

  async function refresh(token, key, defaultId) {
    try {
      const catalog = await fetchCatalog(token)
      noteVersion(catalog)
      const models = modelsFromCatalog(catalog, { defaultId })
      if (Object.keys(models).length === 0) return cache.get(key)?.models ?? null
      cache.set(key, { at: now(), models })
      store?.remember?.(models)
      failures.delete(key)
      prune()
      return models
    } catch (error) {
      failures.set(key, {
        at: now(),
        message: redactText(String(error?.message ?? error ?? "")).slice(0, 120),
      })
      prune()
      return cache.get(key)?.models ?? null
    }
  }

  async function read(auth, { defaultId } = {}) {
    prune()
    const token = tokenOf(auth)
    if (!token) return null

    const key = `${token}\0${defaultId ?? ""}`
    const hit = cache.get(key)
    if (hit && now() - hit.at < ttlMs) return hit.models

    const failedAt = failures.get(key)
    if (failedAt && now() - failedAt.at < failureTtlMs) return hit?.models ?? null

    if (hit) {
      refresh(token, key, defaultId).catch(() => {})
      return hit.models
    }
    return refresh(token, key, defaultId)
  }

  return { read, versionStatus: () => versionState }
}

function inferenceIdsOf(data) {
  const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : []
  const ids = []
  for (const item of list) {
    const id = String(typeof item === "string" ? item : item?.id ?? "").trim()
    if (id) ids.push(id)
  }
  return ids
}

/**
 * Catalog for API-key auth: reads the official Inference API `GET /v1/models`
 * (inference.freepi.ai) instead of the legacy `/client-version` endpoint.
 * Returns null on failure so callers can fall back to modelsForApiKey().
 */
export function createInferenceCatalogReader({ client, ttlMs = CATALOG_TTL_MS, failureTtlMs = CATALOG_FAILURE_TTL_MS, now = () => Date.now() } = {}) {
  if (!client) throw new Error("createInferenceCatalogReader 需要 client")

  const cache = new Map()
  const inflight = new Map()
  const failures = new Map()

  async function fetchModels(token) {
    const running = inflight.get(token)
    if (running) return running
    const task = (async () => {
      const res = await client.inferenceModels(token)
      if (res.status !== 200 || !res.data) {
        const message = redactText(messageOfBody(res.data))
        throw new Error(`/v1/models HTTP ${res.status}${message ? ` · ${message.slice(0, 120)}` : ""}`)
      }
      return modelsFromInferenceIds(inferenceIdsOf(res.data), { defaultId: OFFICIAL_API_MODEL_ID })
    })().finally(() => inflight.delete(token))
    inflight.set(token, task)
    return task
  }

  async function read(auth) {
    const token = tokenOf(auth)
    if (!token) return null
    const hit = cache.get(token)
    if (hit && now() - hit.at < ttlMs) return hit.models
    const failedAt = failures.get(token)
    if (failedAt && now() - failedAt.at < failureTtlMs) return hit?.models ?? null
    if (hit) {
      fetchModels(token)
        .then((models) => {
          cache.set(token, { at: now(), models })
          failures.delete(token)
        })
        .catch(() => {
          failures.set(token, { at: now() })
        })
      return hit.models
    }
    try {
      const models = await fetchModels(token)
      cache.set(token, { at: now(), models })
      failures.delete(token)
      return models
    } catch {
      failures.set(token, { at: now() })
      return null
    }
  }

  return { read }
}
