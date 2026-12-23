import { randomBytes } from "node:crypto"

import { ORIGIN } from "./provider.mjs"
import { ApiError, CODES, detailOf, upstreamFailure } from "./errors.mjs"
import { redactText } from "./redact.mjs"

export function isApiKeyAuth(auth) {
  if (!auth) return false
  if (auth.type === "api") return true
  return Boolean(String(auth.key ?? "").trim()) && !String(auth.access ?? "").trim()
}

export function tokenOf(auth) {
  const value = isApiKeyAuth(auth) ? (auth?.key ?? auth?.access) : (auth?.access ?? auth?.key)
  return String(value ?? "").trim()
}

export function normalizeToken(raw) {
  return String(raw ?? "").trim().replace(/^Bearer\s+/iu, "")
}

export function jwtPayload(token) {
  const parts = String(token ?? "").trim().split(".")
  if (parts.length < 2) return null
  try {
    const b64 = parts[1].replace(/-/gu, "+").replace(/_/gu, "/")
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4)
    const bin = atob(padded)
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    const data = JSON.parse(new TextDecoder().decode(bytes))
    return data && typeof data === "object" ? data : null
  } catch {
    return null
  }
}

export function uidOf(auth, token = tokenOf(auth)) {
  return String(auth?.uid || jwtPayload(token)?.sub || "")
}

export function expiresAt(token, payload = jwtPayload(token)) {
  const exp = Number(payload?.exp)
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0
}

export function handleOf(me) {
  return String(me?.handle ?? "").trim()
}

const SESSION_CACHE_MAX = 128
const sessionByToken = new Map()

/**
 * Fresh random session id shaped like the official CLI's uuidv7 (8-4-4-4-12 hex):
 * 48-bit unix ms, version 7, RFC 4122 variant, 62 random bits.
 */
export function newSessionId(now = Date.now()) {
  const bytes = randomBytes(16)
  let ts = BigInt(Math.max(0, Number(now) || 0))
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = Number(ts & 0xffn)
    ts >>= 8n
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * Per-token x-session-id for this process. The upstream 426s an account-stable id it has
 * learned to recognize ("unofficial Freepi client"), so each process uses a random id the
 * way a fresh CLI launch does; the same id is shared by chat and ads for that account.
 */
export function sessionIdOf(auth, token = tokenOf(auth)) {
  const key = String(token ?? "")
  if (!key) return newSessionId()
  let sid = sessionByToken.get(key)
  if (!sid) {
    sid = newSessionId()
    if (sessionByToken.size >= SESSION_CACHE_MAX) sessionByToken.delete(sessionByToken.keys().next().value)
    sessionByToken.set(key, sid)
  }
  return sid
}

/** Replace the account's session id with a fresh one (used after a 426 unofficial-client rejection). */
export function rotateSessionId(auth, token = tokenOf(auth)) {
  const next = newSessionId()
  const key = String(token ?? "")
  if (key) {
    sessionByToken.delete(key)
    sessionByToken.set(key, next)
  }
  return next
}

/** Test-only: forget all cached session ids. */
export function resetSessionIds() {
  sessionByToken.clear()
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("登录已取消"), { name: "AbortError" }))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error("登录已取消"), { name: "AbortError" }))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

const LOGIN_PENDING_CODES = new Set(["authorization_pending", "pending", "slow_down"])
const LOGIN_TERMINAL_CODES = new Set(["expired_token", "access_denied", "invalid_grant"])
const LOGIN_TERMINAL_PATTERN = /(?:^|[^a-z0-9_])(expired_token|access_denied|invalid_grant)(?:$|[^a-z0-9_])/u
const LOGIN_MAX_EMPTY_RESPONSES = 2
const LOGIN_MAX_POLL_FAILURES = 6

function loginCodeOf(data) {
  if (!data || typeof data !== "object") return ""
  for (const value of [data.code, data.error]) {
    if (typeof value === "string" && value.trim()) return value.trim().toLowerCase()
    if (value && typeof value === "object") {
      for (const nested of [value.code, value.error]) {
        if (typeof nested === "string" && nested.trim()) return nested.trim().toLowerCase()
      }
    }
  }
  return ""
}

