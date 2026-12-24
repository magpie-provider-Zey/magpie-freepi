import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)))

test("probe-live.mjs: default dry-run exits 0 without token/network and prints plan", () => {
  const env = { ...process.env }
  delete env.FREEPI_TOKEN
  delete env.FREEPI_API_KEY
  const run = spawnSync(process.execPath, ["scripts/probe-live.mjs"], { cwd: ROOT, env, encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
  const plan = JSON.parse(run.stdout)
  assert.equal(plan.dryRun, true)
  assert.equal(plan.model, "deepseek-v4.1-flash-1214")
  assert.match(plan.note, /dry-run/u)
})

test("probe-live.mjs: dry-run with FREEPI_API_KEY shows official base/model and never prints the key", () => {
  const env = { ...process.env, FREEPI_API_KEY: "test-key" }
  delete env.FREEPI_TOKEN
  const run = spawnSync(process.execPath, ["scripts/probe-live.mjs"], { cwd: ROOT, env, encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
  const plan = JSON.parse(run.stdout)
  assert.equal(plan.dryRun, true)
  assert.equal(plan.mode, "api_key")
  assert.equal(plan.baseURL, "https://inference.freepi.ai/v1")
  assert.equal(plan.chatEndpoint, "https://inference.freepi.ai/v1/chat/completions")
  assert.equal(plan.model, "deepseek-v4.1-flash")
  assert.equal(run.stdout.includes("test-key"), false)
})

test("probe-live.mjs: legacy dry-run probes the upstream raw id, not the public Magpie id", () => {
  const env = { ...process.env }
  delete env.FREEPI_TOKEN
  delete env.FREEPI_API_KEY
  const run = spawnSync(process.execPath, ["scripts/probe-live.mjs"], { cwd: ROOT, env, encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
  const plan = JSON.parse(run.stdout)
  assert.equal(plan.model, "deepseek-v4.1-flash-1214")
  assert.equal(plan.upstreamModel, "deepseek-v4.1-flash")
  const apiRun = spawnSync(process.execPath, ["scripts/probe-live.mjs"], {
    cwd: ROOT,
    env: { ...env, FREEPI_API_KEY: "test-key" },
    encoding: "utf8",
  })
  const apiPlan = JSON.parse(apiRun.stdout)
  assert.equal(apiPlan.model, "deepseek-v4.1-flash")
  assert.equal("upstreamModel" in apiPlan, false)
})
