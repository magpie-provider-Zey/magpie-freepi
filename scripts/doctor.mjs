#!/usr/bin/env node
// Read-only health check: login state, CLIENT_VERSION vs /client-version min/latest,
// catalog count and ads keepalive state. Never sends ad or chat requests, never prints tokens.

import fs from "node:fs"
import { normalizeToken } from "../src/auth.mjs"
import { createClient } from "../src/client.mjs"
import { CLIENT_VERSION, MODEL_DEFS, adoptClientVersion } from "../src/provider.mjs"
import { checkClientVersion } from "../src/catalog.mjs"
import { redactText } from "../src/redact.mjs"
import { PLUGIN_OPTIONS, optionDefault } from "../src/options.mjs"

function argOf(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : ""
}

function loadToken() {
  let token = normalizeToken(process.env.FREEPI_TOKEN || argOf("--token"))
  const accountsPath = argOf("--accounts")
  if (!token && accountsPath) {
    try {
      const parsed = JSON.parse(fs.readFileSync(accountsPath, "utf8"))
      if (Array.isArray(parsed)) {
        token = normalizeToken(parsed?.[0]?.token)
      } else {
        const entry = parsed?.freepi ?? Object.entries(parsed ?? {}).find(([key]) => key.startsWith("freepi"))?.[1]
        token = normalizeToken(entry?.access || entry?.key)
      }
    } catch {
      return { token: "", source: "accounts-read-failed" }
    }
  }
  return { token, source: token ? "env-or-args" : "none" }
}

const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const issues = []
const nodeMajor = Number(process.versions.node.split(".")[0])
if (nodeMajor < 22) issues.push(`Node ${process.versions.node} 低于要求（>=22）`)
if (!/^0\.6\.\d+$/u.test(CLIENT_VERSION)) issues.push(`CLIENT_VERSION 不是 0.6.x：${CLIENT_VERSION}`)
if (MODEL_DEFS.length === 0) issues.push("静态 MODEL_DEFS 为空")

const pkgOptions = pkg?.magpie?.providers?.freepi?.options
if (!Array.isArray(pkgOptions) || pkgOptions.length === 0) {
  issues.push("package.json magpie.providers.freepi.options 缺失")
} else {
  for (const option of PLUGIN_OPTIONS) {
    const found = pkgOptions.find((item) => item?.key === option.key)
    if (!found) issues.push(`package.json 缺选项 ${option.key}`)
    else if ((found.default === true) !== (option.default === true)) issues.push(`选项 ${option.key} 默认值不一致`)
  }
}

const { token, source } = loadToken()
const result = {
  ok: true,
  package: { name: pkg.name, version: pkg.version },
  runtime: { node: process.versions.node, platform: process.platform },
  version: {
    clientVersion: CLIENT_VERSION,
    min: "",
    latest: "",
    lagging: null,
  },
  catalog: {
    staticCount: MODEL_DEFS.length,
    liveCount: null,
    freeCount: null,
    defaultModel: "",
    defaultModelPresent: null,
  },
  ads: {
    keepaliveDefault: optionDefault("ads_keepalive"),
    triggered: false,
    note: "doctor 只读，不触发广告或对话请求",
  },
  login: {
    loggedIn: false,
    tokenSource: source,
    handle: "",
    tier: "",
    credits: "",
  },
  issues,
}

if (!token) {
  result.ok = issues.length === 0
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.ok ? 0 : 1)
}

result.login.loggedIn = true
const client = createClient()
try {
  const me = await client.me(token)
  if (me.status === 200 && me.data) {
    result.login.handle = String(me.data.handle ?? "")
    result.login.tier = String(me.data.tier ?? "")
    result.login.credits = `${me.data.remaining_credits_today ?? "?"}/${me.data.allowance_credits ?? "?"}`
  } else {
    issues.push(`/me HTTP ${me.status}${me.status === 401 ? "（登录态可能已过期）" : ""}`)
  }
} catch (error) {
  issues.push(`/me 失败：${redactText(error?.message ?? error).slice(0, 160)}`)
}

try {
  const live = await client.clientVersion(token)
  if (live.status === 200 && live.data) {
    const adopted = adoptClientVersion(live.data.latest)
    const status = checkClientVersion(live.data, adopted)
    result.version.clientVersion = adopted
    result.version.min = status.min
    result.version.latest = status.latest
    result.version.lagging = status.lagging
    if (status.lagging) issues.push(redactText(status.message))
    const models = Array.isArray(live.data.models) ? live.data.models.filter((m) => m?.unavailable !== true) : []
    result.catalog.liveCount = models.length
    result.catalog.freeCount = models.filter((m) => m?.free === true).length
    const defaultId = String(live.data.default_model ?? "").trim()
    result.catalog.defaultModel = defaultId
    result.catalog.defaultModelPresent = defaultId ? models.some((m) => String(m?.id) === defaultId) : null
    if (defaultId && !result.catalog.defaultModelPresent) issues.push(`default_model ${defaultId} 不在可用目录里`)
    if (models.length === 0) issues.push("线上目录没有可用模型")
  } else {
    issues.push(`/client-version HTTP ${live.status}`)
  }
} catch (error) {
  issues.push(`/client-version 失败：${redactText(error?.message ?? error).slice(0, 160)}`)
}

result.ok = issues.length === 0
console.log(JSON.stringify(result, null, 2))
process.exit(result.ok ? 0 : 1)
