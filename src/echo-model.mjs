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
//   reports the notice so the caller can answer HTTP 403 before any byte reaches magpie;
// - sets `decided` once the opening content is definitely not the notice (or `[DONE]` /
//   EOF arrives), so the caller can stop peeking and stream the rest untouched;
// - on mismatch flushes the withheld frames byte-for-byte.
function createLineGuard(requestedModel, onNote) {
  let pending = []
  let candidate = false
  let candidateText = ""
  let halted = false
  let decided = false
  let note = ""

  function rewriteLine(line, isData) {
    return isData ? rewriteSseDataLine(line, requestedModel) : line
  }

  function haltWithNote() {
    const original = extractNoteFromText(candidateText) || candidateText
    pending = []
    candidate = false
    candidateText = ""
    halted = true
    decided = true
    note = original
    if (typeof onNote === "function") {
      try {
        onNote(original)
      } catch {
        // Cooldown bookkeeping must never break the intercepted response.
      }
    }
    return { raw: "", halt: noteErrorPayload(original) }
  }

  function transform(line, ending = "") {
    if (halted) return { raw: "" }
    const isData = typeof line === "string" && /^data:/u.test(line)
    const doneLine = isDoneLine(line)
    if (doneLine) {
      decided = true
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

    // SSE metadata lines (comments, event/id/retry) are not answer content and
    // were seen before the first data frame even when the legacy endpoint sent
    // the stream as text/plain (`: keepalive`). Ignore them regardless of the
    // content type; keep waiting for the first real content frame before
    // deciding the opening is not the notice.
    const meta = rawText.replace(/^\uFEFF/u, "").trimStart()
    if (!isData && (meta.startsWith(":") || /^(?:event|id|retry)\s*:/iu.test(meta))) {
      if (candidate) {
        pending.push(line + ending)
        return { raw: "" }
      }
      return line
    }

    const accumulate = isData ? rawText : rawText ? `${rawText}\n` : ""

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
      return haltWithNote()
    }
    if (state === "candidate") {
      candidate = true
      pending.push(out + ending)
      return { raw: "" }
    }
    decided = true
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
    decided = true
    if (halted) return { raw: "" }
    const pre = pending.join("")
    pending = []
    candidate = false
    candidateText = ""
    return { raw: pre }
  }

  transform.decided = () => decided
  transform.note = () => note

  return transform
}

async function peekOpening(stream, guard) {
  const reader = stream.getReader()
  const chunks = []
  let done = false
  while (!guard.decided()) {
    let result
    try {
      result = await reader.read()
    } catch {
      done = true
      break
    }
    if (result.done) {
      done = true
      break
    }
    chunks.push(result.value)
    if (guard.note()) break
  }
  return { reader, chunks, done }
}

function replayStream({ reader, chunks, done }) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      if (done) {
        try {
          controller.close()
        } catch {
        }
      }
    },
    async pull(controller) {
      try {
        const { value, done: end } = await reader.read()
        if (end) {
          controller.close()
          return
        }
        controller.enqueue(value)
      } catch (error) {
        controller.error(error)
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => {})
    },
  })
}

/** Rewrite a successful (2xx) chat response to echo the requested public model id. */
export async function rewriteServedModelResponse(res, requestedModel, wantsStream, {
  idleTimeoutMs = 0,
  firstChunkTimeoutMs = 0,
  onNote,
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
    const guard = createLineGuard(requestedModel, onNote)
    const stream = transformSseStream(res.body, guard, {
      idleTimeoutMs,
      firstChunkTimeoutMs,
    })
    const peek = await peekOpening(stream, guard)
    if (guard.note()) {
      await peek.reader.cancel().catch(() => {})
      return noteErrorResponse(guard.note())
    }
    return new Response(replayStream(peek), { status: res.status, statusText: res.statusText, headers })
  }

  let text
  try {
    text = await res.clone().text()
  } catch {
    return res
  }
  const note = extractFreepiNoteFromResponseText(text)
  if (note) {
    if (typeof onNote === "function") {
      try {
        onNote(note)
      } catch {
        // Cooldown bookkeeping must never break the intercepted response.
      }
    }
    return noteErrorResponse(note)
  }
  if (!publicTargetOf(requestedModel)) return res
  const next = rewriteServedModelJsonText(text, requestedModel)
  if (next === text) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(next, { status: res.status, statusText: res.statusText, headers })
}