function loginMessageOf(data) {
  if (!data || typeof data !== "object") return ""
  const value = data.message
    ?? data.error_description
    ?? data.detail
    ?? (data.error && typeof data.error === "object" ? data.error.message : "")
  return typeof value === "string" ? value.trim() : ""
}

function loginTerminalToken(...values) {
  for (const value of values) {
    const text = String(value ?? "").trim().toLowerCase()
    if (!text) continue
    if (LOGIN_TERMINAL_CODES.has(text)) return text
    const match = LOGIN_TERMINAL_PATTERN.exec(text)
    if (match) return match[1]
  }
  return ""
}

function loginHasToken(value, token) {
  const text = String(value ?? "").trim().toLowerCase()
  if (!text) return false
  if (text === token) return true
  return new RegExp(`(?:^|[^a-z0-9_])${token}(?:$|[^a-z0-9_])`, "u").test(text)
}

function loginDetail(message) {
  const text = redactText(String(message ?? "").trim())
  return text ? `：${text.slice(0, 160)}` : ""
}

export async function startDeviceFlow({ client }) {
  const res = await client.deviceStart()
  if (res.status !== 200 || !res.data?.session_id) {
    throw new ApiError(
      `free-pi 设备码登录发起失败：HTTP ${res.status}${detailOf(res)}`,
      { status: res.status || 502, code: CODES.upstreamUnavailable },
    )
  }

  const d = res.data
  const sessionId = String(d.session_id)
  const intervalMs = Math.max(3, Number(d.interval) || 5) * 1000
  const expiresInMs = (Number(d.expires_in) || 15 * 60) * 1000

  return {
    sessionId,
    userCode: String(d.user_code ?? ""),
    verificationUri: String(d.verification_uri ?? ""),
    verificationUriComplete: String(d.verification_uri_complete || d.verification_uri || ""),
    intervalMs,
    expiresInMs,

    async waitForToken({ signal, sleepImpl = sleep, now = () => Date.now() } = {}) {
      const deadline = now() + expiresInMs
      let wait = intervalMs
      let networkErrors = 0
      let emptyResponses = 0
      let pollFailures = 0

      while (now() < deadline) {
        // Never sleep past the device-code deadline: a large retry_after must not outlive expires_in.
        const remaining = deadline - now()
        try {
          await sleepImpl(Math.min(wait, remaining), signal)
        } catch (error) {
          if (error?.name === "AbortError") throw new ApiError("登录已取消", { status: 499, code: CODES.signInRequired })
          throw error
        }
        if (now() >= deadline) break
        let r
        try {
          r = await client.deviceToken(sessionId, { signal })
        } catch (error) {
          if (error?.name === "AbortError") throw new ApiError("登录已取消", { status: 499, code: CODES.signInRequired })
          networkErrors += 1
          if (networkErrors >= 3) {
            throw new ApiError(`轮询登录状态失败：${redactText(error?.message ?? error)}`, {
              status: 503,
              code: CODES.upstreamUnavailable,
            })
          }
          continue
        }
        networkErrors = 0

        if (r.status === 200) {
          pollFailures = 0
          const data = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data : null
          if (!data) {
            emptyResponses += 1
            if (emptyResponses >= LOGIN_MAX_EMPTY_RESPONSES) {
              throw new ApiError("设备码登录轮询返回了无法识别的响应（HTTP 200 无 JSON 正文），请重新发起登录", {
                status: 502,
                code: CODES.upstreamError,
              })
            }
            continue
          }
          emptyResponses = 0
          if (data.token !== undefined && data.token !== null && String(data.token).trim() !== "") {
            return String(data.token)
          }

          const status = String(data.status ?? "").trim().toLowerCase()
          const code = loginCodeOf(data)
          const message = loginMessageOf(data)
          const retryAfter = Number(data.retry_after)
          if (Number.isFinite(retryAfter) && retryAfter > 0) {
            wait = Math.max(wait, Math.ceil(retryAfter * 1000))
          }

          if (
            loginHasToken(status, "consent_required") ||
            loginHasToken(code, "consent_required") ||
            loginHasToken(message, "consent_required")
          ) {
            throw new ApiError("设备码登录需要同意 free-pi 条款（consent_required），请重新发起登录", {
              status: 401,
              code: CODES.signInRequired,
            })
          }
          const terminal = loginTerminalToken(status, code, message)
          if (terminal) {
            throw new ApiError(`GitHub 授权未完成（${terminal}）`, { status: 401, code: CODES.signInRequired })
          }
          if (loginHasToken(status, "account_ceiling") || loginHasToken(code, "account_ceiling")) {
            throw new ApiError(`free-pi 账号额度已达上限（account_ceiling）${loginDetail(message)}`, {
              status: 429,
              code: CODES.rateLimited,
            })
          }
          if (status === "pending" || LOGIN_PENDING_CODES.has(code) || LOGIN_PENDING_CODES.has(status)) continue
          // 可解析的 JSON 对象但暂时没有待授权字段（例如空对象）：继续轮询到设备码过期。
          continue
        }

        const code = loginCodeOf(r.data)
        const message = loginMessageOf(r.data)
        if (code === "slow_down") {
          wait += 5_000
          continue
        }
        if (code === "authorization_pending" || code === "pending") continue
        const terminal = loginTerminalToken(code, message)
        if (terminal) {
          throw new ApiError(`GitHub 授权未完成（${terminal}）`, { status: 401, code: CODES.signInRequired })
        }
        if (code === "consent_required" || loginHasToken(message, "consent_required")) {
          throw new ApiError(`设备码登录需要同意 free-pi 条款（consent_required）${loginDetail(message)}`, {
            status: 401,
            code: CODES.signInRequired,
          })
        }
        if (code === "account_ceiling" || loginHasToken(message, "account_ceiling")) {
          throw new ApiError(`free-pi 账号额度已达上限（account_ceiling）${loginDetail(message)}`, {
            status: 429,
            code: CODES.rateLimited,
          })
        }
        if (r.status === 404) {
          throw new ApiError("设备码会话已失效，请重新发起登录", { status: 401, code: CODES.signInRequired })
        }
        pollFailures += 1
        if (pollFailures >= LOGIN_MAX_POLL_FAILURES) {
          throw new ApiError(`轮询登录状态失败：连续 ${pollFailures} 次 HTTP ${r.status}${loginDetail(message)}`, {
            status: 503,
            code: CODES.upstreamUnavailable,
          })
        }
      }
      throw new ApiError("设备码已过期，请重新发起登录", { status: 401, code: CODES.signInRequired })
    },
  }
}

