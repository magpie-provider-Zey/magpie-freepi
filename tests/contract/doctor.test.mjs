import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { CLIENT_VERSION, MODEL_DEFS } from "../../src/provider.mjs"

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)))

test("doctor.mjs: offline no-token run reports JSON without secrets and makes no ad requests", () => {
  const env = { ...process.env }
  delete env.FREEPI_TOKEN
  const run = spawnSync(process.execPath, ["scripts/doctor.mjs"], { cwd: ROOT, env, encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
  const result = JSON.parse(run.stdout)
  assert.equal(result.ok, true)
  assert.equal(result.login.loggedIn, false)
  assert.equal(result.ads.triggered, false)
  assert.equal(result.ads.keepaliveDefault, true)
  assert.equal(result.catalog.staticCount, MODEL_DEFS.length)
  assert.equal(result.version.clientVersion, CLIENT_VERSION)
  assert.deepEqual(result.issues, [])
  assert.equal(run.stdout.includes("eyJ"), false, "doctor output must not print tokens")
})

test("doctor.mjs: missing accounts file is reported without crashing or leaking", () => {
  const env = { ...process.env }
  delete env.FREEPI_TOKEN
  const missing = path.join(ROOT, "tests", "fixtures", "does-not-exist.json")
  const run = spawnSync(process.execPath, ["scripts/doctor.mjs", "--accounts", missing], { cwd: ROOT, env, encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
  const result = JSON.parse(run.stdout)
  assert.equal(result.login.tokenSource, "accounts-read-failed")
  assert.equal(result.login.loggedIn, false)
})
