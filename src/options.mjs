// Plugin option declarations and host option reading.
// Option switches live under package.json magpie.providers.freepi.options and are also
// returned from the auth hook; the host exposes them through input.magpie.option(id, key).

import { PROVIDER } from "./provider.mjs"

export const PLUGIN_OPTIONS = Object.freeze([
  Object.freeze({
    key: "ads_keepalive",
    label: "广告保活",
    description:
      "对话前自动领取并上报 free-pi 广告，用来维持免费额度。默认开启；关闭后插件不发任何广告请求，免费额度可能无法保活。",
    default: true,
  }),
])

export function optionDefault(key) {
  const entry = PLUGIN_OPTIONS.find((option) => option.key === key)
  return entry ? entry.default === true : false
}

function hostOption(input, key) {
  try {
    const magpie = input?.magpie
    if (typeof magpie?.option !== "function") return undefined
    const value = magpie.option(PROVIDER, key)
    if (value === undefined || value === null) return undefined
    return Boolean(value)
  } catch {
    return undefined
  }
}

/** Read one boolean plugin option: host switch first, then the factory options object, then declaration default. */
export function optionBool(input, options, key) {
  const fromHost = hostOption(input, key)
  if (typeof fromHost === "boolean") return fromHost
  if (typeof options?.[key] === "boolean") return options[key]
  return optionDefault(key)
}

export function adsKeepaliveEnabled(input, options) {
  return optionBool(input, options, "ads_keepalive")
}
