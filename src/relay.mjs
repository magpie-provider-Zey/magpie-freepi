import {
  AD_WAIT_MAX_MS,
  INFERENCE_ORIGIN,
  ORIGIN,
  PROVIDER,
  STREAM_FIRST_CHUNK_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
  activeClientVersion,
  apiModelIdOf,
  modelsForApiKey,
  modelsForProvider,
  publicModelIdOf,
  stripModelPrefix,
} from "./provider.mjs"
import {
  CODES,
  NOTE_ERROR_STATUS,
  asApiError,
  classifyUpstream,
  codeOfBody,
  errorResponse,
  signInExpiredEvidence,
} from "./errors.mjs"
import { isApiKeyAuth, rotateSessionId, sessionIdOf, tokenOf } from "./auth.mjs"
import { extractFreepiNote } from "./freepi-note.mjs"
import { redactText } from "./redact.mjs"
import { newTurnId } from "./ids.mjs"
import { rewriteServedModelResponse } from "./echo-model.mjs"
import { createCooldownGate, retryAfterMsOf, createSessionResetLimiter } from "./cooldown.mjs"
import { createPacingGate } from "./pacing.mjs"
import { filterModelsForAccount } from "./availability.mjs"

const MODELS_PATH = /\/models\/?$/u
const CHAT_PATH = /\/chat\/completions\/?$/u
const NETWORK_RETRIES = 1
const SESSION_RESET_WAIT_MAX_MS = 30_000

function modelsResponse(models = modelsForProvider()) {
  const data = Object.values(models).map((m) => ({
    id: m.id,
    object: "model",
    created: 0,
    owned_by: PROVIDER,
    name: m.name,
  }))
  return new Response(JSON.stringify({ object: "list", data }), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

async function readRequestBody(input, init) {
  const body = init?.body
  if (typeof body === "string") return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body))
  if (body && typeof body.getReader === "function") return await new Response(body).text()
  if (input instanceof Request) return await input.text()
  return ""
}

