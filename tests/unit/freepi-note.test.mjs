import test from "node:test"
import assert from "node:assert/strict"

import {
  contentTextFromPayload,
  extractFreepiNote,
  extractFreepiNoteFromResponseText,
  extractNoteFromText,
  isFreepiNote,
  noteCandidateState,
} from "../../src/freepi-note.mjs"
import { redactText } from "../../src/redact.mjs"

export const FREEPI_NOTE =
  "Note from Freepi: this endpoint is for Freepi's own apps. To keep using Freepi from your own tool, create a free API key at https://freepi.ai/dashboard/api?ref=SECRETREF123, then set the base URL to https://inference.freepi.ai/v1 and the model to deepseek-v4.1-flash. Requests from other tools to this endpoint will be blocked later."

test("isFreepiNote recognizes the full notice and rejects partial/ordinary text", () => {
  assert.equal(isFreepiNote(FREEPI_NOTE), true)
  assert.equal(isFreepiNote("  " + FREEPI_NOTE + "\n"), true)
  assert.equal(isFreepiNote("Note from Freepi: hello"), false)
  assert.equal(isFreepiNote("normal assistant answer"), false)
  assert.equal(isFreepiNote(""), false)
  assert.equal(isFreepiNote(null), false)
})

test("noteCandidateState distinguishes notice, candidate prefix and other text", () => {
  assert.equal(noteCandidateState(FREEPI_NOTE), "note")
  assert.equal(noteCandidateState("Note from Freepi: this endpoint is for Freepi's own apps"), "note")
  assert.equal(noteCandidateState("Note from Fre"), "candidate")
  assert.equal(noteCandidateState("N"), "candidate")
  assert.equal(noteCandidateState("   "), "candidate")
  assert.equal(noteCandidateState("Nice to meet you"), "other")
  assert.equal(noteCandidateState(""), "other")
})

test("contentTextFromPayload reads message/delta content, reasoning, text and error messages", () => {
  assert.equal(contentTextFromPayload({ choices: [{ message: { content: "pong" } }] }), "pong")
  assert.equal(contentTextFromPayload({ choices: [{ delta: { content: "po", reasoning_content: "think" } }] }), "pothink")
  assert.equal(contentTextFromPayload({ choices: [{ text: "completion" }] }), "completion")
  assert.equal(contentTextFromPayload({ error: { message: "boom" } }), "boom")
  assert.equal(contentTextFromPayload({ error: "boom" }), "boom")
  assert.equal(contentTextFromPayload(null), "")
})

test("extractFreepiNote / extractFreepiNoteFromResponseText find JSON and plain-text notices", () => {
  const jsonText = JSON.stringify({
    model: "deepseek-v4.1-flash",
    choices: [{ message: { role: "assistant", content: FREEPI_NOTE } }],
  })
  assert.equal(extractFreepiNoteFromResponseText(jsonText), FREEPI_NOTE)
  assert.equal(extractFreepiNoteFromResponseText(FREEPI_NOTE), FREEPI_NOTE)
  assert.equal(extractFreepiNoteFromResponseText("just a normal answer"), "")
  assert.equal(extractFreepiNote(JSON.parse(jsonText), jsonText), FREEPI_NOTE)
  assert.equal(extractNoteFromText(`prefix ${FREEPI_NOTE} suffix`), FREEPI_NOTE)
})

test("redactText hides referral codes in notice URLs while keeping punctuation", () => {
  const out = redactText(FREEPI_NOTE)
  assert.equal(out.includes("SECRETREF123"), false)
  assert.match(out, /dashboard\/api\?ref=\[REDACTED\], then/u)
  assert.match(out, /https:\/\/inference\.freepi\.ai\/v1/u)
})
