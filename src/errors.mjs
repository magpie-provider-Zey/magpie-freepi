export const CODES = Object.freeze({
  signInRequired: "sign_in_required",
  sessionExpired: "session_expired",
  invalidRequest: "invalid_request",
  rateLimited: "rate_limited",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  clientCanceled: "client_canceled",
  upstreamError: "upstream_error",
  internalError: "internal_error",
  notImplemented: "not_implemented",
})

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
  if (message) return message
  return String(res?.text ?? "").trim()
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

const SIGN_IN_WORDS = /^(?:unauthorized|unauthenticated|session[_\s-]?(?:expired|invalid|not[_\s-]?found)|token[_\s-]?(?:expired|invalid|revoked)|invalid[_\s-]?(?:session|token)|login[_\s-]?required|not[_\s-]?logged[_\s-]?in)$/i
const SIGN_IN_TEXT = /登录(?:已)?失效|登录态?(?:已)?过期|未登录|请重新登录|会话(?:已)?(?:失效|过期)|(?:session|token|login|sign[-_ ]?in)[_\s-]*(?:expired|invalid|not[\s_-]?found|revoked)|(?:expired|invalid)[_\s-]*(?:session|token)|unauthorized[_\s-]*session/i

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

export function asApiError(error) {
  if (error instanceof ApiError) return error
  const message = error?.message ?? String(error ?? "插件内部错误")
  if (error?.name === "AbortError" || error?.name === "TimeoutError") {
    return new ApiError(`上游等待超时：${message}`, { status: 504, code: CODES.upstreamTimeout })
  }
  return new ApiError(message, { status: 502, code: CODES.internalError })
}

export function errorResponse(status, code, message, headers = {}) {
  const payload = {
    error: {
      message: String(message ?? ""),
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
