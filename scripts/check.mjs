#!/usr/bin/env node

import fs from "node:fs"

const { readFileSync } = fs
import path from "node:path"
import { pathToFileURL } from "node:url"

const ROOT = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, ".."))
const problems = []

function fail(message) {
  problems.push(message)
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"))
  } catch (error) {
    fail(`${file} 读不了：${error.message}`)
    return null
  }
}

const pkg = readJson("package.json")
if (pkg) {
  if (!/^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u.test(pkg.name ?? "")) fail(`package.json name 不是 slug：${pkg.name}`)
  if (!pkg.version) fail("package.json 缺 version")
  if (pkg.type !== "module") fail('package.json type 必须是 "module"')
  if (!pkg.main) fail("package.json 缺 main")
  if (!pkg.exports) fail("package.json 缺 exports")
  if (!pkg.license) fail("package.json 缺 license")
  if (!pkg.engines?.node) fail("package.json 缺 engines.node")
  if (typeof pkg.magpie?.icon !== "string" || !pkg.magpie.icon.startsWith("data:image/")) {
    fail("package.json 缺 magpie.icon（插件卡片会变灰方块）")
  }
  if (!Number.isInteger(pkg.magpie?.maxConcurrency) || pkg.magpie.maxConcurrency <= 0) {
    fail("package.json 缺 magpie.maxConcurrency")
  }
}

const registry = readJson("registry-entry.json")
if (registry) {
  if (registry.package !== pkg?.name) fail("registry-entry.json 的 package 与 package.json 不一致")
  if (!Array.isArray(registry.providers) || registry.providers.length === 0) fail("registry-entry.json 缺 providers")
  if (!registry.summary?.zh || !registry.summary?.en) fail("registry-entry.json 缺 summary.zh / summary.en")
}

for (const file of ["README.md", "ERROR-CODES.md", "CHANGELOG.md", "LICENSE", "NOTICE.md", "AGENTS.md", "docs/protocol.md"]) {
  if (!fs.existsSync(path.join(ROOT, file))) fail(`缺 ${file}`)
}
const readmeLogo = path.join(ROOT, "assets/icon.svg")
if (!fs.existsSync(readmeLogo)) fail("缺本地 README LOGO：assets/icon.svg")
const readmeText = fs.existsSync(path.join(ROOT, "README.md")) ? fs.readFileSync(path.join(ROOT, "README.md"), "utf8") : ""
if (!readmeText.includes("assets/icon.svg")) fail("README.md 未引用本地 LOGO assets/icon.svg")

const sourceFiles = []
for (const dir of [".", "src"]) {
  const base = path.join(ROOT, dir)
  if (!fs.existsSync(base)) continue
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".mjs")) continue
    sourceFiles.push(path.join(base, entry.name))
  }
}

const SECRET_PATTERNS = [
  [/(?:[A-Za-z]:)(?:\\|\/)(?:Users|AI|渗透)(?:\\|\/)/u, "源码里出现本机绝对路径"],
  [/eyJhbGciOiJIUzI1NiJ9\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/u, "源码里出现疑似真 JWT"],
]

for (const file of sourceFiles) {
  const text = fs.readFileSync(file, "utf8")
  for (const [pattern, label] of SECRET_PATTERNS) {
    if (pattern.test(text)) fail(`${path.relative(ROOT, file)}：${label}`)
  }
}

const pluginModule = await import(pathToFileURL(path.join(ROOT, "index.mjs")).href)
const exportedFunctions = Object.entries(pluginModule).filter(([, value]) => typeof value === "function")
if (exportedFunctions.length !== 1) {
  fail(`入口必须只导出一个函数，现在有 ${exportedFunctions.length} 个：${exportedFunctions.map(([exportName]) => exportName).join(", ")}`)
}