export async function completeLogin(raw, { client, adKeeper } = {}) {
  const token = normalizeToken(raw)
  if (!token) throw new ApiError("登录凭据为空", { status: 400, code: CODES.invalidRequest })

  let res
  try {
    res = await client.me(token)
  } catch (error) {
    throw new ApiError(`连接 free-pi 失败：${redactText(error?.message ?? error)}`, {
      status: 503,
      code: CODES.upstreamUnavailable,
    })
  }

  if (res.status === 401 || res.status === 403) {
    throw new ApiError(`free-pi 登录失败：HTTP ${res.status}${detailOf(res)}`, {
      status: res.status,
      code: res.status === 401 ? CODES.sessionExpired : CODES.upstreamError,
    })
  }
  if (res.status !== 200 || !res.data) {
    throw upstreamFailure("读取 free-pi 账号信息失败", res)
  }

  const me = res.data
  const payload = jwtPayload(token)
  const handle = handleOf(me)
  const uid = String(me.user_id || payload?.sub || "")
  const auth = { access: token, uid }

  if (adKeeper) adKeeper.kick(auth)

  return {
    type: "success",
    access: token,
    refresh: "",
    expires: expiresAt(token, payload),
    ...(handle ? { accountId: handle } : {}),
    ...(uid ? { uid } : {}),
    metadata: {
      site: ORIGIN,
      ...(handle ? { handle } : {}),
      ...(uid ? { userId: uid } : {}),
      ...(me.tier ? { tier: me.tier } : {}),
    },
  }
}
