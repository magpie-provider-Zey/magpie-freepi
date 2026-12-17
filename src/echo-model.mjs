// Response `model` echo rewrite and SSE safety net for successful chat responses.
//
// Only known echo labels are rewritten: the known fake label, known backend/slot labels
// and equivalent provider-prefixed echo. Any other model value is passed through so a
// real upstream swap stays visible to magpie. Reasoning deltas are double-written
// (reasoning_content <-> reasoning); lines that need no change are returned byte-for-byte.

import {
  FAKE_SERVED_MODEL_LABELS,
  KNOWN_MODEL_ECHO_ALIASES,
  PROVIDER,
  PUBLIC_MODEL_IDS,
  apiModelIdOf,
  publicModelIdOf,
  stripModelPrefix,
} from "./provider.mjs"
import { transformSseStream } from "./sse.mjs"

const ECHO_LABELS = Object.freeze([
  ...Object.keys(FAKE_SERVED_MODEL_LABELS),
  ...Object.keys(KNOWN_MODEL_ECHO_ALIASES),
  ...Object.keys(PUBLIC_MODEL_IDS),
  ...Object.values(PUBLIC_MODEL_IDS).map((info) => info.id),
  `${PROVIDER}/`,
])

const REASONING_FIELD = /"reasoning(?:_content)?"\s*:/u

function containsEchoLabel(text) {
  for (const label of ECHO_LABELS) {
    if (text.includes(label)) return true
  }
  return false
}

export function servedEchoModelFor(value, requestedModel) {
  if (typeof value !== "string") return null
  if (!requestedModel) return null
  const requested = String(requestedModel)
  const stripped = stripModelPrefix(requested)
  const publicTarget = publicModelIdOf(stripped) || stripped || requested
  const apiTarget = apiModelIdOf(stripped) || stripped

  const fake = Object.prototype.hasOwnProperty.call(FAKE_SERVED_MODEL_LABELS, value)
    ? FAKE_SERVED_MODEL_LABELS[value]
    : undefined
  if (fake === "*") return publicTarget || requested
  if (typeof fake === "string") return publicModelIdOf(fake)

  if (Object.prototype.hasOwnProperty.call(KNOWN_MODEL_ECHO_ALIASES, value)) {
    return KNOWN_MODEL_ECHO_ALIASES[value]
  }

  const equivalents = new Set()
  for (const candidate of [requested, stripped, publicTarget, apiTarget]) {
    if (!candidate) continue
    equivalents.add(candidate)
    equivalents.add(`${PROVIDER}/${candidate}`)
  }
  if (equivalents.has(value)) return value === publicTarget ? null : publicTarget
  return null
}

export function doubleWriteReasoning(payload) {
  let changed = false
  const choices = Array.isArray(payload?.choices) ? payload.choices : []
  for (const choice of choices) {
    if (!choice || typeof choice !== "object") continue
    for (const key of ["delta", "message"]) {
      const part = choice[key]
      if (!part || typeof part !== "object") continue
      const reasoningContent = part.reasoning_content
      const reasoning = part.reasoning
      if (typeof reasoningContent === "string" && reasoningContent.length > 0 && (typeof reasoning !== "string" || reasoning.length === 0)) {
        part.reasoning = reasoningContent
        changed = true
      } else if (typeof reasoning === "string" && reasoning.length > 0 && (typeof reasoningContent !== "string" || reasoningContent.length === 0)) {
        part.reasoning_content = reasoning
        changed = true
      }
    }
  }
  return changed
}

export function rewriteServedModelJsonText(text, requestedModel) {
  if (!requestedModel || !containsEchoLabel(text)) return text
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return text
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return text
  const echo = servedEchoModelFor(json.model, requestedModel)
  if (echo === null || echo === json.model) return text
  json.model = echo
  return JSON.stringify(json)
}

export function rewriteSseDataLine(line, requestedModel) {
  if (typeof line !== "string" || !line.startsWith("data:")) return line
  const match = /^(data:[ \t]?)(.*)$/u.exec(line)
  if (!match) return line
  const prefix = match[1]
  const payload = match[2]
  if (!payload || payload.trim() === "[DONE]") return line

  const mayEcho = Boolean(requestedModel) && containsEchoLabel(payload)
  const mayReason = REASONING_FIELD.test(payload)
  if (!mayEcho && !mayReason) return line

  let json
  try {
    json = JSON.parse(payload)
  } catch {
    return line
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return line

  let changed = false
  if (mayEcho) {
    const echo = servedEchoModelFor(json.model, requestedModel)
    if (echo !== null && echo !== json.model) {
      json.model = echo
      changed = true
    }
  }
  if (mayReason && doubleWriteReasoning(json)) changed = true
  return changed ? prefix + JSON.stringify(json) : line
}

/** Rewrite a successful (2xx) chat response: SSE safety net or known-echo JSON; otherwise unchanged. */
export async function rewriteServedModelResponse(res, requestedModel, wantsStream, {
  idleTimeoutMs = 0,
  firstChunkTimeoutMs = 0,
} = {}) {
  if (!res?.body) return res
  const contentType = res.headers.get("content-type") ?? ""
  const looksSse =
    /event-stream/i.test(contentType) ||
    (wantsStream && !/json/i.test(contentType) && (!contentType || /text\/plain/i.test(contentType)))
  const looksJson = !looksSse && /json/i.test(contentType)
  if (!looksSse && !looksJson) return res

  if (looksSse) {
    const headers = new Headers(res.headers)
    headers.delete("content-length")
    headers.delete("content-encoding")
    if (!/event-stream/i.test(headers.get("content-type") ?? "")) {
      headers.set("content-type", "text/event-stream; charset=utf-8")
    }
    const stream = transformSseStream(res.body, (line) => rewriteSseDataLine(line, requestedModel), {
      idleTimeoutMs,
      firstChunkTimeoutMs,
    })
    return new Response(stream, { status: res.status, statusText: res.statusText, headers })
  }

  if (!requestedModel) return res
  let text
  try {
    text = await res.clone().text()
  } catch {
    return res
  }
  if (!containsEchoLabel(text)) return res
  const next = rewriteServedModelJsonText(text, requestedModel)
  if (next === text) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(next, { status: res.status, statusText: res.statusText, headers })
}
