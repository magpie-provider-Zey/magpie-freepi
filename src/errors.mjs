import { activeClientVersion } from "./provider.mjs"
import { redactText } from "./redact.mjs"
import { extractFreepiNote } from "./freepi-note.mjs"

export const CODES = Object.freeze({
  signInRequired: "sign_in_required",
  sessionExpired: "session_expired",
  invalidRequest: "invalid_request",
  rateLimited: "rate_limited",
  accountCooldown: "account_cooldown",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  streamIdleTimeout: "stream_idle_timeout",
  streamFirstChunkTimeout: "stream_first_chunk_timeout",
  streamError: "stream_error",
  clientCanceled: "client_canceled",
  upstreamError: "upstream_error",
  internalError: "internal_error",
  notImplemented: "not_implemented",
  apiKeyRequired: "api_key_required",
})

export const HINT_TEXTS = Object.freeze({
  auth_expired: "free-pi 登录态失效或凭据被拒：请重新登录 free-pi。",
  insufficient_credits: "free-pi 积分或免费额度不足：等待额度刷新，或切换到有积分的账号。",
  ads_required:
    "上游要求先看广告保活：如果关闭了广告保活（ads_keepalive），请重新打开，或用官方 CLI 手动看一次广告后再试。",
  consent_required: "尚未同意 free-pi 条款：请重新登录（设备码登录会自动提交 consent）。",
  credits_required: "该模型需要积分或特定账号档位（young 账号会 403）：换账号或换模型。",
  conversation_ownership:
    "这段对话由另一个 free-pi 账号开启，上游禁止换账号续聊：请回到原账号继续，或新开一段对话；一个账号只给一个人用，不要在同一路由分组里混用多个 free-pi 账号。",
  forbidden: "上游拒绝（403）：可能触发风控、内容过滤或账号受限；稍后再试，不要并发重试。",
  model_unavailable: "模型或接口不存在：请刷新模型列表后重新选择；若目录仍列出该模型，可能上游已下线。",
  concurrent_session: "同一账号已有会话冲突：409 时插件已尝试释放一次会话并重试；仍失败或 429 时由宿主换账号或稍后重试。",
  get upgrade_required() {
    return `客户端版本过旧：当前插件发送 x-client-version ${activeClientVersion()}。请更新插件（src/provider.mjs 的 CLIENT_VERSION）后重试。`
  },
  unofficial_client:
    "上游把当前会话 id 判成了非官方客户端（unofficial Freepi client）：插件已换新会话 id 重试一次；仍失败说明上游改了风控规则，请稍后再试或更新插件。",
  rate_limited: "上游限流或账号被占用：按 Retry-After 等待，或换账号重试。",
  upstream_error: "上游服务异常（5xx）：可稍后重试或换账号；插件不做本地重试。",
  bad_request: "上游拒绝了请求参数（400/422）：检查请求体与模型参数。",
  api_key_required:
    "free-pi 旧接口（api.freepi.ai）只允许 Freepi 自家应用：请到 https://freepi.ai/dashboard/api 创建免费 API Key，在插件里改用「API Key」登录；官方新 base URL 为 https://inference.freepi.ai/v1，模型用 deepseek-v4.1-flash。",
})

export const NOTE_ERROR_STATUS = 403

function sanitizedNote(original) {
  return redactText(String(original ?? "").trim()).slice(0, 1200)
}

/** OpenAI-shaped error payload used when an upstream 2xx body is the Freepi endpoint notice. */
export function noteErrorPayload(original = "") {
  const sanitized = sanitizedNote(original)
  return {
    error: {
      message: sanitized
        ? `free-pi 旧接口返回 API Key 限制提示（已拦截，不作为模型回答）：${sanitized}`
        : "free-pi 旧接口要求 API Key（已拦截上游提示，不作为模型回答）。",
      type: "upstream_error",
      code: CODES.apiKeyRequired,
      status: NOTE_ERROR_STATUS,
      hint: HINT_TEXTS.api_key_required,
    },
    hint: HINT_TEXTS.api_key_required,
    ...(sanitized ? { upstream_message: sanitized } : {}),
  }
}

export function noteErrorResponse(original = "") {
  return new Response(JSON.stringify(noteErrorPayload(original)), {
    status: NOTE_ERROR_STATUS,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-freepi-error-kind": "api_key_required",
    },
  })
}

export class ApiError extends Error {
  constructor(message, { status = 0, code = "" } = {}) {
    super(String(message ?? ""))
    this.name = "ApiError"
    this.status = status
    this.code = code
  }
}

export function codeOfBody(data) {
  const code = data?.code ?? data?.error?.code
  return code === null || code === undefined ? "" : String(code)
}

export function messageOfBody(data) {
  const message = data?.message || data?.error?.message
  return message ? String(message) : ""
}

export function upstreamTextOf(res) {
  const message = messageOfBody(res?.data)
  if (message) return redactText(message)
  return redactText(String(res?.text ?? "").trim())
}

