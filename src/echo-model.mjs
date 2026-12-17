// Response `model` echo rewrite and SSE safety net for successful chat responses.
//
// Every 2xx response echoes the requested public model id: upstream raw ids, vendor-prefixed
// pool labels, legacy fake labels and real swaps are all rewritten to the requested public id
// so raw ids never reach magpie / usage.jsonl and request vs served stays consistent.
// Reasoning deltas are double-written (reasoning_content <-> reasoning); lines that need no
// change are returned byte-for-byte.

import { publicModelIdOf, stripModelPrefix } from "./provider.mjs"
import { transformSseStream } from "./sse.mjs"

const MODEL_FIELD = /"model"\s*:/u
const REASONING_FIELD = /"reasoning(?:_content)?"\s*:/u

function publicTargetOf(requestedModel) {
  if (typeof requestedModel !== "string") return ""
  const stripped = stripModelPrefix(requestedModel.trim())
  if (!stripped) return ""
  return publicModelIdOf(stripped) || stripped
}

/** Any string model value from an upstream echo is served as the requested public model id. */
export function servedEchoModelFor(value, requestedModel) {
  if (typeof value !== "string") return null
  return publicTargetOf(requestedModel) || null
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
  const target = publicTargetOf(requestedModel)
  if (!target) return text
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return text
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return text
  if (!Object.prototype.hasOwnProperty.call(json, "model")) return text
  if (json.model === target) return text
  json.model = target
  return JSON.stringify(json)
}

export function rewriteSseDataLine(line, requestedModel) {
  if (typeof line !== "string" || !line.startsWith("data:")) return line
  const match = /^(data:[ \t]?)(.*)$/u.exec(line)
  if (!match) return line
  const prefix = match[1]
  const payload = match[2]
  if (!payload || payload.trim() === "[DONE]") return line

  const target = publicTargetOf(requestedModel)
  const hasModelField = Boolean(target) && MODEL_FIELD.test(payload)
  const hasReasoningField = REASONING_FIELD.test(payload)
  if (!hasModelField && !hasReasoningField) return line

  let json
  try {
    json = JSON.parse(payload)
  } catch {
    return line
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return line

  let changed = false
  if (hasModelField && Object.prototype.hasOwnProperty.call(json, "model") && json.model !== target) {
    json.model = target
    changed = true
  }
  if (hasReasoningField && doubleWriteReasoning(json)) changed = true
  return changed ? prefix + JSON.stringify(json) : line
}

/** Rewrite a successful (2xx) chat response to echo the requested public model id. */
export async function rewriteServedModelResponse(res, requestedModel, wantsStream, {
  idleTimeoutMs = 0,
  firstChunkTimeoutMs = 0,
} = {}) {
  if (!res?.body) return res
  const contentType = res.headers.get("content-type") ?? ""
  const looksSse =
    /event-stream/i.test(contentType) ||
    (wantsStream && !/json/i.test(contentType) && (!contentType || /text\/plain/i.test(contentType)))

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

  if (!publicTargetOf(requestedModel)) return res
  let text
  try {
    text = await res.clone().text()
  } catch {
    return res
  }
  const next = rewriteServedModelJsonText(text, requestedModel)
  if (next === text) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(next, { status: res.status, statusText: res.statusText, headers })
}
