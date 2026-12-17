export function b64url(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  let binaryString = ""
  for (const byte of bytes) binaryString += String.fromCharCode(byte)
  return btoa(binaryString).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "")
}

export function makeToken(payload = {}) {
  return `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(payload)}.test-signature`
}

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}

export function sse(body = "data: {}\n\n") {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  })
}

export function sseResponse(chunks, headers = {}) {
  const list = Array.isArray(chunks) ? chunks : [chunks]
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of list) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", ...headers },
  })
}

export function streamOf(chunks, { onCancel } = {}) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk)
      controller.close()
    },
    cancel(reason) {
      onCancel?.(reason)
    },
  })
}
