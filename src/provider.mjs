export const PROVIDER = "freepi"
export const PROVIDER_NAME = "free-pi"

export const ORIGIN = "https://api.freepi.ai"
export const BASE = `${ORIGIN}/v1`

// Official Freepi Inference API (documented at https://freepi.ai/docs/api):
// OpenAI-compatible base URL for API-key clients, authenticated with
// `Authorization: Bearer <API key>`; keys are created at https://freepi.ai/dashboard/api.
// The legacy GitHub device-code login still targets ORIGIN and is kept for existing accounts.
export const INFERENCE_ORIGIN = "https://inference.freepi.ai"
export const INFERENCE_BASE = `${INFERENCE_ORIGIN}/v1`
export const API_KEY_DASHBOARD_URL = "https://freepi.ai/dashboard/api"
export const OFFICIAL_API_MODEL_ID = "deepseek-v4.1-flash"

export const SDK = "@ai-sdk/openai-compatible"

// 上游 2026-12-16（0.1.11）仍写 0.6.23，服务端最低 0.6.28；按 npm 上 free-pi-cli 最新版发 x-client-version（本地补丁，见 plugin-patches/magpie-freepi）。
export const CLIENT_VERSION = "0.6.36"
// /client-version latest 只在同 0.6 系列且不超过该上限时用于 x-client-version；超出或获取失败回落静态 CLIENT_VERSION。
export const MAX_CLIENT_VERSION = "0.6.99"

function versionNumbers(value) {
  const raw = String(value ?? "").trim()
  if (!/^\d+(?:\.\d+)*$/u.test(raw)) return null
  return raw.split(".").map((part) => Number(part))
}