function bodyFingerprint(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`
}

// Wait advertised by a 409 concurrent_session: Retry-After header, then body retry_after_seconds
// or clears_at; 0 when upstream gave no clock (caller falls back to the retry delay).
function retryWaitMsOf(res, data, now) {
  const headerMs = retryAfterMsOf(res.headers, now)
  if (headerMs > 0) return headerMs
  const seconds = Number(data?.retry_after_seconds)
  if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000)
  const clearsAt = Date.parse(String(data?.clears_at ?? ""))
  if (Number.isFinite(clearsAt)) {
    const left = clearsAt - now()
    if (left > 0) return left
  }
  return 0
}

// Conservative field spelling normalization: only map spellings the upstream may not accept
// when the target key is absent; unknown fields and already-present keys stay untouched.
function normalizeChatBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false
  let changed = false
  if (Array.isArray(body.messages)) {
    const hasSystem = body.messages.some((message) => message && typeof message === "object" && message.role === "system")
    if (!hasSystem) {
      for (const message of body.messages) {
        if (!message || typeof message !== "object" || Array.isArray(message)) continue
        if (message.role === "developer") {
          message.role = "system"
          changed = true
        }
      }
    }
  }
  if (body.max_completion_tokens !== undefined && body.max_completion_tokens !== null && body.max_tokens === undefined) {
    body.max_tokens = body.max_completion_tokens
    delete body.max_completion_tokens
    changed = true
  }
  return changed
}

function timeoutMessage(err) {
  const raw = String(err?.message ?? "")
  const detail = raw.replace(/^(?:上游等待超时|等待 free-pi 超时)\s*[：:]\s*/u, "").trim()
  return detail ? `等待 free-pi 超时：${detail}` : "等待 free-pi 超时"
}

function cooldownResponse(remainingMs) {
  const seconds = Math.max(1, Math.ceil(remainingMs / 1000))
  return errorResponse(
    429,
    CODES.accountCooldown,
    `free-pi 账号冷却中：请等待 ${seconds} 秒后再试（上游限制后的本地冷却，期间不发请求）。`,
    { "retry-after": String(seconds) },
  )
}

function shouldDecorate(status, info) {
  if ([400, 402, 403, 404, 409, 422, 426, 429].includes(status) || status >= 500) return true
  return ["ads_required", "consent_required", "upgrade_required", "unofficial_client", "credits_required", "api_key_required", "bad_request"].includes(info?.kind)
}

function redactErrorData(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data
  const out = { ...data }
  for (const key of ["message", "detail", "error_description", "upstream_message"]) {
    if (typeof out[key] === "string") out[key] = redactText(out[key])
  }
  if (out.error && typeof out.error === "object" && !Array.isArray(out.error)) {
    out.error = { ...out.error }
    if (typeof out.error.message === "string") out.error.message = redactText(out.error.message)
  }
  return out
}

async function inspectError(res) {
  const text = await res.clone().text().catch(() => "")
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  return { text, data, ...classifyUpstream(res.status, data, text) }
}

function withUpstreamModel(res, upstreamModel) {
  if (!upstreamModel) return res
  const headers = new Headers(res.headers)
  headers.set("x-magpie-error-model", upstreamModel)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

function decorateError(res, { signIn = "", info, upstreamModel = "" }) {
  const headers = new Headers(res.headers)
  if (signIn) headers.set("x-magpie-sign-in", signIn)
  if (info?.kind) headers.set("x-freepi-error-kind", info.kind)
  if (upstreamModel) headers.set("x-magpie-error-model", upstreamModel)
  if (info?.hint && info.data && typeof info.data === "object" && !Array.isArray(info.data)) {
    const data = redactErrorData(info.data)
    if (typeof data.hint !== "string" || data.hint === "") data.hint = info.hint
    if (upstreamModel && data.model === undefined) data.model = upstreamModel
    if (data.error && typeof data.error === "object" && !Array.isArray(data.error)) {
      data.error = { ...data.error }
      if (typeof data.error.hint !== "string" || data.error.hint === "") data.error.hint = info.hint
      if (upstreamModel && data.error.model === undefined) data.error.model = upstreamModel
    }
    headers.delete("content-length")
    headers.delete("content-encoding")
    return new Response(JSON.stringify(data), { status: res.status, statusText: res.statusText, headers })
  }
  if (info?.kind === "api_key_required" && typeof info.text === "string" && info.text.trim()) {
    headers.delete("content-length")
    headers.delete("content-encoding")
    return new Response(redactText(info.text), { status: res.status, statusText: res.statusText, headers })
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

async function passThrough(res, { cooldownGate, token, refillAt = "", upstreamModel = "" } = {}) {
  const status = res.status

  if (status === 401) {
    const text = await res.clone().text().catch(() => "")
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!signInExpiredEvidence(data, text)) {
      const note = extractFreepiNote(data, text)
      if (!note) return withUpstreamModel(res, upstreamModel)
      return decorateError(res, { info: { text, data, ...classifyUpstream(status, data, text) }, upstreamModel })
    }
    const headers = new Headers(res.headers)
    headers.set("x-magpie-sign-in", "expired")
    if (upstreamModel) headers.set("x-magpie-error-model", upstreamModel)
    return new Response(res.body, { status, statusText: res.statusText, headers })
  }

  const info = await inspectError(res)
  if (info.kind !== "api_key_required") {
    cooldownGate?.noteFailure(token, status, res.headers, { code: codeOfBody(info.data), refillAt })
  }
  const signIn = status === 402 ? "kept" : ""

  if (!shouldDecorate(status, info)) {
    const headers = new Headers(res.headers)
    if (signIn) headers.set("x-magpie-sign-in", signIn)
    if (upstreamModel) headers.set("x-magpie-error-model", upstreamModel)
    if (!signIn && !upstreamModel) return res
    return new Response(res.body, { status, statusText: res.statusText, headers })
  }
  return decorateError(res, { signIn, info, upstreamModel })
}

export function createRelay({
  getAuth,
  client,
  adKeeper,
  catalogReader,
  inferenceCatalogReader,
  catalogStore,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  retryDelayMs = 600,
  retryJitterMs = 300,
  random = Math.random,
  now = () => Date.now(),
  pacing,
  cooldownGate,
  sessionResetLimiter,
  usageReader,
  adsEnabled = () => true,
  adWaitMs = AD_WAIT_MAX_MS,
  idleTimeoutMs = STREAM_IDLE_TIMEOUT_MS,
  firstChunkTimeoutMs = STREAM_FIRST_CHUNK_TIMEOUT_MS,
} = {}) {
  if (typeof getAuth !== "function") throw new Error("createRelay 需要 getAuth")
  if (!client) throw new Error("createRelay 需要 client")

  const gate = pacing ?? createPacingGate({ now, sleep: sleepImpl, random })
  const cooldown = cooldownGate ?? createCooldownGate({ now })
  const resetLimiter = sessionResetLimiter ?? createSessionResetLimiter({ now })

  function retryDelay() {
    const jitter = retryJitterMs > 0 ? Math.floor(Math.min(Math.max(random(), 0), 1) * retryJitterMs) : 0
    return Math.max(0, retryDelayMs) + jitter
  }

  async function discard(res) {
    try {
      await res.body?.cancel?.()
    } catch {
    }
  }

  async function send({ auth, token, bodyText, stream, signal, turnId, model, upstreamModel = "", apiKeyMode }) {
    // API-key mode calls the official Inference API: documented auth is Authorization: Bearer
    // only, with no legacy CLI headers. Legacy OAuth mode keeps the CLI-matched headers.
    const chatHeaders = () => (apiKeyMode ? {} : {
      "x-session-id": adKeeper?.sessionFor(auth) || sessionIdOf(auth, token),
      "x-client-version": activeClientVersion(),
      "x-ad-context": "none",
      "x-turn-id": turnId || newTurnId(),
    })
    const origin = apiKeyMode ? INFERENCE_ORIGIN : ORIGIN
    let networkAttempts = 0
    let resetUsed = false
    let adsRetryUsed = false
    let unofficialRetryUsed = false
    while (true) {
      const cooling = cooldown.remaining(token)
      if (cooling > 0) return cooldownResponse(cooling)
      let res
      try {
        await gate.acquire(token)
        res = await client.chat({ token, bodyText, stream, signal, headers: chatHeaders(), origin })
      } catch (error) {
        const err = asApiError(error)
        if (signal?.aborted) {
          return errorResponse(499, CODES.clientCanceled, "客户端已取消请求")
        }
        if (err.status === 504) {
          return errorResponse(504, CODES.upstreamTimeout, timeoutMessage(err))
        }
        if (networkAttempts < NETWORK_RETRIES) {
          networkAttempts += 1
          await sleepImpl(retryDelay())
          continue
        }
        return errorResponse(503, CODES.upstreamUnavailable, `连接 free-pi 失败：${err.message}`)
      }
      networkAttempts = 0
      if (res.status >= 200 && res.status < 300) {
        let noteHit = false
        let response
        try {
          response = await rewriteServedModelResponse(res, model, stream, {
            idleTimeoutMs,
            firstChunkTimeoutMs,
            onNote: () => {
              noteHit = true
              cooldown.noteFailure(token, NOTE_ERROR_STATUS, null, { code: CODES.apiKeyRequired })
            },
          })
        } catch (error) {
          return errorResponse(502, CODES.upstreamError, `处理 free-pi 响应失败：${error?.message ?? error}`)
        }
        if (!noteHit) cooldown.noteSuccess(token)
        return response
      }

      // 426 unofficial-client: the upstream rejects the x-session-id value it already knows;
      // rotate to a fresh session id once and retry (a genuine version gate keeps the 426).
      if (!apiKeyMode && res.status === 426 && !unofficialRetryUsed) {
        const kind = (await inspectError(res)).kind
        if (kind === "unofficial_client") {
          unofficialRetryUsed = true
          await discard(res)
          if (typeof adKeeper?.rotateSession === "function") adKeeper.rotateSession(auth)
          else rotateSessionId(auth, token)
          continue
        }
      }

      // 409 concurrent_session: at most one /session/reset per account per interval, then retry once
      // after the advertised wait (falling back to the network retry delay).
      if (!apiKeyMode && res.status === 409 && typeof client.sessionReset === "function" && !resetUsed) {
        const info = await inspectError(res)
        const code = codeOfBody(info.data).toLowerCase()
        if (code === "concurrent_session" && resetLimiter.take(token)) {
          resetUsed = true
          await discard(res)
          try {
            await client.sessionReset(token)
          } catch {
          }
          const wait = retryWaitMsOf(res, info.data, now)
          await sleepImpl(wait > 0 ? Math.min(wait, SESSION_RESET_WAIT_MAX_MS) : retryDelay())
          continue
        }
      }

      // 403 ads_required: watch one ad now (next + impression), then retry once per request.
      if (!apiKeyMode && res.status === 403 && !adsRetryUsed && adsEnabled() && adKeeper && typeof adKeeper.force === "function") {
        const kind = (await inspectError(res)).kind
        if (kind === "ads_required") {
          adsRetryUsed = true
          let forced = null
          try {
            forced = await adKeeper.force(auth)
          } catch {
          }
          if (forced?.ok === true) {
            await discard(res)
            // Ad flow may have taken a while: respect any cooldown the same account picked up meanwhile.
            const cooling = cooldown.remaining(token)
            if (cooling > 0) return cooldownResponse(cooling)
            continue
          }
        }
      }

      const refillAt = res.status === 402 && typeof usageReader?.refillAt === "function"
        ? await Promise.resolve(usageReader.refillAt(auth)).then((value) => String(value ?? ""), () => "")
        : ""
      return await passThrough(res, { cooldownGate: cooldown, token, refillAt, upstreamModel })
    }
  }

  return async function relayFetch(input, init) {
    let auth
    try {
      auth = await getAuth()
    } catch (error) {
      return errorResponse(503, CODES.upstreamUnavailable, `读取 free-pi 登录态失败：${error?.message ?? error}`)
    }

    const token = tokenOf(auth)
    if (!token) return errorResponse(401, CODES.signInRequired, "还没有登录 free-pi")
    const apiKeyMode = isApiKeyAuth(auth)

    const url = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : (input?.url ?? "")
    const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    const path = String(url).split("?")[0]

    if (MODELS_PATH.test(path) && method === "GET") {
      if (apiKeyMode) {
        const live = inferenceCatalogReader ? await inferenceCatalogReader.read(auth).catch(() => null) : null
        return modelsResponse(live && Object.keys(live).length > 0 ? live : modelsForApiKey())
      }
      const models = catalogReader ? await catalogReader.read(auth).catch(() => null) : null
      const source = models && Object.keys(models).length > 0 ? models : (catalogStore?.current?.() ?? modelsForProvider())
      let account = {}
      if (usageReader && typeof usageReader.account === "function") {
        try {
          account = await usageReader.account(auth)
        } catch {
        }
      }
      return modelsResponse(filterModelsForAccount(source, account))
    }

    if (!CHAT_PATH.test(path) || method !== "POST") {
      return errorResponse(
        501,
        CODES.notImplemented,
        `该端点没有实现：${method} ${url}。本插件只提供 /chat/completions 与 /models。`,
      )
    }

    const text = await readRequestBody(input, init)
    let body
    try {
      body = text ? JSON.parse(text) : {}
    } catch {
      return errorResponse(400, CODES.invalidRequest, `请求体不是合法 JSON（共 ${String(text).length} 字符）`)
    }

    const rawModel = body?.model
    const requested = stripModelPrefix(String(rawModel ?? "").trim())
    const publicModel = publicModelIdOf(requested)
    const model = apiModelIdOf(requested)
    if (!model) return errorResponse(400, CODES.invalidRequest, "请求里没有 model")
    let bodyChanged = false
    if (rawModel !== model) {
      body.model = model
      bodyChanged = true
    }
    if (normalizeChatBody(body)) bodyChanged = true
    const bodyText = bodyChanged ? JSON.stringify(body) : text

    const stream = body.stream === true
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)

    const cooling = cooldown.remaining(token)
    if (cooling > 0) return cooldownResponse(cooling)

    const messages = Array.isArray(body?.messages) ? body.messages : []
    const lastRole = String(messages[messages.length - 1]?.role ?? "")
    const userTurn = messages.length === 0 || lastRole === "user"

    let turnId = ""
    if (!apiKeyMode && adKeeper && adsEnabled()) {
      try {
        turnId = userTurn
          ? await adKeeper.noteUserTurn(auth, { fingerprint: bodyFingerprint(bodyText) })
          : adKeeper.turnIdFor(auth)
      } catch {
      }
      // Same-account serialization: finish this turn's ad flow before sending chat.
      if (userTurn && typeof adKeeper.waitForIdle === "function") {
        try {
          await adKeeper.waitForIdle(auth, { timeoutMs: adWaitMs })
        } catch {
        }
      }
    }
    if (!turnId && !apiKeyMode) turnId = newTurnId()

    try {
      return await send({ auth, token, bodyText, stream, signal, turnId, model: publicModel, upstreamModel: model, apiKeyMode })
    } catch (error) {
      const err = asApiError(error)
      return errorResponse(err.status || 502, err.code || CODES.upstreamError, err.message)
    }
  }
}
