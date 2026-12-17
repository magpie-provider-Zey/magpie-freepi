import { CLIENT_VERSION, PROVIDER, modelsForProvider, stripModelPrefix } from "./provider.mjs"
import { CODES, asApiError, errorResponse, signInExpiredEvidence } from "./errors.mjs"
import { sessionIdOf, tokenOf } from "./auth.mjs"
import { newTurnId } from "./ids.mjs"

const MODELS_PATH = /\/models\/?$/u
const CHAT_PATH = /\/chat\/completions\/?$/u
const NETWORK_RETRIES = 1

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

function addSignIn(res, value) {
  const headers = new Headers(res.headers)
  headers.set("x-magpie-sign-in", value)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

async function passThrough(res) {
  if (res.status === 402) return addSignIn(res, "kept")
  if (res.status !== 401) return res
  const text = await res.clone().text().catch(() => "")
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!signInExpiredEvidence(data, text)) return res
  return addSignIn(res, "expired")
}

export function createRelay({
  getAuth,
  client,
  adKeeper,
  catalogReader,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  retryDelayMs = 600,
} = {}) {
  if (typeof getAuth !== "function") throw new Error("createRelay 需要 getAuth")
  if (!client) throw new Error("createRelay 需要 client")

  async function send({ auth, token, bodyText, stream, signal, turnId }) {
    const sessionId = adKeeper?.sessionFor(auth) || sessionIdOf(auth, token)
    const headers = {
      "x-session-id": sessionId,
      "x-client-version": CLIENT_VERSION,
      "x-ad-context": "none",
      "x-turn-id": turnId || newTurnId(),
    }
    let attempts = 0
    while (attempts <= NETWORK_RETRIES) {
      attempts += 1
      let res
      try {
        res = await client.chat({ token, bodyText, stream, signal, headers })
      } catch (error) {
        const err = asApiError(error)
        if (signal?.aborted) {
          return errorResponse(499, CODES.clientCanceled, "客户端已取消请求")
        }
        if (err.status === 504) {
          return errorResponse(504, CODES.upstreamTimeout, `等待 free-pi 超时：${err.message}`)
        }
        if (attempts <= NETWORK_RETRIES) {
          await sleepImpl(retryDelayMs)
          continue
        }
        return errorResponse(503, CODES.upstreamUnavailable, `连接 free-pi 失败：${err.message}`)
      }
      return passThrough(res)
    }
    return errorResponse(503, CODES.upstreamUnavailable, "free-pi 没有返回响应")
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

    const url = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : (input?.url ?? "")
    const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    const path = String(url).split("?")[0]

    if (MODELS_PATH.test(path) && method === "GET") {
      const models = catalogReader ? await catalogReader.read(auth).catch(() => null) : null
      return modelsResponse(models && Object.keys(models).length > 0 ? models : modelsForProvider())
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
      return errorResponse(400, CODES.invalidRequest, `请求体不是合法 JSON：${String(text).slice(0, 200)}`)
    }

    const rawModel = body?.model
    const requested = String(rawModel ?? "").trim()
    const model = stripModelPrefix(requested)
    if (!model) return errorResponse(400, CODES.invalidRequest, "请求里没有 model")
    if (rawModel !== model) body.model = model
    const bodyText = rawModel === model ? text : JSON.stringify(body)

    const stream = body.stream === true
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)

    const messages = Array.isArray(body?.messages) ? body.messages : []
    const lastRole = String(messages[messages.length - 1]?.role ?? "")
    const userTurn = messages.length === 0 || lastRole === "user"

    let turnId = ""
    if (adKeeper) {
      try {
        turnId = userTurn
          ? await adKeeper.noteUserTurn(auth, { fingerprint: bodyFingerprint(bodyText) })
          : adKeeper.turnIdFor(auth)
      } catch {
      }
    }
    if (!turnId) turnId = newTurnId()

    try {
      return await send({ auth, token, bodyText, stream, signal, turnId })
    } catch (error) {
      const err = asApiError(error)
      return errorResponse(err.status || 502, err.code || CODES.upstreamError, err.message)
    }
  }
}