export function compareClientVersions(left, right) {
  const a = versionNumbers(left)
  const b = versionNumbers(right)
  if (!a || !b) return null
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

let currentClientVersion = CLIENT_VERSION

/** Return latest when it is a valid 0.6.x version within [CLIENT_VERSION, MAX_CLIENT_VERSION]; otherwise "". */
export function usableClientVersion(value) {
  const raw = String(value ?? "").trim()
  if (!versionNumbers(raw) || raw.split(".").length !== 3) return ""
  const series = CLIENT_VERSION.split(".").slice(0, 2).join(".")
  if (!raw.startsWith(`${series}.`)) return ""
  const floor = compareClientVersions(raw, CLIENT_VERSION)
  const ceiling = compareClientVersions(raw, MAX_CLIENT_VERSION)
  if (floor === null || floor < 0) return ""
  if (ceiling === null || ceiling > 0) return ""
  return raw
}

/** Current x-client-version value: adopted /client-version latest, or the static fallback. */
export function activeClientVersion() {
  return currentClientVersion
}

/** Adopt a /client-version latest value when usable and newer than the current one; never moves backwards. */
export function adoptClientVersion(latest) {
  const next = usableClientVersion(latest)
  if (next && compareClientVersions(next, currentClientVersion) > 0) currentClientVersion = next
  return currentClientVersion
}

/** Test-only: return to the static CLIENT_VERSION fallback. */
export function resetClientVersion() {
  currentClientVersion = CLIENT_VERSION
  return currentClientVersion
}

export const ME_TTL_MS = 60_000
// Non-stream chat still uses this single total timeout.
export const CHAT_TIMEOUT_MS = 600_000
// Streaming chat is bounded by first-chunk and idle timeouts instead of the 600s total cap.
export const STREAM_FIRST_CHUNK_TIMEOUT_MS = 60_000
export const STREAM_IDLE_TIMEOUT_MS = 300_000
export const REQUEST_TIMEOUT_MS = 30_000
// Relay waits at most this long for a turn's ad keepalive before sending chat.
export const AD_WAIT_MAX_MS = 4_000

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjggMTI4Ij48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9ImciIHgxPSIwIiB5MT0iMCIgeDI9IjEiIHkyPSIxIj48c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiM1YjhjZmYiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM3YzVjZmYiLz48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48cmVjdCB3aWR0aD0iMTI4IiBoZWlnaHQ9IjEyOCIgcng9IjI4IiBmaWxsPSJ1cmwoI2cpIi8+PHRleHQgeD0iNjQiIHk9Ijg5IiBmb250LWZhbWlseT0iR2VvcmdpYSwgJ1RpbWVzIE5ldyBSb21hbicsIHNlcmlmIiBmb250LXNpemU9IjcyIiBmb250LXdlaWdodD0iNzAwIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmaWxsPSIjZmZmIj4mIzk2MDs8L3RleHQ+PC9zdmc+"

export const CONSENT_VERSION = "4"
// Models with a verified context >= 1,000,000 advertise exactly 1,000,000 so the Magpie
// frontend (ctxShort: n >= 1e6 -> "M") renders a clean "1M" badge instead of "1.0M"/"1.1M".
export const CONTEXT_NORMALIZED_LIMIT = 1_000_000
export const MODEL_TAG_MAX_LENGTH = 16

// 公开 id 给 Magpie 显示与路由；上游 raw id 只放在 model.api.id 并随请求发回上游。
export const PUBLIC_MODEL_IDS = Object.freeze({
  "deepseek-v4.1-flash": Object.freeze({ id: "deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214" }),
})
export const API_MODEL_IDS = Object.freeze({
  "deepseek-v4.1-flash-1214": "deepseek-v4.1-flash",
})

// 公开显示名统一规范：与公开 id 字母数字对齐（避免 Magpie 在名称旁打印 raw id），
// 并与其他已标准化渠道的同名模型保持一致。
export const PUBLIC_MODEL_NAMES = Object.freeze({
  "amazon-ergo-1.0": "Amazon Ergo 1.0",
  "deepseek-v4.1-flash-1017-ultrafast": "DeepSeek V4.1 Flash 1017 Ultrafast",
  "glm-4.7-flash-heretic": "GLM-4.7-Flash-Heretic · Defense",
  "glm-5.3-flash": "GLM-5.3-Flash",
  "glm-5.4": "GLM-5.4",
  "kimi-k3.1-pro": "Kimi K3.1 Pro",
  "mimo-v2.6-flash": "MiMo V2.6 Flash",
})

export const MODEL_INPUTS = Object.freeze({
  "deepseek-v4.1-flash": ["text", "image"],
  "glm-5.3-flash": ["text", "image", "video"],
  "kimi-k3.1-pro": ["text", "image", "video"],
  "mimo-v2.6-flash": ["text", "image", "video"],
})

// 静态兜底表镜像 2026-12-17 线上 GET /client-version（min 0.6.28 / latest 0.6.36 / 32 条）。
// 上下文/输出取 MODEL_LIMITS 的核实值；未核实的 12 个模型不写 limit（不猜）。线上目录优先，拉不到才回退这里。
export const MODEL_DEFS = Object.freeze([
  { id: "particle", name: "Particle-1", free: true, access: "free_unlimited", default: true },
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash 1214", free: true, access: "free_unlimited" },
  { id: "glm-5.3-flash", name: "GLM-5.3-Flash", free: true, access: "free_unlimited" },

  { id: "abliterated-large-flash", name: "Abliterated Large Flash · Defense", rate: "x24", access: "premium_only" },
  { id: "abliterated-large-v2", name: "Abliterated Large V2 · Defense", rate: "x73", access: "premium_only" },
  { id: "amazon-ergo-1.0", name: "Amazon Ergo 1.0", rate: "x4.3", access: "premium_only" },
  { id: "deepseek-v4.1-flash-1017-ultrafast", name: "DeepSeek V4.1 Flash 1017 Ultrafast", rate: "x2.2", access: "premium_only" },
  { id: "deepseek-v4.1-flash-abliterated", name: "DeepSeek V4.1 Flash Abliterated · Defense", rate: "x24", access: "premium_only" },
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", rate: "x5.9", access: "premium_only" },
  { id: "gemini-4-carbon", name: "Gemini 4 Carbon", rate: "x13", access: "premium_only" },
  { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", rate: "x9.6", access: "premium_only" },
  { id: "gemini-4-neon", name: "Gemini 4 Neon", rate: "x19", access: "premium_only" },
  { id: "gemma-4-uncensored", name: "Gemma 4 Uncensored · Defense", rate: "x24", access: "premium_only" },
  { id: "glm-4.7-flash-heretic", name: "GLM-4.7-Flash-Heretic · Defense", rate: "x24", access: "premium_only" },
  { id: "glm-5.4", name: "GLM-5.4", rate: "x9.2", access: "premium_only" },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", rate: "x51", access: "premium_only" },
  { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", rate: "x51", access: "premium_only" },
  { id: "gpt-oss-20b", name: "GPT-OSS 20B", rate: "x0.2", access: "free" },
  { id: "hy4-flash", name: "Hy4 Flash", rate: "x0.2", access: "free" },
  { id: "inkling-2-mini", name: "Inkling 2 Mini", rate: "x0.5", access: "premium_only" },
  { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro", rate: "x15", access: "premium_only" },
  { id: "ling-3.0-flash", name: "Ling 3.0 Flash", rate: "x0.1", access: "free" },
  { id: "ling-3.1-flash", name: "Ling 3.1 Flash", rate: "x0.3", access: "free" },
  { id: "mimo-v2.6-flash", name: "MiMo V2.6 Flash", rate: "x0.6", access: "premium_only" },
  { id: "qwen3.5-35b-darkbloom", name: "Qwen3.5 35B (Darkbloom)", rate: "x1.6", access: "premium_only" },
  { id: "qwen3.6-plus-uncensored", name: "Qwen 3.6 Plus Uncensored · Defense", rate: "x24", access: "premium_only" },
  { id: "qwen3.7-flash", name: "Qwen 3.7 Flash", rate: "x0.7", access: "free" },
  { id: "qwen4-35b-a3b", name: "Qwen 4 35B A3B", rate: "x0.3", access: "premium_only" },
  { id: "solar-mini-4", name: "Solar Mini 4", rate: "x0.3", access: "free" },
  { id: "solar-pro-4", name: "Solar Pro 4", rate: "x0.9", access: "premium_only" },
  { id: "ultra-ultra-fast-credits", name: "Ultra Ultra Fast (credits)", rate: "x2.6", access: "premium_only" },
  { id: "uncensored-1.2", name: "Uncensored 1.2 · Defense", rate: "x24", access: "premium_only" },
])

// Verified real context/output values (2026-12-18): https://freepi.ai/models/compare.md,
// cross-checked per model via /client-version stats_id against OpenRouter /api/v1/models.
// The other 12 catalog models have no public context/output values; their limit is omitted
// rather than guessed (the CLI's 200000/32768 are prompt/compaction budgets, not model windows).
export const MODEL_LIMITS = Object.freeze({
  "deepseek-v4.1-flash": Object.freeze({ context: 1_048_576, output: 393_216 }),
  "glm-5.3-flash": Object.freeze({ context: 1_048_576, output: 943_718 }),
  "amazon-ergo-1.0": Object.freeze({ context: 1_048_576, output: 131_072 }),
  "deepseek-v4-pro": Object.freeze({ context: 1_048_576, output: 393_216 }),
  "gemini-4-carbon": Object.freeze({ context: 1_048_576, output: 943_718 }),
  "gemini-4-hydrogen": Object.freeze({ context: 1_048_576, output: 943_718 }),
  "gemini-4-neon": Object.freeze({ context: 1_048_576, output: 943_718 }),
  "glm-5.4": Object.freeze({ context: 1_048_576, output: 943_718 }),
  "gpt-6.2-astra": Object.freeze({ context: 1_050_000, output: 128_000 }),
  "gpt-6.3-astra": Object.freeze({ context: 1_050_000, output: 128_000 }),
  "hy4-flash": Object.freeze({ context: 1_048_576, output: 65_536 }),
  "inkling-2-mini": Object.freeze({ context: 1_048_576, output: 943_718 }),
  "kimi-k3.1-pro": Object.freeze({ context: 1_048_576, output: 693_000 }),
  "ling-3.1-flash": Object.freeze({ context: 1_048_576, output: 262_144 }),
  "mimo-v2.6-flash": Object.freeze({ context: 1_048_576, output: 131_072 }),
  "qwen3.7-flash": Object.freeze({ context: 1_000_000, output: 65_536 }),
  "qwen4-35b-a3b": Object.freeze({ context: 1_048_576, output: 65_536 }),
  "gpt-oss-20b": Object.freeze({ context: 131_072, output: 117_964 }),
  "ling-3.0-flash": Object.freeze({ context: 262_144, output: 32_768 }),
  "solar-pro-4": Object.freeze({ context: 524_288, output: 131_072 }),
})

function positiveInt(value) {
  if (value === null || value === undefined || value === "") return undefined
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.round(number) : undefined
}

function contextTagOf(context) {
  return `${Math.round(context / 1000)}K`
}

// Cut a tag to at most maxLength UTF-16 code units without splitting a surrogate pair.
// When an ellipsis is requested it is reserved inside maxLength.
function truncateTag(text, maxLength, ellipsis = "") {
  const value = String(text ?? "")
  if (maxLength <= 0) return ""
  if (value.length <= maxLength) return value
  const limit = maxLength - ellipsis.length
  if (limit <= 0) return ellipsis.slice(0, maxLength)
  let out = ""
  for (const char of value) {
    if (out.length + char.length > limit) break
    out += char
  }
  return `${out}${ellipsis}`
}

// Merge an existing model tag under the context K tag without exceeding 16 characters.
// Example: "131K" + "Free" -> "131K · Free"; longer tags are cut to fit with an ellipsis.
// Without a context tag the existing tag is still bounded to 16 characters.
export function mergeModelTag(contextTag, existingTag) {
  const context = String(contextTag ?? "").trim()
  const base = String(existingTag ?? "").trim()
  const clip = (value, maxLength) => truncateTag(value, maxLength, value.length > maxLength ? "…" : "")
  if (!context) return clip(base, MODEL_TAG_MAX_LENGTH)
  if (!base || base === context) return clip(context, MODEL_TAG_MAX_LENGTH)
  const full = `${context} · ${base}`
  if (full.length <= MODEL_TAG_MAX_LENGTH) return full
  const prefix = `${context} · `
  const room = MODEL_TAG_MAX_LENGTH - prefix.length
  if (room <= 0) return clip(context, MODEL_TAG_MAX_LENGTH)
  return `${prefix}${truncateTag(base, room, "…")}`
}

function effortList(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    const text = String(item ?? "").trim()
    if (text && !out.includes(text)) out.push(text)
  }
  return out
}

export function modelEntry(def) {
  const rawId = def.id
  const id = publicModelIdOf(rawId)
  const apiId = apiModelIdOf(rawId)
  const inputs = Array.isArray(def.inputs)
    ? def.inputs
    : (MODEL_INPUTS[rawId] ?? MODEL_INPUTS[apiId] ?? ["text"])
  const flags = {
    text: inputs.includes("text"),
    image: inputs.includes("image"),
    audio: inputs.includes("audio"),
    video: inputs.includes("video"),
    pdf: inputs.includes("pdf"),
  }
  const attachment = flags.image || flags.audio || flags.video || flags.pdf
  const efforts = effortList(def.efforts)
  const reasoning = def.reasoning !== false
  const tools = def.tools !== false
  const measured = MODEL_LIMITS[rawId] ?? MODEL_LIMITS[apiId] ?? MODEL_LIMITS[id] ?? {}
  const rawContext = positiveInt(def.context) ?? positiveInt(measured.context)
  const rawOutput = positiveInt(def.output) ?? positiveInt(measured.output)
  const limit = {}
  let contextTag = ""
  if (rawContext !== undefined) {
    if (rawContext >= CONTEXT_NORMALIZED_LIMIT) {
      limit.context = CONTEXT_NORMALIZED_LIMIT
    } else {
      limit.context = rawContext
      contextTag = contextTagOf(rawContext)
    }
  }
  if (rawOutput !== undefined) limit.output = rawOutput
  const tag = mergeModelTag(contextTag, def.tag)
  const name = PUBLIC_MODEL_IDS[rawId]?.name ?? PUBLIC_MODEL_NAMES[id] ?? PUBLIC_MODEL_NAMES[rawId] ?? def.name ?? id

  return {
    id,
    name,
    api: { id: apiId, url: BASE, npm: SDK },
    status: "active",
    free: def.free === true,
    ...(def.rate ? { rate: def.rate } : {}),
    ...(def.access ? { access: def.access } : {}),
    ...(def.default ? { default: true } : {}),
    ...(Object.keys(limit).length > 0 ? { limit } : {}),
    ...(tag ? { tag } : {}),
    tool_call: tools,
    toolcall: tools,
    attachment,
    modalities: { input: [...inputs], output: ["text"] },
    ...(reasoning && efforts.length > 0
      ? { variants: Object.fromEntries(efforts.map((effort) => [effort, { reasoningEffort: effort }])) }
      : {}),
    capabilities: {
      temperature: true,
      reasoning,
      toolcall: tools,
      attachment,
      efforts: [...efforts],
      input: { ...flags },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  }
}

function modelEntries() {
  const out = {}
  for (const def of MODEL_DEFS) {
    const entry = modelEntry(def)
    out[entry.id] = entry
  }
  return out
}

export function modelsForConfig() {
  return modelEntries()
}

export const modelsForProvider = modelsForConfig

function withoutInternalFields(entry) {
  const { access: _access, default: _default, ...rest } = entry
  return { ...rest, api: { ...rest.api, url: INFERENCE_BASE } }
}

/**
 * Build model entries from the official Inference API `GET /v1/models` id list.
 * Known ids reuse the static model metadata/limits; unknown ids fall back to a minimal entry.
 * Only the chosen default model gets `default: true`. Internal `access` is stripped.
 */
export function modelsFromInferenceIds(ids, { defaultId = OFFICIAL_API_MODEL_ID } = {}) {
  const unique = []
  for (const item of Array.isArray(ids) ? ids : []) {
    const id = String(typeof item === "string" ? item : item?.id ?? "").trim()
    if (id && !unique.includes(id)) unique.push(id)
  }
  if (unique.length === 0) unique.push(OFFICIAL_API_MODEL_ID)
  const chosenPublic = publicModelIdOf(defaultId || unique[0])
  const out = {}
  for (const rawId of unique) {
    const publicId = publicModelIdOf(rawId)
    const def = MODEL_DEFS.find((item) => item.id === rawId || publicModelIdOf(item.id) === publicId)
    const entry = def ? modelEntry(def) : modelEntry({ id: rawId, name: rawId, free: false })
    const clean = withoutInternalFields(entry)
    if (clean.id === chosenPublic) clean.default = true
    out[clean.id] = clean
  }
  return out
}

/** Static fallback for API-key auth: only the official Inference API model. */
export function modelsForApiKey() {
  return modelsFromInferenceIds([OFFICIAL_API_MODEL_ID], { defaultId: OFFICIAL_API_MODEL_ID })
}

export function stripModelPrefix(model) {
  const raw = String(model ?? "").trim()
  return raw.startsWith(`${PROVIDER}/`) ? raw.slice(PROVIDER.length + 1) : raw
}

export function publicModelIdOf(value) {
  const raw = stripModelPrefix(value)
  if (!raw) return ""
  const lower = raw.toLowerCase()
  for (const [rawId, info] of Object.entries(PUBLIC_MODEL_IDS)) {
    if (lower === rawId.toLowerCase() || lower === String(info.id).toLowerCase()) return info.id
  }
  return raw
}

export function apiModelIdOf(value) {
  const raw = stripModelPrefix(value)
  if (!raw) return ""
  if (API_MODEL_IDS[raw]) return API_MODEL_IDS[raw]
  const lower = raw.toLowerCase()
  for (const [rawId, info] of Object.entries(PUBLIC_MODEL_IDS)) {
    if (lower === rawId.toLowerCase() || lower === String(info.id).toLowerCase()) return rawId
  }
  return raw
}
