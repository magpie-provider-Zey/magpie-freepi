import { readFileSync } from "node:fs"

import {
  BASE,
  CONSENT_VERSION,
  ICON,
  PROVIDER,
  PROVIDER_NAME,
  SDK,
  modelsForProvider,
} from "./src/provider.mjs"
import { completeLogin, startDeviceFlow, tokenOf } from "./src/auth.mjs"
import { createClient } from "./src/client.mjs"
import { createAdKeeper } from "./src/ads.mjs"
import { createUsageReader } from "./src/usage.mjs"
import { createCatalogReader, createCatalogStore } from "./src/catalog.mjs"
import { filterModelsForAccount } from "./src/availability.mjs"
import { createRelay } from "./src/relay.mjs"
import { CODES, errorResponse } from "./src/errors.mjs"
import { PLUGIN_OPTIONS, adsKeepaliveEnabled } from "./src/options.mjs"
import { createPacingGate } from "./src/pacing.mjs"
import { redactText } from "./src/redact.mjs"

function errorText(error) {
  return redactText(String(error?.message ?? error ?? "登录失败"))
}

export const FreePiPlugin = async (ctx = {}, options = {}) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : globalThis.fetch
  const client = createClient({ fetchImpl })
  const pacing = createPacingGate()
  const adKeeper = createAdKeeper({ client, fetchImpl, logger: options?.logger, pacing })
  const usageReader = createUsageReader({ client })
  const catalogStore = createCatalogStore()
  const catalogReader = createCatalogReader({ client, logger: options?.logger, store: catalogStore })
  const adsEnabled = () => adsKeepaliveEnabled(ctx, options)
  // Login is not a read-only hook: only it kicks the launch banner, and only when ads_keepalive is on.
  const complete = (token) => completeLogin(token, { client, adKeeper: adsEnabled() ? adKeeper : null })
  const loginCallback = (loadToken) => async (_value, { signal } = {}) => {
    try {
      return await complete(await loadToken(signal))
    } catch (error) {
      return { type: "failed", error: errorText(error) }
    }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      const PROVIDER_WEBSITE = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).magpie.providers.freepi.website
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: SDK,
        api: BASE,
        // Same source as provider.models: last live /client-version snapshot, else static fallback.
        // No account yet: show only models usable without premium credits.
        models: filterModelsForAccount(catalogStore.current(), {}),
        searches: false,
      }
      cfg.provider[PROVIDER].website ??= PROVIDER_WEBSITE
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 1,
      options: PLUGIN_OPTIONS,

      methods: [
        {
          type: "oauth",
          label: "GitHub 设备码登录（推荐）",
          async authorize() {
            const flow = await startDeviceFlow({ client })
            const consent = client.consent(flow.sessionId, CONSENT_VERSION)
            consent.catch(() => {})
            return {
              url: flow.verificationUriComplete || flow.verificationUri,
              opened: false,
              method: "auto",
              instructions: flow.userCode
                ? `已打开 GitHub 授权页：输入代码 ${flow.userCode} 并确认。授权后会自动完成登录，不需要回来粘贴任何东西。`
                : "请在打开的 GitHub 页面完成授权；完成后会自动登录。",
              callback: loginCallback(async (signal) => {
                const res = await consent
                if (res.status !== 200) {
                  throw new Error(`提交 free-pi 条款同意失败：HTTP ${res.status}`)
                }
                return flow.waitForToken({ signal })
              }),
            }
          },
        },

        {
          type: "oauth",
          label: "粘贴 Bearer token",
          get prompts() {
            return [{
              type: "text",
              key: "token",
              message: "粘贴 free-pi 的 Bearer token",
              placeholder: "eyJhbGciOiJIUzI1NiJ9...",
              validate: (value) => (String(value ?? "").trim().length >= 20 ? undefined : "token 太短"),
            }]
          },
          async authorize(inputs) {
            const token = String(inputs?.token ?? "").trim()
            if (!token) throw new Error("token 为空")
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions: "正在向 free-pi 验证 token…",
              callback: loginCallback(async () => token),
            }
          },
        },
      ],


      async loader(getAuth) {
        const auth = await getAuth()
        const loaderBase = {
          baseURL: BASE,
          apiKey: "",
        }
        if (!tokenOf(auth)) {
          return {
            ...loaderBase,
            fetch: async () => errorResponse(401, CODES.signInRequired, "还没有登录 free-pi"),
          }
        }
        // Read-only hook: never trigger ads here. Per-turn ads are driven by the relay.
        return {
          ...loaderBase,
          fetch: createRelay({ getAuth, client, adKeeper, catalogReader, catalogStore, pacing, usageReader, adsEnabled }),
        }
      },

      async usage(getAuth) {
        let auth
        try {
          auth = await getAuth()
        } catch {
          return { error: "读取登录态失败", windows: [] }
        }
        return usageReader.read(auth)
      },
    },

    provider: {
      id: PROVIDER,
      async models(_fallback, { auth } = {}) {
        // Read-only hook: never trigger ads here.
        let models = catalogStore.current()
        let account = {}
        if (auth && tokenOf(auth)) {
          try {
            const live = await catalogReader.read(auth)
            if (live && Object.keys(live).length > 0) models = live
          } catch {
          }
          try {
            account = await usageReader.account(auth)
          } catch {
          }
        }
        return filterModelsForAccount(models, account)
      },
    },
  }
}
