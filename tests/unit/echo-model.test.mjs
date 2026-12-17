import test from "node:test"
import assert from "node:assert/strict"

import {
  doubleWriteReasoning,
  rewriteServedModelJsonText,
  rewriteServedModelResponse,
  rewriteSseDataLine,
  servedEchoModelFor,
} from "../../src/echo-model.mjs"
import { sseResponse, streamOf } from "../fixtures/helpers.mjs"

const FAKE = "deepseek-v4-flash-202605"
const REQUESTED = "deepseek-v4.1-flash-1214"
const REQUESTED_RAW = "deepseek-v4.1-flash"
const BACKEND = "deepseek/deepseek-v4.1-flash-1214"
const BACKEND_VENDOR = "deepseek-ai/deepseek-v4.1-flash-1214"
const BACKEND_VENDOR_1017 = "deepseek-ai/deepseek-v41-flash-1017"
const GLM_REQUESTED = "glm-5.3-flash"
const GLM_ECHO = "glm5.3flash"

test("servedEchoModelFor: every string echo becomes the requested public id; empty requested/null returns null", () => {
  for (const value of [FAKE, BACKEND, BACKEND_VENDOR, BACKEND_VENDOR_1017, GLM_ECHO, "some-unknown-model", "z-ai/glm-5.3-flash", "particle", REQUESTED_RAW]) {
    assert.equal(servedEchoModelFor(value, REQUESTED), REQUESTED, value)
    assert.equal(servedEchoModelFor(value, `freepi/${REQUESTED}`), REQUESTED, value)
  }
  assert.equal(servedEchoModelFor(BACKEND_VENDOR, GLM_REQUESTED), GLM_REQUESTED, "even a real swap echoes the requested id")
  assert.equal(servedEchoModelFor("openai/gpt-6.3-astra", GLM_REQUESTED), GLM_REQUESTED)
  assert.equal(servedEchoModelFor(FAKE, "freepi/particle"), "particle")
  assert.equal(servedEchoModelFor(FAKE, REQUESTED_RAW), REQUESTED, "legacy raw request normalizes to public id")
  assert.equal(servedEchoModelFor(REQUESTED_RAW, REQUESTED_RAW), REQUESTED)
  for (const value of [null, undefined, 42, {}, []]) {
    assert.equal(servedEchoModelFor(value, REQUESTED), null, String(value))
  }
  for (const requested of ["", null, undefined, "   ", "freepi/"]) {
    assert.equal(servedEchoModelFor(FAKE, requested), null, String(requested))
  }
})

test("rewriteServedModelJsonText: rewrites any model value to the requested public id and preserves other fields", () => {
  const payload = {
    id: "chatcmpl-test",
    object: "chat.completion",
    model: FAKE,
    choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
  }
  const out = JSON.parse(rewriteServedModelJsonText(JSON.stringify(payload), REQUESTED))
  assert.equal(out.model, REQUESTED)
  assert.deepEqual(out.choices, payload.choices)
  assert.equal(out.id, "chatcmpl-test")

  for (const model of [BACKEND, BACKEND_VENDOR, BACKEND_VENDOR_1017, "some-unknown-model", "z-ai/glm-5.3-flash", "openai/gpt-6.3-astra", "particle"]) {
    const text = JSON.stringify({ model, choices: [] })
    assert.equal(JSON.parse(rewriteServedModelJsonText(text, REQUESTED)).model, REQUESTED, model)
    assert.equal(JSON.parse(rewriteServedModelJsonText(text, GLM_REQUESTED)).model, GLM_REQUESTED, model)
  }

  const prefixed = JSON.parse(rewriteServedModelJsonText(JSON.stringify({ model: `freepi/${REQUESTED}` }), REQUESTED))
  assert.equal(prefixed.model, REQUESTED)
  const legacy = JSON.parse(rewriteServedModelJsonText(JSON.stringify({ model: REQUESTED_RAW, choices: [] }), REQUESTED_RAW))
  assert.equal(legacy.model, REQUESTED, "legacy raw request response normalizes to public id")
})

