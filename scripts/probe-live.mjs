#!/usr/bin/env node

import fs from "node:fs"
import { normalizeToken } from "../src/auth.mjs"
import { createClient } from "../src/client.mjs"
import { createAdKeeper } from "../src/ads.mjs"
import {
  BASE,
  INFERENCE_BASE,
  INFERENCE_ORIGIN,
  OFFICIAL_API_MODEL_ID,
  ORIGIN,
  activeClientVersion,
  adoptClientVersion,
  apiModelIdOf,
} from "../src/provider.mjs"
import { redactText } from "../src/redact.mjs"

function argOf(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : ""
}

const live = process.argv.includes("--live")
const apiKey = normalizeToken(process.env.FREEPI_API_KEY || argOf("--api-key"))
let token = normalizeToken(process.env.FREEPI_TOKEN || argOf("--token"))
const accountsPath = argOf("--accounts")

if (!apiKey && !token && accountsPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(accountsPath, "utf8"))
    if (Array.isArray(parsed)) {
      token = normalizeToken(parsed?.[0]?.token)
      if (token && live) console.log(`从 ${accountsPath} 读到 ${parsed.length} 个账号，使用第 1 个`)
    } else {
      const entry = parsed?.freepi ?? Object.entries(parsed ?? {}).find(([key]) => key.startsWith("freepi"))?.[1]
      token = normalizeToken(entry?.access || entry?.key)
      if (token && live) console.log(`从 ${accountsPath} 读到 Magpie 登录态`)
    }
  } catch (error) {
    if (live) {
      console.error(`读 ${accountsPath} 失败：${error.message}`)
      process.exit(2)
    }
  }
}

const LEGACY_PUBLIC_MODEL = "deepseek-v4.1-flash-1214"
const legacyUpstreamModel = apiModelIdOf(LEGACY_PUBLIC_MODEL)
const apiKeyMode = Boolean(apiKey)
const plan = {
  dryRun: !live,
  mode: apiKeyMode ? "api_key" : "oauth",
  origin: apiKeyMode ? INFERENCE_ORIGIN : ORIGIN,
  baseURL: apiKeyMode ? INFERENCE_BASE : BASE,
  chatEndpoint: `${apiKeyMode ? INFERENCE_BASE : BASE}/chat/completions`,
  model: apiKeyMode ? OFFICIAL_API_MODEL_ID : LEGACY_PUBLIC_MODEL,
  ...(apiKeyMode ? {} : { upstreamModel: legacyUpstreamModel }),
  ads: apiKeyMode ? "skipped (API key mode)" : "enabled (legacy OAuth mode)",
  note: live
    ? "live：会发真实上游请求（legacy OAuth 模式还会看一次广告）"
    : "dry-run：默认不联网、不发广告/对话请求；加 --live 才真发请求",
}

if (!live) {
  console.log(JSON.stringify(plan, null, 2))
  process.exit(0)
}

const client = createClient()

if (apiKeyMode) {
  console.log(`api key: <hidden>（${apiKey.length} 字符）`)
  const chatResponse = await client.chat({
    token: apiKey,
    origin: INFERENCE_ORIGIN,
    stream: false,
    headers: {},
    bodyText: JSON.stringify({
      model: OFFICIAL_API_MODEL_ID,
      messages: [{ role: "user", content: "Reply with the single word OK." }],
      max_tokens: 64,
      stream: false,
    }),
  })
  const text = await chatResponse.text()
  let content = ""
  let model = ""
  try {
    const payload = JSON.parse(text)
    content = payload?.choices?.[0]?.message?.content ?? ""
    model = payload?.model ?? ""
  } catch {
  }
  console.log(`chat ${chatResponse.status} model=${redactText(model) || "?"} content=${JSON.stringify(redactText(content))}`)
  if (chatResponse.status !== 200) console.log(redactText(text).slice(0, 400))
  if (chatResponse.status !== 200) process.exit(1)
  console.log("✓ 真机自检通过（API Key）")
  process.exit(0)
}

if (!token) {
  console.error("缺 token：设 FREEPI_TOKEN / FREEPI_API_KEY，或传 --token / --api-key / --accounts <accounts.json | plugin-auth.json>")
  process.exit(2)
}
console.log(`token: <hidden>（${token.length} 字符）`)

const meResponse = await client.me(token)
if (meResponse.status !== 200) {
  console.error(`/me 失败：HTTP ${meResponse.status} ${redactText(meResponse.text).slice(0, 200)}`)
  process.exit(1)
}
const profile = meResponse.data ?? {}
console.log(`/me 200  handle=${profile.handle ?? "?"} tier=${profile.tier ?? "?"} `
  + `credits=${profile.remaining_credits_today ?? "?"}/${profile.allowance_credits ?? "?"}`)

const catalogResponse = await client.clientVersion(token)
if (catalogResponse.status === 200 && catalogResponse.data?.latest) {
  const adopted = adoptClientVersion(catalogResponse.data.latest)
  console.log(`client-version latest=${catalogResponse.data.latest} -> x-client-version ${adopted}`)
}

const keeper = createAdKeeper({ client })
const auth = { access: token, uid: profile.user_id }
const adResult = await keeper.force(auth)
const adOk = adResult?.ok === true
const adNoFill = !adOk && /HTTP 204\b/u.test(String(adResult?.error ?? ""))
console.log(adOk ? "ads ok" : adNoFill ? "ads skipped：no ad fill (HTTP 204)" : `ads FAILED：${redactText(adResult?.error ?? "")}`)

const chatRequest = () => client.chat({
  token,
  stream: false,
  headers: {
    "x-session-id": keeper.sessionFor(auth),
    "x-client-version": activeClientVersion(),
    "x-ad-context": "none",
    "x-turn-id": keeper.turnIdFor(auth),
  },
  bodyText: JSON.stringify({
    // 上游只认 raw id：公开 id deepseek-v4.1-flash-1214 直发上游会被当成另一个模型（403 model_requires_credits）。
    model: legacyUpstreamModel,
    messages: [{ role: "user", content: "Reply with the single word OK." }],
    max_tokens: 64,
    stream: false,
  }),
})
let chatResponse = await chatRequest()
if (chatResponse.status === 426) {
  const rejected = await chatResponse.clone().text().catch(() => "")
  if (/unofficial\s+(?:freepi|free-?pi)\s+client/iu.test(rejected)) {
    keeper.rotateSession(auth)
    console.log("chat 426 unofficial client -> rotated x-session-id, retrying once")
    chatResponse = await chatRequest()
  }
}
const text = await chatResponse.text()
let content = ""
let model = ""
try {
  const payload = JSON.parse(text)
  content = payload?.choices?.[0]?.message?.content ?? ""
  model = payload?.model ?? ""
} catch {
}
console.log(`chat ${chatResponse.status} model=${redactText(model) || "?"} content=${JSON.stringify(redactText(content))}`)
if (chatResponse.status !== 200) console.log(redactText(text).slice(0, 400))

if (chatResponse.status !== 200 || (!adOk && !adNoFill)) process.exit(1)
console.log("✓ 真机自检通过")