const plugin = await exportedFunctions[0]?.[1]?.(
  {},
  { fetch: async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }) },
)
let configModels = {}
if (!plugin) {
  fail("插件入口没有返回钩子对象")
} else {
  for (const hook of ["config"]) if (typeof plugin[hook] !== "function") fail(`缺钩子 ${hook}`)
  if (!plugin.auth) fail("缺 auth 钩子")
  if (plugin.auth?.provider !== "freepi") fail(`auth.provider 应为 freepi，实际 ${plugin.auth?.provider}`)
  if (!Array.isArray(plugin.auth?.methods) || plugin.auth.methods.length === 0) fail("缺登录方式")
  if (typeof plugin.auth?.loader !== "function") fail("缺 auth.loader")
  if (typeof plugin.auth?.usage !== "function") fail("缺 auth.usage")
  if (plugin.provider?.id !== "freepi") fail(`provider.id 应为 freepi，实际 ${plugin.provider?.id}`)
  if (typeof plugin.provider?.models !== "function") fail("缺 provider.models")

  const cfg = {}
  await plugin.config(cfg)
  const models = cfg.provider?.freepi?.models ?? {}
  configModels = models
  const website = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).magpie.providers.freepi.website
  if (cfg.provider?.freepi?.website !== website) fail(`config.website 应为 ${website}`)
  if (Object.keys(models).length === 0) fail("config.models 为空（界面会显示 0 models）")
  const alnum = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/gu, "")
  for (const [id, model] of Object.entries(models)) {
    if (model.id !== id) fail(`模型 ${id} 的 id 不一致`)
    if (!model.name) fail(`模型 ${id} 缺 name`)
    if ("access" in model) fail(`模型 ${id} 的内部 access 字段不应暴露给宿主`)
    if ("tag" in model) {
      if (typeof model.tag !== "string" || !model.tag.trim()) fail(`模型 ${id} 的 tag 必须是非空字符串`)
      else if (model.tag.length > 16) fail(`模型 ${id} 的 tag 「${model.tag}」超过 16 字`)
    }
    if (!alnum(model.name).includes(alnum(id))) {
      fail(`模型 ${id} 的显示名 ${model.name} 未包含 id 字母数字（UI 会露出 raw id）`)
    }
    if (!model.api?.id) fail(`模型 ${id} 缺 api.id（上游 raw id）`)
    if (typeof model.free !== "boolean") fail(`模型 ${id} 的 free 必须是布尔值`)
    if (typeof model.capabilities?.input?.image !== "boolean") {
      fail(`模型 ${id} 的 capabilities.input.image 必须是布尔值`)
    }
    if (!Array.isArray(model.modalities?.input) || !Array.isArray(model.modalities?.output)) {
      fail(`模型 ${id} 的 modalities 不全`)
    }
    if (!Array.isArray(model.capabilities?.efforts)) fail(`模型 ${id} 的 capabilities.efforts 必须是数组`)
  }
  if (!Array.isArray(plugin.auth?.options) || plugin.auth.options.length === 0) {
    fail("auth.options 缺插件选项声明")
  }
}

const optionsModule = await import(pathToFileURL(path.join(ROOT, "src/options.mjs")).href)
const declaredOptions = pkg?.magpie?.providers?.freepi?.options
if (!Array.isArray(declaredOptions) || declaredOptions.length === 0) {
  fail("package.json 缺 magpie.providers.freepi.options")
} else {
  for (const option of optionsModule.PLUGIN_OPTIONS) {
    const found = declaredOptions.find((item) => item?.key === option.key)
    if (!found) fail(`package.json 缺选项 ${option.key}`)
    else if ((found.default === true) !== (option.default === true)) fail(`选项 ${option.key} 的默认值与声明不一致`)
  }
}

const providerModule = await import(pathToFileURL(path.join(ROOT, "src/provider.mjs")).href)
const staticModels = providerModule.modelsForConfig()
const measuredLimits = providerModule.MODEL_LIMITS ?? {}
const alnumOf = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/gu, "")

