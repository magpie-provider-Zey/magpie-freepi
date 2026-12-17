import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { PLUGIN_OPTIONS, adsKeepaliveEnabled, optionBool, optionDefault } from "../../src/options.mjs"

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))

test("package.json magpie.providers.freepi.options matches PLUGIN_OPTIONS", () => {
  const declared = pkg.magpie.providers.freepi.options
  assert.ok(Array.isArray(declared) && declared.length > 0)
  assert.deepEqual(declared.map((option) => option.key), PLUGIN_OPTIONS.map((option) => option.key))
  for (const option of PLUGIN_OPTIONS) {
    assert.match(option.key, /^[a-z0-9_]{1,40}$/u)
    assert.ok(option.label.trim().length > 0)
    assert.ok(option.description.includes("广告"))
    assert.equal(option.default, true)
    const found = declared.find((item) => item.key === option.key)
    assert.equal(found.default, option.default)
    assert.equal(found.label, option.label)
    assert.equal(found.description, option.description)
  }
  assert.equal(optionDefault("ads_keepalive"), true)
  assert.equal(optionDefault("missing"), false)
})

test("optionBool reads host magpie.option first, then factory options, then default", () => {
  const host = (value) => ({ magpie: { option: (provider, key) => (provider === "freepi" && key === "ads_keepalive" ? value : undefined) } })
  assert.equal(optionBool(host(false), undefined, "ads_keepalive"), false)
  assert.equal(optionBool(host(true), { ads_keepalive: false }, "ads_keepalive"), true)
  assert.equal(optionBool(host(undefined), { ads_keepalive: false }, "ads_keepalive"), false)
  assert.equal(optionBool(host(undefined), {}, "ads_keepalive"), true)
  assert.equal(optionBool({}, {}, "ads_keepalive"), true)
  assert.equal(optionBool(undefined, undefined, "ads_keepalive"), true)
  assert.equal(optionBool({ magpie: { option: () => { throw new Error("boom") } } }, { ads_keepalive: false }, "ads_keepalive"), false)
  assert.equal(adsKeepaliveEnabled(host(false), {}), false)
  assert.equal(adsKeepaliveEnabled(host(true), {}), true)
})
