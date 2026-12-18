// Response `model` echo rewrite and SSE safety net for successful chat responses.
//
// Every 2xx response echoes the requested public model id: upstream raw ids, vendor-prefixed
// pool labels, legacy fake labels and real swaps are all rewritten to the requested public id
// so raw ids never reach magpie / usage.jsonl and request vs served stays consistent.
// Reasoning deltas are double-written (reasoning_content <-> reasoning); lines that need no
// change are returned byte-for-byte.

import { publicModelIdOf, stripModelPrefix } from "./provider.mjs"
import { isDoneLine, transformSseStream } from "./sse.mjs"
import { noteErrorPayload, noteErrorResponse } from "./errors.mjs"
import {
  contentTextFromPayload,
  extractFreepiNoteFromResponseText,
  extractNoteFromText,
  noteCandidateState,
} from "./freepi-note.mjs"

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

// Stateful line guard for streamed 2xx responses:
// - rewrites model echo / reasoning on data lines as before;
// - detects the upstream "Note from Freepi: ..." notice across SSE frames, chunks or
//   plain-text lines, withholds candidate prefix frames, and on match discards them and
//   emits one SSE error frame (code api_key_required) instead of assistant text;
// - on mismatch flushes the withheld frames byte-for-byte.
function createLineGuard(requestedModel) {
  let pending = []
  let candidate = false
  let candidateText = ""
  let noteActive = false
  let halted = false

  function rewriteLine(line, isData) {
    return isData ? rewriteSseDataLine(line, requestedModel) : line
  }

  function noteComplete(text) {
    return /blocked later\.?/iu.test(text)
  }

  function haltWithNote() {
    const original = extractNoteFromText(candidateText) || candidateText
    pending = []
    candidate = false
    candidateText = ""
    noteActive = false
    halted = true
    return { raw: "", halt: noteErrorPayload(original) }
  }

  function transform(line, ending = "") {
    if (halted) return { raw: "" }
    const isData = typeof line === "string" && /^data:/u.test(line)
    const doneLine = isDoneLine(line)
    if (doneLine) {
      if (noteActive) return haltWithNote()
      if (candidate) {
        const pre = pending.join("")
        pending = []
        candidate = false
        candidateText = ""
        return { raw: pre + line + ending, done: true }
      }
      return line
    }

    let rawText = ""
    let parsed = null
    if (isData) {
      const match = /^(data:[ \t]?)(.*)$/u.exec(line)
      const body = match?.[2] ?? ""
      if (body) {
        try {
          parsed = JSON.parse(body)
        } catch {
          parsed = null
        }
      }
      rawText = parsed ? contentTextFromPayload(parsed) : body
    } else {
      rawText = String(line ?? "")
    }
    const accumulate = isData ? rawText : rawText ? `${rawText}\n` : ""

    if (noteActive) {
      if (accumulate) {
        candidateText += accumulate
        if (noteComplete(candidateText) || candidateText.length > 4000) return haltWithNote()
      }
      return { raw: "" }
    }

    if (!accumulate) {
      const out = rewriteLine(line, isData)
      if (candidate) {
        pending.push(out + ending)
        return { raw: "" }
      }
      return out
    }

    candidateText = candidate ? candidateText + accumulate : accumulate
    const state = noteCandidateState(candidateText)
    const out = rewriteLine(line, isData)

    if (state === "note") {
      pending = []
      candidate = false
      if (noteComplete(candidateText) || candidateText.length > 4000) return haltWithNote()
      noteActive = true
      return { raw: "" }
    }
    if (state === "candidate") {
      candidate = true
      pending.push(out + ending)
      return { raw: "" }
    }
    if (candidate) {
      candidate = false
      candidateText = ""
      const pre = pending.join("")
      pending = []
      return { raw: pre + out + ending }
    }
    candidateText = ""
    return out
  }

  transform.flush = () => {
    if (halted) return { raw: "" }
    if (noteActive) return haltWithNote()
    const pre = pending.join("")
    pending = []
    candidate = false
    candidateText = ""
    return { raw: pre }
  }

  return transform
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
    const guard = createLineGuard(requestedModel)
    const stream = transformSseStream(res.body, guard, {
      idleTimeoutMs,
      firstChunkTimeoutMs,
    })
    return new Response(stream, { status: res.status, statusText: res.statusText, headers })
  }

  let text
  try {
    text = await res.clone().text()
  } catch {
    return res
  }
  const note = extractFreepiNoteFromResponseText(text)
  if (note) return noteErrorResponse(note)
  if (!publicTargetOf(requestedModel)) return res
  const next = rewriteServedModelJsonText(text, requestedModel)
  if (next === text) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(next, { status: res.status, statusText: res.statusText, headers })
}