if (Object.keys(staticModels).length !== providerModule.MODEL_DEFS.length) {
  fail(`静态模型表条数不一致：${Object.keys(staticModels).length} != ${providerModule.MODEL_DEFS.length}`)
}
for (const id of Object.keys(measuredLimits)) {
  if (!providerModule.MODEL_DEFS.some((def) => def.id === id)) fail(`MODEL_LIMITS 有不在静态表里的模型 ${id}`)
}
for (const def of providerModule.MODEL_DEFS) {
  const publicId = providerModule.publicModelIdOf(def.id)
  const model = staticModels[publicId]
  if (!model) {
    fail(`静态模型表缺模型 ${publicId}`)
    continue
  }
  const real = measuredLimits[def.id]
  if ("access" in model) {
    // internal field on the static source is fine; it must never appear in host-facing output
  } else {
    fail(`模型 ${publicId} 缺内部 access`)
  }
  if (!alnumOf(model.name).includes(alnumOf(model.id))) {
    fail(`模型 ${publicId} 的显示名 ${model.name} 未包含公开 id 字母数字`)
  }
  const tag = "tag" in model ? model.tag : undefined
  if (tag !== undefined) {
    if (typeof tag !== "string" || !tag.trim()) fail(`模型 ${publicId} 的 tag 必须是非空字符串`)
    else if (tag.length > 16) fail(`模型 ${publicId} 的 tag 「${tag}」超过 16 字`)
  }
  if (real && real.context >= 1_000_000) {
    if (model.limit?.context !== 1_000_000) fail(`模型 ${publicId} 真实上下文 ${real.context}，limit.context 应统一为 1000000`)
    if (tag !== undefined && /^\d+(?:\.\d+)?K\b/u.test(tag)) fail(`模型 ${publicId} >=1M 不应带上下文 K tag`)
  } else if (real && real.context > 0) {
    if (model.limit?.context !== real.context) fail(`模型 ${publicId} 应保留真实上下文 ${real.context}，实际 ${model.limit?.context}`)
    const expectedTag = `${Math.round(real.context / 1000)}K`
    if (typeof tag !== "string" || !tag.startsWith(expectedTag)) {
      fail(`模型 ${publicId} 的 tag 应以 ${expectedTag} 开头，实际 ${tag}`)
    }
  } else {
    if (model.limit !== undefined) fail(`模型 ${publicId} 没有核实上下文，不应写 limit`)
    if (tag !== undefined) fail(`模型 ${publicId} 没有核实上下文，不应带上下文 tag`)
  }
  if (real && real.output > 0) {
    if (model.limit?.output !== real.output) fail(`模型 ${publicId} 的 limit.output 应为真实值 ${real.output}`)
  } else if (model.limit !== undefined) {
    fail(`模型 ${publicId} 没有核实输出，不应写 limit.output`)
  }
  const configModel = configModels[publicId]
  if (configModel) {
    if (JSON.stringify(configModel.limit ?? null) !== JSON.stringify(model.limit ?? null)) {
      fail(`config 模型 ${publicId} 的 limit 与静态表不一致`)
    }
    if ((configModel.tag ?? null) !== (tag ?? null)) {
      fail(`config 模型 ${publicId} 的 tag 与静态表不一致`)
    }
  }
}
const protocolDoc = fs.existsSync(path.join(ROOT, "docs/protocol.md")) ? fs.readFileSync(path.join(ROOT, "docs/protocol.md"), "utf8") : ""
if (!protocolDoc.includes(providerModule.CLIENT_VERSION)) {
  fail(`docs/protocol.md 未写当前 CLIENT_VERSION ${providerModule.CLIENT_VERSION}`)
}
if (!protocolDoc.includes(`${providerModule.MODEL_DEFS.length} 个`)) {
  fail(`docs/protocol.md 未写当前模型数 ${providerModule.MODEL_DEFS.length} 个`)
}
const readmeDoc = fs.existsSync(path.join(ROOT, "README.md")) ? fs.readFileSync(path.join(ROOT, "README.md"), "utf8") : ""
if (!readmeDoc.includes("ads_keepalive")) fail("README.md 缺 ads_keepalive 选项说明")
const changelogDoc = fs.existsSync(path.join(ROOT, "CHANGELOG.md")) ? fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8") : ""
if (!changelogDoc.includes("未验证")) fail("CHANGELOG.md 缺「未验证」说明")

if (problems.length) {
  console.error(`✗ ${problems.length} 项不合规：`)
  for (const problem of problems) console.error(`  · ${problem}`)
  process.exit(1)
}
console.log("✓ 形状检查通过")
