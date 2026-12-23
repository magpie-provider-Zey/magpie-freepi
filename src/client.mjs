import { ORIGIN, INFERENCE_ORIGIN, CONSENT_VERSION, REQUEST_TIMEOUT_MS, CHAT_TIMEOUT_MS, STREAM_FIRST_CHUNK_TIMEOUT_MS, activeClientVersion } from "./provider.mjs"

function localeDefaults() {
  try {
    const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions()
    return { timeZone: timeZone || "Asia/Shanghai", locale: locale || "en-US" }
  } catch {
    return { timeZone: "Asia/Shanghai", locale: "en-US" }
  }
}

const LOCALE = localeDefaults()
function baseAppHeaders() {
  return {
    "x-client-version": activeClientVersion(),
    "x-client-os": process.platform || "win32",
    "x-client-arch": process.arch || "x64",
    "x-client-timezone": LOCALE.timeZone,
    "x-client-locale": LOCALE.locale,
  }
}

function timeoutSignal(ms, signal) {
  const list = []
  if (Number.isFinite(ms) && ms > 0) list.push(AbortSignal.timeout(ms))
  if (signal) list.push(signal)
  if (list.length === 0) return undefined
  if (list.length === 1) return list[0]
  return AbortSignal.any(list)
}

// First-byte timeout only guards until response headers arrive; once fetch resolves the
// timer is cleared so a long stream is bounded by the SSE idle timeout instead.
async function fetchWithHeaderTimeout(fetchImpl, url, init, ms, signal) {
  if (!(Number.isFinite(ms) && ms > 0)) return fetchImpl(url, { ...init, signal })
  const controller = new AbortController()
  let timer = null
  let timedOut = false
  const onAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  }
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      const error = new Error("等待 free-pi 首包超时")
      error.name = "TimeoutError"
      error.code = "upstream_timeout"
      controller.abort(error)
      reject(error)
    }, ms)
  })
  try {
    return await Promise.race([fetchImpl(url, { ...init, signal: controller.signal }), timeoutPromise])
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error("等待 free-pi 首包超时")
      timeoutError.name = "TimeoutError"
      timeoutError.code = "upstream_timeout"
      throw timeoutError
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.("abort", onAbort)
  }
}

async function readJson(res) {
  let text = ""
  try {
    text = await res.text()
  } catch {
  }
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  return { status: res.status, text, data }
}

export function createClient({ fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== "function") throw new Error("createClient 需要 fetch")

  async function request(path, {
    method = "GET",
    token = "",
    session = "",
    body,
    rawBody,
    headers,
    accept,
    appHeaders = true,
    origin = ORIGIN,
    timeout = REQUEST_TIMEOUT_MS,
    firstByteTimeout = 0,
    signal,
  } = {}) {
    const h = new Headers()
    if (appHeaders) {
      for (const [key, value] of Object.entries(baseAppHeaders())) h.set(key, value)
    }
    if (token) h.set("authorization", `Bearer ${token}`)
    if (session) h.set("x-session-id", session)
    if (accept) h.set("accept", accept)
    for (const [key, value] of Object.entries(headers ?? {})) h.set(key, value)

    let payload
    if (rawBody !== undefined) {
      payload = rawBody
      if (!h.has("content-type")) h.set("content-type", "application/json")
    } else if (body !== undefined) {
      payload = JSON.stringify(body)
      if (!h.has("content-type")) h.set("content-type", "application/json")
    }

    const url = `${origin}${path}`
    if (Number.isFinite(firstByteTimeout) && firstByteTimeout > 0) {
      return fetchWithHeaderTimeout(fetchImpl, url, { method, headers: h, body: payload }, firstByteTimeout, signal)
    }
    return fetchImpl(url, {
      method,
      headers: h,
      body: payload,
      signal: timeoutSignal(timeout, signal),
    })
  }

  return {
    async deviceStart() {
      return readJson(await request("/auth/github/device", { method: "POST", body: {}, appHeaders: false }))
    },

    async deviceToken(sessionId, { signal } = {}) {
      return readJson(await request("/auth/token", {
        method: "POST",
        body: { session_id: sessionId },
        appHeaders: false,
        signal,
      }))
    },

    async me(token, { signal } = {}) {
      return readJson(await request("/me", { token, appHeaders: false, signal }))
    },

    async clientVersion(token, { signal } = {}) {
      return readJson(await request("/client-version", {
        token,
        headers: { "x-freepi-cost-exp": "1" },
        appHeaders: false,
        signal,
        timeout: 5_000,
      }))
    },

    async consent(sessionId, consentVersion = CONSENT_VERSION, { signal } = {}) {
      return readJson(await request("/auth/consent", {
        method: "POST",
        body: { session_id: sessionId, consent_version: consentVersion },
        appHeaders: false,
        signal,
        timeout: 15_000,
      }))
    },

    async sessionReset(token, { signal } = {}) {
      return readJson(await request("/session/reset", {
        method: "POST",
        token,
        appHeaders: false,
        signal,
        timeout: 5_000,
      }))
    },

    async adsNext(token, session, slot, { signal, turnId } = {}) {
      return readJson(await request(`/ads/next?slot=${encodeURIComponent(slot)}`, {
        token,
        session,
        headers: turnId ? { "x-turn-id": turnId } : undefined,
        signal,
        timeout: 5_000,
      }))
    },

    async adsImpression(token, session, ad, { signal, impFired = false } = {}) {
      return readJson(await request("/ads/impression", {
        method: "POST",
        token,
        session,
        body: {
          ad_id: ad?.ad_id,
          click_token: ad?.click_token,
          ...(impFired ? { imp_fired: true } : {}),
        },
        appHeaders: false,
        signal,
        timeout: 5_000,
      }))
    },

    async chat({ token, bodyText, stream, signal, headers, timeout, firstByteTimeout, origin }) {
      const streaming = stream === true
      return request("/v1/chat/completions", {
        method: "POST",
        token,
        rawBody: bodyText,
        accept: streaming ? "text/event-stream" : "application/json",
        headers,
        origin,
        appHeaders: false,
        // Streaming replaces the 600s total cap with a first-byte timeout + SSE idle timeout.
        timeout: streaming ? 0 : (timeout ?? CHAT_TIMEOUT_MS),
        firstByteTimeout: streaming ? (firstByteTimeout ?? STREAM_FIRST_CHUNK_TIMEOUT_MS) : 0,
        signal,
      })
    },

    async inferenceModels(token, { signal } = {}) {
      return readJson(await request("/v1/models", {
        token,
        origin: INFERENCE_ORIGIN,
        accept: "application/json",
        appHeaders: false,
        signal,
        timeout: 10_000,
      }))
    },
  }
}