test("rewriteServedModelJsonText: content literals, missing model, malformed and missing requested pass through", () => {
  const literal = JSON.stringify({
    model: "some-other-model",
    choices: [{ message: { content: `标签 ${FAKE} / ${BACKEND}` } }],
  })
  const out = JSON.parse(rewriteServedModelJsonText(literal, REQUESTED))
  assert.equal(out.model, REQUESTED)
  assert.equal(out.choices[0].message.content, `标签 ${FAKE} / ${BACKEND}`, "content literal untouched")

  const noModel = JSON.stringify({ choices: [] })
  assert.equal(rewriteServedModelJsonText(noModel, REQUESTED), noModel)
  const same = JSON.stringify({ model: REQUESTED, choices: [] })
  assert.equal(rewriteServedModelJsonText(same, REQUESTED), same, "same as requested returns original text")
  const broken = `{"model":"${FAKE}", "choices":[`
  assert.equal(rewriteServedModelJsonText(broken, REQUESTED), broken)
  assert.equal(rewriteServedModelJsonText("[]", REQUESTED), "[]")
  const valid = JSON.stringify({ model: FAKE })
  assert.equal(rewriteServedModelJsonText(valid, ""), valid)
  assert.equal(rewriteServedModelJsonText(valid, null), valid)
})

test("rewriteServedModelJsonText/rewriteSseDataLine/rewriteServedModelResponse: unknown and vendor echoes rewritten in JSON, SSE and both shapes", async () => {
  const vendor = {
    model: BACKEND_VENDOR,
    choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
  }
  const vendorOut = JSON.parse(rewriteServedModelJsonText(JSON.stringify(vendor), REQUESTED))
  assert.equal(vendorOut.model, REQUESTED)
  assert.deepEqual(vendorOut.choices, vendor.choices)

  const vendorLine = `data: {"model":"${BACKEND_VENDOR}","choices":[{"delta":{"content":"hi"}}]}`
  const vendorLineOut = rewriteSseDataLine(vendorLine, REQUESTED)
  assert.equal(JSON.parse(vendorLineOut.slice(6)).model, REQUESTED)
  assert.equal(JSON.parse(vendorLineOut.slice(6)).choices[0].delta.content, "hi")

  const noSpaceLine = `data:{"model":"${BACKEND_VENDOR}","choices":[]}`
  const noSpaceOut = rewriteSseDataLine(noSpaceLine, REQUESTED)
  assert.ok(noSpaceOut.startsWith("data:{"))
  assert.equal(JSON.parse(noSpaceOut.slice(5)).model, REQUESTED)

  const swapJson = JSON.stringify({ model: REQUESTED, choices: [] })
  const swapOut = JSON.parse(rewriteServedModelJsonText(swapJson, GLM_REQUESTED))
  assert.equal(swapOut.model, GLM_REQUESTED, "real swap is normalized to the requested id")

  const jsonRes = new Response(JSON.stringify({ model: BACKEND_VENDOR, choices: [] }), {
    status: 200,
    headers: { "content-type": "application/json", "content-length": "999" },
  })
  const jsonOut = await rewriteServedModelResponse(jsonRes, REQUESTED, false)
  assert.equal(jsonOut.headers.get("content-length"), null)
  assert.equal((await jsonOut.json()).model, REQUESTED)

  const sseRes = new Response(streamOf([
    `data: {"model":"${BACKEND_VENDOR}","choices":[{"delta":{"content":"po"}}]}\n\n`,
    "data: [DONE]\n\n",
  ]), { status: 200, headers: { "content-type": "text/event-stream" } })
  const sseOut = await rewriteServedModelResponse(sseRes, REQUESTED, true)
  const sseText = await sseOut.text()
  assert.equal(sseText.includes(BACKEND_VENDOR), false)
  assert.equal(JSON.parse(sseText.split("\n")[0].slice(6)).model, REQUESTED)
  assert.ok(sseText.endsWith("data: [DONE]\n\n"))
})

