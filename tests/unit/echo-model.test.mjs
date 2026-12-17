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
const BACKEND_SHORT = "deepseek-v4.1-flash-1214"
const BACKEND_VENDOR = "deepseek-ai/deepseek-v4.1-flash-1214"
const BACKEND_VENDOR_1017 = "deepseek-ai/deepseek-v41-flash-1017"
const GLM_REQUESTED = "glm-5.3-flash"
const GLM_ECHO = "glm5.3flash"

test("servedEchoModelFor: known fake label, backend label, prefixed echo; unknown/null passthrough", () => {
  assert.equal(servedEchoModelFor(FAKE, REQUESTED), REQUESTED)
  assert.equal(servedEchoModelFor(FAKE, "freepi/particle"), "particle")
  assert.equal(servedEchoModelFor(BACKEND, REQUESTED), "deepseek-v4.1-flash-1214")
  assert.equal(servedEchoModelFor(BACKEND_SHORT, "particle"), null)
  assert.equal(servedEchoModelFor(BACKEND_VENDOR, REQUESTED), "deepseek-v4.1-flash-1214")
  assert.equal(servedEchoModelFor(BACKEND_VENDOR_1017, REQUESTED), "deepseek-v4.1-flash-1214")
  assert.equal(servedEchoModelFor(GLM_ECHO, GLM_REQUESTED), GLM_REQUESTED)
  assert.equal(servedEchoModelFor(`freepi/${REQUESTED}`, REQUESTED), REQUESTED)
  assert.equal(servedEchoModelFor(REQUESTED_RAW, REQUESTED), REQUESTED, "raw upstream echo maps to public id")
  assert.equal(servedEchoModelFor(`freepi/${REQUESTED_RAW}`, REQUESTED), REQUESTED)
  assert.equal(servedEchoModelFor(REQUESTED, REQUESTED_RAW), null, "public response to legacy raw request needs no rewrite")
  assert.equal(servedEchoModelFor(REQUESTED_RAW, REQUESTED_RAW), REQUESTED, "raw request echo normalizes to public id")
  assert.equal(servedEchoModelFor(REQUESTED, REQUESTED), null, "same as requested needs no rewrite")
  for (const other of ["particle", "deepseek-v4-pro", "some-other-model", "deepseek-ai/some-other-model", "default", "", null, undefined, 42, {}]) {
    assert.equal(servedEchoModelFor(other, REQUESTED), null, String(other))
  }
  assert.equal(servedEchoModelFor(FAKE, ""), null)
  assert.equal(servedEchoModelFor(FAKE, null), null)
})

test("servedEchoModelFor: deepseek-ai vendor echo and glm label are equivalent; real swaps pass through", () => {
  assert.equal(servedEchoModelFor(BACKEND_VENDOR, REQUESTED), "deepseek-v4.1-flash-1214")
  assert.equal(servedEchoModelFor(BACKEND_VENDOR, `freepi/${REQUESTED}`), "deepseek-v4.1-flash-1214")
  assert.equal(servedEchoModelFor(BACKEND_VENDOR_1017, REQUESTED), "deepseek-v4.1-flash-1214")
  assert.equal(servedEchoModelFor(GLM_ECHO, GLM_REQUESTED), GLM_REQUESTED)
  assert.equal(servedEchoModelFor(GLM_ECHO, `freepi/${GLM_REQUESTED}`), GLM_REQUESTED)
  assert.equal(servedEchoModelFor(REQUESTED, GLM_REQUESTED), null, "real swap to another catalog model is not rewritten")
  assert.equal(servedEchoModelFor(REQUESTED_RAW, GLM_REQUESTED), null, "real swap to raw deepseek is not rewritten")
  assert.equal(servedEchoModelFor(GLM_REQUESTED, REQUESTED), null, "real swap to glm is not rewritten")
  assert.equal(servedEchoModelFor("deepseek-ai/DeepSeek-V4.1-Flash", REQUESTED), null, "unobserved vendor label stays visible")
})

test("rewriteServedModelJsonText: rewrites known echoes and preserves other fields", () => {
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

  const backendOut = JSON.parse(rewriteServedModelJsonText(JSON.stringify({ model: BACKEND, choices: [] }), "particle"))
  assert.equal(backendOut.model, "deepseek-v4.1-flash-1214")

  const prefixed = JSON.parse(rewriteServedModelJsonText(JSON.stringify({ model: `freepi/${REQUESTED}` }), REQUESTED))
  assert.equal(prefixed.model, REQUESTED)
})

