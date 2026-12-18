// Redact credentials and auth headers from text that may surface in error messages,
// logs, probe output and usage cards.

const PATTERNS = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{2,}\b/g, "[REDACTED]"],
  [/([?&])(token|access_token|key|api_key)=[^&\s]+/gi, "$1$2=[REDACTED]"],
  [/([?&])(ref|referral)=[^&\s,;)\]]+/gi, "$1$2=[REDACTED]"],
  [
    /("?(?:access[_-]?token|refresh[_-]?token|accessToken|refreshToken|id[_-]?token|authorization|api[_-]?key|client[_-]?secret|token)"?\s*[:=]\s*"?)(?!Bearer\b)[^"&\s,;}]+/gi,
    "$1[REDACTED]",
  ],
  [/\b(?:sk|key|cpak|cpk|cpa)-[A-Za-z0-9_-]{12,}\b/gi, "[REDACTED]"],
]

export function redactText(value) {
  let text = typeof value === "string" ? value : String(value ?? "")
  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement)
  return text
}

export function redactHeaders(headers = {}) {
  const entries =
    headers && typeof headers.forEach === "function" && !Array.isArray(headers)
      ? (() => {
          const list = []
          headers.forEach((value, key) => list.push([key, value]))
          return list
        })()
      : Array.isArray(headers)
        ? headers
        : Object.entries(headers ?? {})
  const out = {}
  for (const [key, value] of entries) {
    const name = String(key)
    out[name] = /authorization|token|api[-_]?key|cookie|signature|secret/i.test(name)
      ? "[REDACTED]"
      : redactText(value)
  }
  return out
}