test("rewriteSseDataLine: rewrites unknown/model-swap values, preserves prefix formatting and content literals", () => {
  const fakeLine = `data: {"model":"${FAKE}","choices":[{"delta":{"content":"${FAKE}"}}]}`
  const out = rewriteSseDataLine(fakeLine, REQUESTED)
  const payload = JSON.parse(out.slice("data: ".length))
  assert.equal(payload.model, REQUESTED)
  assert.equal(payload.choices[0].delta.content, FAKE, "content literal untouched")

  for (const model of [BACKEND, "some-unknown", "particle", "google/gemini-4-neon", GLM_ECHO]) {
    const line = `data: {"model":"${model}","choices":[]}`
    assert.equal(JSON.parse(rewriteSseDataLine(line, REQUESTED).slice(6)).model, REQUESTED, model)
  }
  assert.equal(
    JSON.parse(rewriteSseDataLine(`data: {"model":"${REQUESTED_RAW}","choices":[]}`, REQUESTED_RAW).slice(6)).model,
    REQUESTED,
    "legacy raw request normalizes to public id",
  )

  const prefixedLine = `data: {"model":"freepi/${REQUESTED}","choices":[]}`
  assert.equal(JSON.parse(rewriteSseDataLine(prefixedLine, REQUESTED).slice(6)).model, REQUESTED)

  const noSpace = `data:{"model":"${FAKE}"}`
  const noSpaceOut = rewriteSseDataLine(noSpace, REQUESTED)
  assert.ok(noSpaceOut.startsWith("data:{"))
  assert.equal(JSON.parse(noSpaceOut.slice(5)).model, REQUESTED)

  const tabbed = `data:\t{"model":"${FAKE}"}`
  assert.ok(rewriteSseDataLine(tabbed, REQUESTED).startsWith("data:\t{"))

  const alreadyTarget = `data: {"model":"${REQUESTED}","choices":[]}`
  assert.equal(rewriteSseDataLine(alreadyTarget, REQUESTED), alreadyTarget, "same as requested stays byte-for-byte")
})

test("rewriteSseDataLine: non-data, DONE, no-model, broken JSON and no requested model pass through", () => {
  const untouched = [
    "",
    ": ping",
    "event: message",
    "id: 1",
    "data: [DONE]",
    "data: ",
    `data: {"choices":[{"delta":{"content":"${FAKE}"}}]}`,
    `data: {broken json "model":"${FAKE}"`,
    "data: plain text",
    `other:"model":"${FAKE}"`,
  ]
  for (const line of untouched) {
    assert.equal(rewriteSseDataLine(line, REQUESTED), line, JSON.stringify(line))
  }
  const target = `data: {"model":"${FAKE}"}`
  assert.equal(rewriteSseDataLine(target, null), target)
  assert.equal(rewriteSseDataLine(target, ""), target)
})

test("rewriteSseDataLine: reasoning_content and reasoning are double-written without overwriting differing values", () => {
  const rcLine = `data: {"model":"${REQUESTED}","choices":[{"delta":{"reasoning_content":"step 1"}}]}`
  const rcOut = JSON.parse(rewriteSseDataLine(rcLine, REQUESTED).slice(6))
  assert.equal(rcOut.choices[0].delta.reasoning_content, "step 1")
  assert.equal(rcOut.choices[0].delta.reasoning, "step 1")

  const rLine = `data: {"model":"${REQUESTED}","choices":[{"delta":{"reasoning":"step 2"}}]}`
  const rOut = JSON.parse(rewriteSseDataLine(rLine, REQUESTED).slice(6))
  assert.equal(rOut.choices[0].delta.reasoning, "step 2")
  assert.equal(rOut.choices[0].delta.reasoning_content, "step 2")

  const bothLine = `data: {"model":"${REQUESTED}","choices":[{"delta":{"reasoning_content":"A","reasoning":"B"}}]}`
  assert.equal(rewriteSseDataLine(bothLine, REQUESTED), bothLine, "differing existing values untouched")

  const emptyLine = `data: {"model":"${REQUESTED}","choices":[{"delta":{"reasoning_content":""}}]}`
  assert.equal(rewriteSseDataLine(emptyLine, REQUESTED), emptyLine, "empty reasoning not copied")

  const mixed = `data: {"model":"${FAKE}","choices":[{"delta":{"reasoning":"hold","content":"x"}}]}`
  const mixedOut = JSON.parse(rewriteSseDataLine(mixed, REQUESTED).slice(6))
  assert.equal(mixedOut.model, REQUESTED)
  assert.equal(mixedOut.choices[0].delta.reasoning_content, "hold")
  assert.equal(mixedOut.choices[0].delta.content, "x")

  assert.equal(doubleWriteReasoning({ choices: [{ delta: { content: "x" } }] }), false)
})

