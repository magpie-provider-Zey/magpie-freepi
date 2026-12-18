// Line-preserving SSE stream safety net.
//
// - Buffers split lines across chunks; never buffers the whole response.
// - Preserves LF/CRLF, blank lines and untouched lines byte-for-byte.
// - Appends a missing `data: [DONE]` terminator at upstream EOF.
// - Stops reading and cancels the upstream reader right after `data: [DONE]`.
// - Applies first-chunk and idle timeouts; on timeout or read error emits one
//   SSE error frame (then `[DONE]`) and closes the stream.

import { redactText } from "./redact.mjs"

const DONE_LINE = /^data:\s*\[DONE\]\s*$/u

export function isDoneLine(line) {
  return typeof line === "string" && DONE_LINE.test(line)
}

function timeoutMessage(ms, firstChunk) {
  const span = ms < 1000 ? `${Math.max(1, Math.round(ms))} 毫秒` : `${Math.max(1, Math.round(ms / 1000))} 秒`
  return firstChunk ? `等待 free-pi 流式首包超时（${span}）` : `free-pi 流式响应空闲超时（${span} 没有新数据）`
}

function errorFrame(error, { firstChunk = false, ms = 0 } = {}) {
  const timedOut = error?.name === "TimeoutError" || error?.code === "stream_idle_timeout" || error?.code === "stream_first_chunk_timeout"
  const code = error?.code || (timedOut ? (firstChunk ? "stream_first_chunk_timeout" : "stream_idle_timeout") : "stream_error")
  const message = timedOut && ms > 0 ? timeoutMessage(ms, firstChunk) : redactText(error?.message ?? error ?? "流式响应读取失败")
  return { error: { message, type: "upstream_error", code, status: timedOut ? 504 : 502 } }
}

export function transformSseStream(body, transformLine, {
  idleTimeoutMs = 0,
  firstChunkTimeoutMs = 0,
  supplementDone = true,
} = {}) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const reader = body.getReader()
  let buffer = ""
  let outputTail = ""
  let sawDone = false
  let started = false
  let closed = false

  function emit(controller, text) {
    if (!text || closed) return
    controller.enqueue(encoder.encode(text))
    outputTail = (outputTail + text).slice(-4)
  }

  function eventBoundary() {
    if (!outputTail) return ""
    if (outputTail.endsWith("\n\n") || outputTail.endsWith("\r\n\r\n")) return ""
    if (outputTail.endsWith("\n")) return "\n"
    return "\n\n"
  }

  async function stopUpstream() {
    try {
      await reader.cancel()
    } catch {
    }
  }

  async function readChunk(isFirst) {
    const ms = isFirst ? firstChunkTimeoutMs : idleTimeoutMs
    if (!(ms > 0)) return reader.read()
    let timer
    try {
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), ms)
      })
      const result = await Promise.race([reader.read(), timeout])
      if (result?.timedOut) {
        const error = new Error(timeoutMessage(ms, isFirst))
        error.name = "TimeoutError"
        error.code = isFirst ? "stream_first_chunk_timeout" : "stream_idle_timeout"
        error.ms = ms
        error.firstChunk = isFirst
        throw error
      }
      return result
    } finally {
      clearTimeout(timer)
    }
  }

  async function closeWith(controller, frame) {
    emit(controller, eventBoundary() + `data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`)
    closed = true
    await stopUpstream()
    try {
      controller.close()
    } catch {
    }
  }

  async function pump(controller) {
    if (closed) return
    try {
      while (true) {
        const cut = buffer.indexOf("\n")
        if (cut >= 0) {
          const raw = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 1)
          const hasCr = raw.endsWith("\r")
          const line = hasCr ? raw.slice(0, -1) : raw
          const ending = hasCr ? "\r\n" : "\n"
          const out = typeof transformLine === "function" ? transformLine(line, ending) : line
          if (out && typeof out === "object") {
            if (out.halt) {
              await closeWith(controller, out.halt)
              return
            }
            const text = typeof out.raw === "string" ? out.raw : typeof out.line === "string" ? out.line : ""
            if (text) emit(controller, out.raw !== undefined ? text : text + ending)
            if (out.done || isDoneLine(line) || (out.raw === undefined && isDoneLine(text))) {
              sawDone = true
              // Preserve a blank line from the same chunk that closes the [DONE] event.
              if (buffer.startsWith("\r\n")) {
                buffer = buffer.slice(2)
                emit(controller, "\r\n")
              } else if (buffer.startsWith("\n")) {
                buffer = buffer.slice(1)
                emit(controller, "\n")
              }
              closed = true
              await stopUpstream()
              try {
                controller.close()
              } catch {
              }
              return
            }
            // Nothing emitted yet (for example a withheld candidate frame): keep pumping
            // instead of returning from pull with an empty queue, which would stall the reader.
            if (!text) continue
            return
          }
          emit(controller, out + ending)
          if (isDoneLine(line) || isDoneLine(out)) {
            sawDone = true
            // Preserve a blank line from the same chunk that closes the [DONE] event.
            if (buffer.startsWith("\r\n")) {
              buffer = buffer.slice(2)
              emit(controller, "\r\n")
            } else if (buffer.startsWith("\n")) {
              buffer = buffer.slice(1)
              emit(controller, "\n")
            }
            closed = true
            await stopUpstream()
            try {
              controller.close()
            } catch {
            }
            return
          }
          return
        }

        const isFirst = !started
        let result
        try {
          result = await readChunk(isFirst)
        } catch (error) {
          if (error?.name === "TimeoutError" || error?.code === "stream_idle_timeout" || error?.code === "stream_first_chunk_timeout") {
            await closeWith(controller, errorFrame(error, { firstChunk: Boolean(error.firstChunk ?? isFirst), ms: error.ms ?? 0 }))
            return
          }
          await closeWith(controller, errorFrame(error))
          return
        }

        if (result.done) {
          buffer += decoder.decode()
          if (buffer) {
            const out = typeof transformLine === "function" ? transformLine(buffer, "") : buffer
            if (out && typeof out === "object") {
              if (out.halt) {
                await closeWith(controller, out.halt)
                return
              }
              const text = typeof out.raw === "string" ? out.raw : typeof out.line === "string" ? out.line : ""
              if (text) emit(controller, text)
              if (out.done || isDoneLine(buffer) || (out.raw === undefined && isDoneLine(text))) sawDone = true
            } else {
              const finalDone = isDoneLine(buffer) || isDoneLine(out)
              emit(controller, out)
              if (finalDone) sawDone = true
            }
            buffer = ""
          }
          if (typeof transformLine?.flush === "function") {
            const rest = transformLine.flush()
            if (rest && typeof rest === "object") {
              if (rest.halt) {
                await closeWith(controller, rest.halt)
                return
              }
              if (typeof rest.raw === "string" && rest.raw) emit(controller, rest.raw)
              if (rest.done) sawDone = true
            } else if (typeof rest === "string" && rest) {
              emit(controller, rest)
            }
          }
          if (supplementDone && !sawDone) emit(controller, eventBoundary() + "data: [DONE]\n\n")
          closed = true
          try {
            controller.close()
          } catch {
          }
          return
        }

        started = true
        buffer += typeof result.value === "string" ? result.value : decoder.decode(result.value, { stream: true })
      }
    } catch (error) {
      await closeWith(controller, errorFrame(error))
    }
  }

  return new ReadableStream({
    pull(controller) {
      return pump(controller)
    },
    cancel(reason) {
      closed = true
      return reader.cancel(reason).catch(() => {})
    },
  })
}