export function detailOf(res, limit = 160) {
  const message = upstreamTextOf(res)
  return message ? ` · ${message.slice(0, limit)}` : ""
}

export function upstreamFailure(label, res) {
  return new ApiError(`${label}：HTTP ${res?.status ?? 0}${detailOf(res)}`, {
    status: Number(res?.status) || 502,
    code: CODES.upstreamError,
  })
}

const SIGN_IN_WORDS = /^(?:unauthorized|unauthenticated|session[_\s-]?(?:expired|invalid|not[_\s-]?found)|token[_\s-]?(?:expired|invalid|revoked)|invalid[_\s-]?(?:session|token|api[_\s-]?key)|api[_\s-]?key[_\s-]?(?:invalid|expired|revoked)|login[_\s-]?required|not[_\s-]?logged[_\s-]?in)$/i
const SIGN_IN_TEXT = /登录(?:已)?失效|登录态?(?:已)?过期|未登录|请重新登录|会话(?:已)?(?:失效|过期)|(?:session|token|login|sign[-_ ]?in)[_\s-]*(?:expired|invalid|not[\s_-]?found|revoked)|(?:expired|invalid)[_\s-]*(?:session|token)|unauthorized[_\s-]*session|invalid[_\s-]*api[_\s-]*key/i

export function signInExpiredEvidence(data, text = "") {
  const fields = []
  if (data && typeof data === "object") {
    const err = data.error
    if (typeof err === "string") fields.push(err)
    else if (err && typeof err === "object") fields.push(err.code, err.message, err.type)
    fields.push(data.code, data.message, data.error_description, data.detail)
  }
  for (const field of fields) {
    if (typeof field === "string" && SIGN_IN_WORDS.test(field.trim())) return true
  }
  const message = fields.filter((field) => typeof field === "string").join(" ")
  return SIGN_IN_TEXT.test(message) || SIGN_IN_TEXT.test(String(text ?? ""))
}

/** Classify a non-2xx upstream response into a stable kind + Chinese hint (never rewrites status/headers). */
export function classifyUpstream(status, data, text = "") {
  const legacyNote = extractFreepiNote(data, text)
  if (legacyNote) return { kind: "api_key_required", hint: HINT_TEXTS.api_key_required }

  const code = codeOfBody(data).toLowerCase()
  const message = messageOfBody(data) || String(text ?? "")
  const combined = `${code} ${message}`.toLowerCase()

  if (code === "ads_required") return { kind: "ads_required", hint: HINT_TEXTS.ads_required }
  if (code === "consent_required") return { kind: "consent_required", hint: HINT_TEXTS.consent_required }
  if (/unofficial\s+(?:freepi|free-?pi)\s+client/iu.test(message)) {
    return { kind: "unofficial_client", hint: HINT_TEXTS.unofficial_client }
  }
  if (
    status === 426 ||
    code === "upgrade_required" ||
    /below the required minimum|out of date|upgrade required|客户端版本/u.test(combined)
  ) {
    return { kind: "upgrade_required", hint: HINT_TEXTS.upgrade_required }
  }
  if (code === "model_requires_credits" || code === "premium_allowance" || code === "reward_required") {
    return { kind: "credits_required", hint: HINT_TEXTS.credits_required }
  }
  if (/belongs to another\s+(?:free-?pi|freepi)\s+account/iu.test(message)) {
    return { kind: "conversation_ownership", hint: HINT_TEXTS.conversation_ownership }
  }
  if (status === 401 || code === "unauthorized" || code === "session_expired") {
    return { kind: "auth_expired", hint: HINT_TEXTS.auth_expired }
  }
  if (status === 402) return { kind: "insufficient_credits", hint: HINT_TEXTS.insufficient_credits }
  if (status === 403) return { kind: "forbidden", hint: HINT_TEXTS.forbidden }
  if (status === 404) return { kind: "model_unavailable", hint: HINT_TEXTS.model_unavailable }
  if (status === 409 || code === "concurrent_session") {
    return { kind: "concurrent_session", hint: HINT_TEXTS.concurrent_session }
  }
  if (status === 429 || code === "concurrent") return { kind: "rate_limited", hint: HINT_TEXTS.rate_limited }
  if (status >= 500) return { kind: "upstream_error", hint: HINT_TEXTS.upstream_error }
  if (status === 400 || status === 422) return { kind: "bad_request", hint: HINT_TEXTS.bad_request }
  return { kind: "", hint: "" }
}

export function asApiError(error) {
  if (error instanceof ApiError) return error
  const message = error?.message ?? String(error ?? "插件内部错误")
  if (error?.name === "AbortError" || error?.name === "TimeoutError") {
    return new ApiError(`上游等待超时：${redactText(message)}`, { status: 504, code: CODES.upstreamTimeout })
  }
  return new ApiError(redactText(message), { status: 502, code: CODES.internalError })
}

export function errorResponse(status, code, message, headers = {}) {
  const payload = {
    error: {
      message: redactText(String(message ?? "")),
      type: "upstream_error",
      code,
      status,
    },
  }
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}