test("rewriteServedModelResponse: JSON rewritten regardless of content-type; non-JSON passes through", async () => {
  const payload = JSON.stringify({ model: FAKE, choices: [{ message: { content: "pong" } }] })
  const res = new Response(payload, {
    status: 200,
    headers: { "content-type": "application/json", "content-length": String(payload.length), "x-keep": "yes" },
  })
  const out = await rewriteServedModelResponse(res, REQUESTED, false)
  assert.equal(out.headers.get("content-type"), "application/json")
  assert.equal(out.headers.get("content-length"), null)
  assert.equal(out.headers.get("x-keep"), "yes")
  const json = await out.json()
  assert.equal(json.model, REQUESTED)
  assert.equal(json.choices[0].message.content, "pong")

  for (const model of ["some-unknown", "deepseek-ai/deepseek-v4.1-flash", "openai/gpt-6.3-astra", REQUESTED]) {
    const body = JSON.stringify({ model, choices: [] })
    const upstream = new Response(body, { status: 200, headers: { "content-type": "application/json" } })
    const rewritten = await rewriteServedModelResponse(upstream, REQUESTED, false)
    assert.equal((await rewritten.json()).model, REQUESTED, model)
  }

  const noModelBody = JSON.stringify({ choices: [] })
  const noModel = new Response(noModelBody, { status: 200, headers: { "content-type": "application/json" } })
  const sameNoModel = await rewriteServedModelResponse(noModel, REQUESTED, false)
  assert.equal(sameNoModel, noModel, "no model field returns the original Response object")

  const broken = `{"model":"${FAKE}", "choices":[`
  const brokenRes = new Response(broken, { status: 200, headers: { "content-type": "application/json" } })
  const brokenOut = await rewriteServedModelResponse(brokenRes, REQUESTED, false)
  assert.equal(await brokenOut.text(), broken)

  const plainJson = JSON.stringify({ model: "text/plain-echo", choices: [] })
  const plainRes = new Response(plainJson, { status: 200, headers: { "content-type": "text/plain" } })
  const plainOut = await rewriteServedModelResponse(plainRes, REQUESTED, false)
  assert.equal((await plainOut.json()).model, REQUESTED, "non-stream 2xx without json content-type still parses JSON")

  const missingType = new Response(JSON.stringify({ model: "no-type-echo" }), { status: 200 })
  const missingOut = await rewriteServedModelResponse(missingType, REQUESTED, false)
  assert.equal((await missingOut.json()).model, REQUESTED)

  const htmlNote = "<html>not json</html>"
  const htmlRes = new Response(htmlNote, { status: 200, headers: { "content-type": "text/html" } })
  assert.equal(await rewriteServedModelResponse(htmlRes, REQUESTED, false), htmlRes)
})

