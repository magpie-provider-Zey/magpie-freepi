// Detection for the upstream "Note from Freepi: ..." notice that the legacy
// endpoint (api.freepi.ai/v1/chat/completions) may return with HTTP 200 instead of
// an assistant answer. It must never be passed through as model output.

const NOTE_MARKER = /note\s+from\s+freepi\s*:/iu
const NOTE_SIGNATURE = /(?:this endpoint is for\s+Freepi|create a free api key|inference\.freepi\.ai\/v1)/iu
const NOTE_CAPTURE = /note\s+from\s+freepi\s*:[\s\S]{0,1200}?(?:blocked later\.?|$)/iu
const NOTE_START_PREFIX = "note from freepi:"

function rawText(value) {
  return String(value ?? "").replace(/^﻿/u, "")
}

/** True when the text contains the Freepi endpoint notice (marker + a known signature phrase). */
export function isFreepiNote(value) {
  const text = rawText(value)
  if (!text || text.length > 4000) return false
  return NOTE_MARKER.test(text) && NOTE_SIGNATURE.test(text)
}

/** Extract the notice text from arbitrary text, or "" when nothing matches. */
export function extractNoteFromText(value) {
  const text = rawText(value)
  if (!text) return ""
  const match = NOTE_CAPTURE.exec(text)
  if (match && isFreepiNote(match[0])) return match[0].trim()
  return isFreepiNote(text) ? text.trim() : ""
}

/**
 * Streaming state for withholding a possible leading notice:
 * - "note": full notice signature matched (must be intercepted)
 * - "candidate": current text could still become the notice (hold frames)
 * - "other": definitely not a notice (flush held frames)
 */
export function noteCandidateState(value) {
  const text = rawText(value)
  if (!text) return "other"
  if (isFreepiNote(text)) return "note"
  if (text.length > 1600) return "other"
  const trimmed = text.trimStart()
  if (!trimmed) return "candidate"
  const lower = trimmed.toLowerCase()
  if (NOTE_START_PREFIX.startsWith(lower)) return "candidate"
  if (lower.startsWith(NOTE_START_PREFIX)) return "candidate"
  return "other"
}

function pushText(out, value) {
  if (typeof value === "string" && value.length > 0) out.push(value)
}

/** Assistant-visible text from an OpenAI-compatible JSON payload (non-stream or one SSE frame). */
export function contentTextFromPayload(payload) {
  const out = []
  if (typeof payload === "string") {
    pushText(out, payload)
    return out.join("")
  }
  if (!payload || typeof payload !== "object") return ""
  if (typeof payload.error === "string") pushText(out, payload.error)
  else if (payload.error && typeof payload.error === "object") pushText(out, payload.error.message)
  pushText(out, payload.message)
  pushText(out, payload.content)
  if (Array.isArray(payload.choices)) {
    for (const choice of payload.choices) {
      if (!choice || typeof choice !== "object") continue
      for (const key of ["delta", "message"]) {
        const part = choice[key]
        if (!part || typeof part !== "object") continue
        pushText(out, part.content)
        pushText(out, part.reasoning_content)
        pushText(out, part.reasoning)
        pushText(out, part.text)
      }
      pushText(out, choice.text)
    }
  }
  return out.join("")
}

/** Extract the notice from a parsed JSON payload or raw response text. */
export function extractFreepiNote(data, text = "") {
  if (data !== null && data !== undefined) {
    const content = contentTextFromPayload(data)
    const found = extractNoteFromText(content)
    if (found) return found
  }
  return extractNoteFromText(text)
}

/** Extract the notice from a raw HTTP response body (JSON or plain text). */
export function extractFreepiNoteFromResponseText(text) {
  const raw = String(text ?? "")
  let parsed = null
  try {
    parsed = raw ? JSON.parse(raw) : null
  } catch {
    parsed = null
  }
  return extractFreepiNote(parsed, raw)
}