test("rewriteServedModelJsonText: unknown models, content literals, malformed and missing requested pass through", () => {
  for (const other of ["particle", "some-other-model", "deepseek-v4-pro"]) {
    const raw = JSON.stringify({ model: other, choices: [] })
    assert.equal(rewriteServedModelJsonText(raw, REQUESTED), raw)
  }
  const literal = JSON.stringify({
    model: "some-other-model",
    choices: [{ message: { content: `标签 ${FAKE} / ${BACKEND}` } }],
  })
  assert.equal(rewriteServedModelJsonText(literal, REQUESTED), literal)
  const broken = `{"model":"${FAKE}", "choices":[`
  assert.equal(rewriteServedModelJsonText(broken, REQUESTED), broken)
  assert.equal(rewriteServedModelJsonText("[]", REQUESTED), "[]")
  const valid = JSON.stringify({ model: FAKE })
  assert.equal(rewriteServedModelJsonText(valid, ""), valid)
  assert.equal(rewriteServedModelJsonText(valid, null), valid)
})

test("rewriteServedModelJsonText/rewriteSseDataLine/rewriteServedModelResponse: deepseek-ai vendor echo rewritten in JSON, SSE and both response shapes", async () => {
  const vendor = {
    model: BACKEND_VENDOR,
    choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
  }
  const vendorOut = JSON.parse(rewriteServedModelJsonText(JSON.stringify(vendor), REQUESTED))
  assert.equal(vendorOut.model, "deepseek-v4.1-flash-1214")
  assert.deepEqual(vendorOut.choices, vendor.choices)

  const oldVendor = JSON.parse(rewriteServedModelJsonText(JSON.stringify({ model: BACKEND_VENDOR_1017 }), REQUESTED))
  assert.equal(oldVendor.model, "deepseek-v4.1-flash-1214")

  const glmOut = JSON.parse(rewriteServedModelJsonText(JSON.stringify({ model: GLM_ECHO, choices: [] }), GLM_REQUESTED))
  assert.equal(glmOut.model, GLM_REQUESTED)

  const vendorLine = `data: {"model":"${BACKEND_VENDOR}","choices":[{"delta":{"content":"hi"}}]}`
  const vendorLineOut = rewriteSseDataLine(vendorLine, REQUESTED)
  assert.equal(JSON.parse(vendorLineOut.slice(6)).model, "deepseek-v4.1-flash-1214")
  assert.equal(JSON.parse(vendorLineOut.slice(6)).choices[0].delta.content, "hi")

  const noSpaceLine = `data:{"model":"${BACKEND_VENDOR}","choices":[]}`
  const noSpaceOut = rewriteSseDataLine(noSpaceLine, REQUESTED)
  assert.ok(noSpaceOut.startsWith("data:{"))
  assert.equal(JSON.parse(noSpaceOut.slice(5)).model, "deepseek-v4.1-flash-1214")

  const swapJson = JSON.stringify({ model: REQUESTED, choices: [] })
  assert.equal(rewriteServedModelJsonText(swapJson, GLM_REQUESTED), swapJson, "real swap JSON untouched")

  const jsonRes = new Response(JSON.stringify({ model: BACKEND_VENDOR, choices: [] }), {
    status: 200,
    headers: { "content-type": "application/json", "content-length": "999" },
  })
  const jsonOut = await rewriteServedModelResponse(jsonRes, REQUESTED, false)
  assert.equal(jsonOut.headers.get("content-length"), null)
  assert.equal((await jsonOut.json()).model, "deepseek-v4.1-flash-1214")

  const sseRes = new Response(streamOf([
    `data: {"model":"${BACKEND_VENDOR}","choices":[{"delta":{"content":"po"}}]}\n\n`,
    "data: [DONE]\n\n",
  ]), { status: 200, headers: { "content-type": "text/event-stream" } })
  const sseOut = await rewriteServedModelResponse(sseRes, REQUESTED, true)
  const sseText = await sseOut.text()
  assert.equal(sseText.includes(BACKEND_VENDOR), false)
  assert.equal(JSON.parse(sseText.split("\n")[0].slice(6)).model, "deepseek-v4.1-flash-1214")
  assert.ok(sseText.endsWith("data: [DONE]\n\n"))
})