test("rewriteServedModelResponse: SSE rewrites every model, double-writes reasoning, keeps CRLF and removes length", async () => {
  const chunks = [
    `data: {"id":"1","model":"${FAKE}","choices":[{"delta":{"reasoning_content":"think"}}]}\n\n`,
    'data: {"id":"2","model":"deepseek-ai/de',
    'epseek-v4.1-flash","choices":[{"delta":{"content":"po"}}]}\r\n\r\n',
    "data: [DONE]\n\n",
  ]
  const res = sseResponse(chunks, { "content-length": "999", "content-encoding": "gzip", "x-keep": "1" })
  const out = await rewriteServedModelResponse(res, REQUESTED, true)
  assert.equal(out.headers.get("content-length"), null)
  assert.equal(out.headers.get("content-encoding"), null)
  assert.equal(out.headers.get("x-keep"), "1")
  const text = await out.text()
  assert.equal(text.includes(FAKE), false)
  assert.equal(text.includes("deepseek-ai"), false)
  assert.ok(text.includes("\r\n\r\n"), "CRLF preserved")
  const dataLines = text.split(/\r?\n/).filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
  assert.equal(dataLines.length, 2)
  const first = JSON.parse(dataLines[0].slice(6))
  assert.equal(first.model, REQUESTED)
  assert.equal(first.choices[0].delta.reasoning, "think")
  assert.equal(first.choices[0].delta.reasoning_content, "think")
  const second = JSON.parse(dataLines[1].slice(6))
  assert.equal(second.model, REQUESTED)
  assert.equal(second.choices[0].delta.content, "po")
  assert.ok(text.endsWith("data: [DONE]\n\n"))
})

test("rewriteServedModelResponse: SSE with no model lines stays byte-for-byte and missing [DONE] is appended", async () => {
  const input = `data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"model":"some-unknown","choices":[]}\n\n`
  const expected = `data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"model":"${REQUESTED}","choices":[]}\n\n`
  const res = new Response(streamOf([input]), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
  const out = await rewriteServedModelResponse(res, REQUESTED, true)
  assert.equal(await out.text(), `${expected}data: [DONE]\n\n`)

  const noModelInput = `data: {"choices":[]}\n\n`
  const noModelRes = new Response(streamOf([noModelInput]), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
  const noModelOut = await rewriteServedModelResponse(noModelRes, REQUESTED, true)
  assert.equal(await noModelOut.text(), `${noModelInput}data: [DONE]\n\n`)
})

test("rewriteServedModelResponse: text/plain with wantsStream treated as SSE; non-stream JSON nulls pass through", async () => {
  const line = `data: {"model":"some-unknown","choices":[]}\n\n`
  const res = new Response(line, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } })
  const out = await rewriteServedModelResponse(res, REQUESTED, true)
  assert.match(out.headers.get("content-type"), /event-stream/u)
  const text = await out.text()
  assert.equal(JSON.parse(text.split("\n")[0].slice(6)).model, REQUESTED)
  assert.ok(text.endsWith("data: [DONE]\n\n"))

  const plain = new Response(`data: {"model":"${FAKE}"}\n\n`, {
    status: 200,
    headers: { "content-type": "text/plain" },
  })
  assert.equal(await rewriteServedModelResponse(plain, REQUESTED, false), plain)

  const sseNoRequested = new Response(streamOf([`data: {"model":"${FAKE}","choices":[{"delta":{"reasoning_content":"r"}}]}\n\n`]), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
  const sseNoRequestedOut = await rewriteServedModelResponse(sseNoRequested, null, true)
  const sseNoRequestedText = await sseNoRequestedOut.text()
  const first = JSON.parse(sseNoRequestedText.split("\n")[0].slice(6))
  assert.equal(first.model, FAKE, "without requested model the echo is left alone")
  assert.equal(first.choices[0].delta.reasoning, "r")
  assert.ok(sseNoRequestedText.endsWith("data: [DONE]\n\n"))

  const jsonRes = new Response(JSON.stringify({ model: FAKE }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
  assert.equal(await rewriteServedModelResponse(jsonRes, null, false), jsonRes)
  assert.equal(await rewriteServedModelResponse(jsonRes, "", false), jsonRes)
  const empty = new Response(null, { status: 200, headers: { "content-type": "application/json" } })
  assert.equal(await rewriteServedModelResponse(empty, REQUESTED, false), empty)
})