test("rewriteSseDataLine: rewrites known echo model, preserves prefix formatting and literals", () => {
  const fakeLine = `data: {"model":"${FAKE}","choices":[{"delta":{"content":"${FAKE}"}}]}`
  const out = rewriteSseDataLine(fakeLine, REQUESTED)
  const payload = JSON.parse(out.slice("data: ".length))
  assert.equal(payload.model, REQUESTED)
  assert.equal(payload.choices[0].delta.content, FAKE, "content literal untouched")

  const backendLine = `data: {"model":"${BACKEND}","choices":[]}`
  assert.equal(JSON.parse(rewriteSseDataLine(backendLine, REQUESTED).slice(6)).model, "deepseek-v4.1-flash-1214")

  const prefixedLine = `data: {"model":"freepi/${REQUESTED}","choices":[]}`
  assert.equal(JSON.parse(rewriteSseDataLine(prefixedLine, REQUESTED).slice(6)).model, REQUESTED)

  const noSpace = `data:{"model":"${FAKE}"}`
  const noSpaceOut = rewriteSseDataLine(noSpace, REQUESTED)
  assert.ok(noSpaceOut.startsWith("data:{"))
  assert.equal(JSON.parse(noSpaceOut.slice(5)).model, REQUESTED)

  const tabbed = `data:\t{"model":"${FAKE}"}`
  assert.ok(rewriteSseDataLine(tabbed, REQUESTED).startsWith("data:\t{"))
})

test("rewriteSseDataLine: non-data, DONE, unknown, broken JSON and no requested model pass through", () => {
  const untouched = [
    "",
    ": ping",
    "event: message",
    "id: 1",
    "data: [DONE]",
    "data: ",
    `data: {"model":"some-unknown","choices":[{"delta":{"content":"${FAKE}"}}]}`,
    `data: {"model":"particle","choices":[]}`,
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

test("rewriteServedModelResponse: JSON known echo rewritten and content headers removed; unknown JSON returned as same object", async () => {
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

  const unknownBody = JSON.stringify({ model: "some-unknown", choices: [] })
  const unknown = new Response(unknownBody, { status: 200, headers: { "content-type": "application/json" } })
  const same = await rewriteServedModelResponse(unknown, REQUESTED, false)
  assert.equal(same, unknown, "unknown echo returns the original Response object")
  assert.equal(await same.text(), unknownBody)

  const broken = `{"model":"${FAKE}", "choices":[`
  const brokenRes = new Response(broken, { status: 200, headers: { "content-type": "application/json" } })
  const brokenOut = await rewriteServedModelResponse(brokenRes, REQUESTED, false)
  assert.equal(await brokenOut.text(), broken)

  const html = JSON.stringify({ model: FAKE })
  const htmlRes = new Response(html, { status: 200, headers: { "content-type": "text/html" } })
  assert.equal(await rewriteServedModelResponse(htmlRes, REQUESTED, false), htmlRes)
})

test("rewriteServedModelResponse: SSE rewrites known echo, double-writes reasoning, keeps CRLF and removes length", async () => {
  const chunks = [
    `data: {"id":"1","model":"${FAKE}","choices":[{"delta":{"reasoning_content":"think"}}]}\n\n`,
    `data: {"id":"2","model":"deepseek-v4-fla`,
    `sh-202605","choices":[{"delta":{"content":"po"}}]}\r\n\r\n`,
    "data: [DONE]\n\n",
  ]
  const res = sseResponse(chunks, { "content-length": "999", "content-encoding": "gzip", "x-keep": "1" })
  const out = await rewriteServedModelResponse(res, REQUESTED, true)
  assert.equal(out.headers.get("content-length"), null)
  assert.equal(out.headers.get("content-encoding"), null)
  assert.equal(out.headers.get("x-keep"), "1")
  const text = await out.text()
  assert.equal(text.includes(FAKE), false)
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

test("rewriteServedModelResponse: SSE unknown model lines remain byte-for-byte and missing [DONE] appended", async () => {
  const input = `data: {"model":"some-unknown","choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"model":"${REQUESTED}","choices":[]}\n\n`
  const res = new Response(streamOf([input]), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
  const out = await rewriteServedModelResponse(res, REQUESTED, true)
  assert.equal(await out.text(), `${input}data: [DONE]\n\n`)
})

test("rewriteServedModelResponse: text/plain with wantsStream treated as SSE; non-stream plain untouched; nulls pass through", async () => {
  const line = `data: {"model":"${FAKE}","choices":[]}\n\n`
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

  const jsonRes = new Response(JSON.stringify({ model: FAKE }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
  assert.equal(await rewriteServedModelResponse(jsonRes, null, false), jsonRes)
  assert.equal(await rewriteServedModelResponse(jsonRes, "", false), jsonRes)
  const empty = new Response(null, { status: 200, headers: { "content-type": "application/json" } })
  assert.equal(await rewriteServedModelResponse(empty, REQUESTED, false), empty)
})
