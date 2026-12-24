# Changelog

## 0.1.18 本地打磨 r16 — 2026-12-24（未发布）

同类 id 映射排查（对比 OfficeAce 把公开 id 映射回旧裸 id 发上游的问题）：

- `scripts/probe-live.mjs`：旧版 OAuth 真机探测之前把公开 id `deepseek-v4.1-flash-1214` 直接发上游，实测上游回 `403 model_requires_credits`（上游只认 raw id `deepseek-v4.1-flash`，直发 raw id 200）；改为经 `apiModelIdOf` 映射后发 raw id。dry-run 计划多打印 `upstreamModel`（仅旧版 OAuth 模式）。
- `scripts/probe-live.mjs`：广告位无填充（`/ads/next` HTTP 204）时记为 `ads skipped：no ad fill (HTTP 204)`，不再判失败挡掉后面的 chat 自检；chat 命中 426 `unofficial Freepi client` 时换一次 `x-session-id` 重试（与 relay 一致）。
- `src/relay.mjs`：非 2xx 兜底增加 400/422 的 `bad_request` hint；错误响应加 `x-magpie-error-model` 头（实际发往上游的模型 id），JSON 错误体的顶层与 `error` 对象补 `model`，便于看出是哪个 id 出错。上游 `code`/`message`/状态码/原有头保持原样。
- 排查结论：静态表 32 条公开 id 与 `api.id` 逐条一致，只有 `deepseek-v4.1-flash-1214 → deepseek-v4.1-flash` 一条映射且上游 raw id 实测 200；目录 `unavailable: true` 读的是上游实时字段（当前仅 `ling-3.0-flash`，实测 409 `model_at_capacity`），不是本地写死的旧结论。
- 测试：`tests/contract/probe.test.mjs`（legacy dry-run 带 `upstreamModel`、API Key 模式不带）、`tests/contract/relay-resilience.test.mjs`（403/404/400/429 错误带 `x-magpie-error-model` 与 `error.model`、无别名模型用请求 id）；`node --test` 226/226 通过；`node scripts/check.mjs` 通过。
- 文档：`README.md`、`AGENTS.md`、`ERROR-CODES.md`、`docs/protocol.md` 同步错误模型 id 与 probe-live 行为。
- 未验证：上游对未知模型名不报错（实测未知 id 200 并回落 `deepseek-v4.1-flash`），因此无法靠 404 判断别名错配；本次以「直发 raw id 200 / 直发公开 id 403」实测为准。

## 0.1.18 本地打磨 r15 — 2026-12-24（未发布）

修复 `freepi/deepseek-v4.1-flash-1214` 经 3426 实发 426「You are using an unofficial Freepi client」：

- 根因（真上游对照实测）：上游认得插件旧的固定 `x-session-id`（`magpie-<uid 前 12 位>`，账号固定值），对它一律回 426；官方 CLI 的 `x-session-id` 是每个会话新生成的 uuidv7。同一 token、同一组其它头，只换 `x-session-id` 为随机 uuid / 随机 hex / 改前缀或长度都返回 200；旧值连发 3 次全 426，换回旧值仍 426。与 `x-client-version` 无关（0.6.36 与 0.6.45 都用新会话 id 实测 200）。
- `src/auth.mjs`：`sessionIdOf` 改为按 token 在进程内缓存一个随机生成的 uuidv7 形状会话 id（`newSessionId`：48 位毫秒时间戳 + version 7 + 随机），不再从 uid 拼 `magpie-…`；新增 `rotateSessionId` / `resetSessionIds`（测试用）。
- `src/ads.mjs`：`createAdKeeper` 新增 `rotateSession(auth)`，换新 id 后账号记录里的 session 同步更新，对话与广告继续共用同一个。
- `src/relay.mjs`：`x-session-id` 每次发送时从 `chatHeaders()` 取；`426` 且归类为 `unofficial_client` 时换新会话 id 重试一次（最多一次，不循环）；普通版本门槛 426 不重试。
- `src/errors.mjs`：新增 `unofficial_client` 分类（匹配 `unofficial Freepi client` 文案）与中文 hint；不再把它显示成「客户端版本过旧」。
- 测试：`tests/unit/auth.test.mjs`（uuidv7 形状、同 token 复用、不同 token 不同、rotate、无 uid 泄露）、`tests/unit/ads.test.mjs`（rotateSession 后广告用新 id）、`tests/unit/errors.test.mjs`（unofficial_client 分类）、`tests/contract/relay.test.mjs`（426 unofficial 换 id 重试成功 / 再拒透传 426 且只重试一次 / 版本门槛 426 不重试）、`tests/contract/mount.test.mjs`（x-session-id 为 uuid 形状）；`node --test` 223/223 通过；`node scripts/check.mjs` 通过。
- 文档：`docs/protocol.md`、`AGENTS.md` 同步会话 id 规则与 426 例外；未改 `CLIENT_VERSION`、未改 `package.json` 版本。
- 未验证：部署后 3426 实发结果见 STATE.md 记录。

## 0.1.18 本地打磨 r14 — 2026-12-24（未发布）

五项小改进：并发会话自动释放、`x-client-version` 跟随 latest、请求体字段保守归一、402 用 `refill_at` 冷却、403 `ads_required` 补看广告重试。

- `src/client.mjs`：重新加入 `sessionReset(token)`（只带 `Authorization` 的 `POST /session/reset`，5 秒超时）；APP 头改为每次请求读取 `activeClientVersion()`。
- `src/provider.mjs`：新增 `MAX_CLIENT_VERSION = "0.6.99"`、`compareClientVersions`、`usableClientVersion`、`activeClientVersion`、`adoptClientVersion`、`resetClientVersion`；latest 须为同 `0.6` 系列三段版本号、不低于静态 `CLIENT_VERSION` 且不超过上限，单调只升不降，否则回落 0.6.36。
- `src/catalog.mjs`：`noteVersion` 把 `latest` 经 `adoptClientVersion` 校准为 `x-client-version`；`versionStatus` 记录生效值 `current` 与 `staticCurrent`；取不到/超上限/失败时保留静态值并继续按落后告警。
- `src/relay.mjs`：`409 concurrent_session` 每账号 60 秒间隔内最多一次 `POST /session/reset`，按 `Retry-After`/`retry_after_seconds`/`clears_at` 等待（缺省重试延迟，封顶 30 秒）后重试一次；`403 ads_required` 在广告保活开启时调用 `adKeeper.force` 补看一次广告，成功才重试一次（每请求一次上限）；请求体新增保守归一（无 `system` 消息时 `developer`→`system`，缺 `max_tokens` 时 `max_completion_tokens`→`max_tokens`，未知字段不动）；402 冷却传入 `usageReader.refillAt(auth)`。
- `src/cooldown.mjs`：新增 `refillRemainingMs`、`createSessionResetLimiter`；402 取 `refillAt` 剩余时长（受 `maxCooldownMs` 约束，已过期回落 `cooldown402Ms`），429 仍按 `Retry-After`。
- `src/usage.mjs`：`createUsageReader` 新增同步 `refillAt(auth)`，只读缓存、过期返回空、不发网络。
- `src/errors.mjs`：`concurrent_session` 文案改为说明已尝试释放并重试一次；`upgrade_required` 改为 getter，读当前 `activeClientVersion()`。
- `index.mjs`：插件实例共享一个 `createSessionResetLimiter()` 并传给 relay，多个 loader 实例共享每账号 60 秒 reset 上限。
- `scripts/probe-live.mjs`、`scripts/doctor.mjs`：版本头/版本体检改用校准后的值。
- 测试：`tests/contract/relay.test.mjs`（409 reset 重试/限频/非该码不 reset、403 ads_required 补看成功/失败/关闭保活）、`tests/contract/relay-resilience.test.mjs`（请求体归一、402 refill_at 与回落）、`tests/unit/client.test.mjs`（sessionReset 头、版本头跟随 latest 与回落）、`tests/unit/cooldown.test.mjs`（refill_at 三态与 429 不受影响、reset limiter）、`tests/unit/usage.test.mjs`（refillAt 只读缓存）、`tests/unit/catalog.test.mjs`（latest 采用/超上限/缺失/失败回落、usable/adopt 单调）；`node --test` 218/218 通过；`node scripts/check.mjs` 通过。
- 文档：`README.md`、`AGENTS.md`、`ERROR-CODES.md`、`docs/protocol.md` 同步新行为与例外；未改静态 `CLIENT_VERSION`、未改 `package.json` 版本。
- 未验证：未发真实上游 409/403 ads_required/402 请求；真实 `/session/reset` 与 `ads_required` 补看流程、最新上游的 latest 数值只按 free-pi-cli 源码与离线 mock 覆盖；未部署到本机 magpie 安装目录。

## 0.1.18 本地打磨 r13 — 2026-12-23（未发布）

修复 GitHub 设备码登录轮询在真实 `/auth/token` 待授权返回 HTTP 200 `{status:"pending"}` 时提前失败的问题（issue #1）：

- 根因：`src/auth.mjs` 的 `waitForToken` 只认 `r.status === 200 && r.data?.token`，随后对 200 无 token 直接抛 502「设备码登录返回成功但没有 token」。真实上游待授权是 200 `{status:"pending"}`（`slow_down` 带 `retry_after`），终态 `expired_token`/`access_denied` 在 502 `{code:"upstream_error",message:...}`，`consent_required` 是 403，`account_ceiling` 是 429。
- `src/auth.mjs`：200 分支改为：有非空 token 直接返回；`status === "pending"` 或 `code`/`error` 为 `authorization_pending`/`pending`/`slow_down` 继续；`retry_after`（秒）取 `max(当前等待, retry_after*1000)` 且不回落；`consent_required`、`expired_token`/`access_denied`/`invalid_grant`、`account_ceiling` 立即失败；可解析但无字段的 JSON 对象继续；正文不是 JSON 对象（如门户 HTML）连续 2 次报 502 `upstream_error`，收到可识别响应清零。非 200 分支同时读 `code`/`error` 与 `message`：终态立即报 401 `sign_in_required`，`consent_required`、`account_ceiling` 立即失败（后者带上游 message、429 `rate_limited`）；`slow_down` 仍 +5 秒；其余非 200 连续 6 次报 503 `upstream_unavailable`，任意 200 清零；404 与过期文案、signal 中止（499）不变。
- 测试：`tests/unit/auth.test.mjs` 新增 12 个用例（200 pending 两次后拿 token、retry_after 粘性、一直 pending 到设备码过期、200 空对象后成功、连续两次 `data:null` 报 502、可识别响应清零异常计数、200 的 `code`/`error: authorization_pending`、502 `expired_token`/`access_denied`、403 `consent_required`、200 `consent_required`、429 `account_ceiling`、非 200 `slow_down` +5 秒、非 200 连续 6 次 5xx 报 503 与中途 200 清零）；保留既有 12 个用例。
- 文档：`docs/protocol.md`、`AGENTS.md` 同步 `/auth/token` 形状、终态与轮询规则；未改 `CLIENT_VERSION`。
- 未验证：未发真实上游设备码登录请求复测；按本机 free-pi-cli 0.6.36 源码与离线 mock 覆盖。

## 0.1.18 本地打磨 r12 — 2026-12-21（未发布）

修复旧接口流式 `: keepalive` 等 SSE 元数据行让预读提前判定为普通回答的问题：

- 根因：旧端点流式响应可能以 `: keepalive` 注释/`event:` 等元数据行开头，且 `content-type` 为 `text/plain`；r11 的 guard 只在 `text/event-stream` 下忽略这些行，于是把 `: keepalive` 当成正文，预读提前结束；随后到达的 `Note from Freepi:` 提示只能以 SSE error 帧返回（HTTP 200），宿主不换组内成员，桌面显示「API 出现错误」。2026-12-21 03:16 routing 日志再次出现 freepi `status:200` + 该提示，下一请求进入 60 秒冷却。
- `src/echo-model.mjs`：guard 无条件把 `:` 注释、`event:`/`id:`/`retry:` 元数据行（含 BOM 与前导空白）当元数据，不因它们提前判定开头不是提示。
- 测试：`tests/contract/note-guard.test.mjs` 新增 `text/plain` + `: keepalive` 注释后命中提示返回 403、`text/plain` + `event:` 后命中提示返回 403、`text/plain` + keepalive 正常回答返回 200 保留全部帧；`node --test` 195/195。
- 文档：README / docs/protocol / CHANGELOG 同步；未改 `CLIENT_VERSION`。
- 未验证：真实上游每日 $5 额度已到上限（03:18 探针返回 `429 daily_cap`），修复后未再发真实流式请求复测；离线 mock 复现了 `text/plain` + `: keepalive` + 提示路径。

## 0.1.18 本地打磨 r11 — 2026-12-21（未发布）

处理流式 2xx 命中旧接口 `Note from Freepi:` 提示时仍让 Claude Desktop 显示「API 出现错误」的问题：

- 根因：stream 请求在上游返回 200 头后先向 magpie 返回 HTTP 200，命中提示时只能在 SSE 里发 error 帧；magpie 对 200 不算失败、不会换组内下一个成员（routing 日志 `tries` 只有 `freepi:200` + error，`retryable` 对 403 会换人）。
- `src/echo-model.mjs`：line guard 新增 `decided` / `note` 状态；`rewriteServedModelResponse` 在 `looksSse` 分支先预读开头帧直到判定「不是提示」（或 `[DONE]` / EOF），命中提示直接返回真正的 `403 api_key_required` JSON（并取消上游），不再先发 200 + SSE error 帧；普通回答把已读帧原样回放后继续流式。纯 role / 空内容帧与 SSE `event:`/`id:`/`retry:`/注释行不会提前判定；普通回答已流出后正文才出现提示时仍按 SSE error 帧截断。
- `src/relay.mjs`：无需改动；`onNote` 冷却与 403 响应链路复用。
- 测试：`tests/contract/note-guard.test.mjs`、`tests/contract/api-key.test.mjs` 更新为流式命中即 403；新增 role-only 正常流保留全部帧、`event:` 元数据行后再命中提示、普通回答流出后提示仍截断等用例；`node --test` 192/192 通过。
- 文档：`README.md`、`AGENTS.md`、`ERROR-CODES.md`、`NOTICE.md`、`docs/protocol.md`、`PROVENANCE.md` 同步；版本 0.1.18。
- 未验证：未发真实上游请求验证；普通流式回答的响应头会等到第一段可判定内容到达才发出（通常即首字，最长受首包 60 秒超时约束）。

## 0.1.17 本地打磨 r10 — 2026-12-21（未发布）

处理旧接口 200 正文偶尔返回 `Note from Freepi:` 限制提示时，单次请求要等 9–76 秒才失败换人的问题：

- 根因：命中提示后 `src/relay.mjs` 已在 2xx 分支先调用 `cooldown.noteSuccess(token)`，且 2xx 拦截路径从不记失败冷却；下一次路由继续把请求发给旧接口账号，再次等几十秒才失败。
- `src/echo-model.mjs`：`rewriteServedModelResponse` 新增 `onNote` 回调，非流式命中提示、流式 line guard 命中并输出 SSE error 帧时各回调一次（只回调一次，回调异常不影响拦截）；流式签名短语命中时立即停读并取消上游，不再等 `blocked later.`、4000 字或 EOF。
- `src/relay.mjs`：2xx 分支拿到响应后不再先清冷却；未命中提示才 `noteSuccess(token)`，命中提示经 `cooldown.noteFailure(token, 403, null, { code: "api_key_required" })` 记冷却。
- `src/cooldown.mjs`：新增 `DEFAULT_COOLDOWN_API_KEY_MS = 1 分钟` 与 `cooldownApiKeyMs` 选项；403 的 `api_key_required` 走该窗口（通用 403 仍 1 分钟；非 2xx 的 `api_key_required` 仍由 relay 跳过、不冷却）。
- 测试：新增非流式/SSE 命中后冷却与快速失败用例、签名命中上游挂起即停用例、`api_key_required` 冷却窗口用例；`node --test` 189/189 通过。
- 文档：`README.md`、`AGENTS.md`、`NOTICE.md`、`PROVENANCE.md` 同步；版本 0.1.17。

## 0.1.16 本地打磨 r9 — 2026-12-18（未发布）

处理 free-pi 旧接口返回的 `Note from Freepi: ...` 提示（此前被当正常模型回答透传），并接入官方 Inference API / API Key：

- 根因：旧端点 `https://api.freepi.ai/v1/chat/completions` 返回 HTTP 200，正文/内容为 `Note from Freepi: this endpoint is for Freepi's own apps...`；插件旧逻辑把 2xx 响应当正常回答改写/透传，没有识别该提示。
- 官方事实（2026-12-18 公开核对）：https://freepi.ai/docs/api 给出 OpenAI 兼容 base URL `https://inference.freepi.ai/v1`、认证头 `Authorization: Bearer <YOUR_API_KEY>`、API Key 创建页 `https://freepi.ai/dashboard/api`，公开模型只有 `deepseek-v4.1-flash`；公开 `GET https://inference.freepi.ai/v1/models` 返回该单一模型。文档未说明旧 GitHub 登录 token 可用于新端点，也未说明 API Key 可用于 `/me`、广告或 `/client-version`。
- 新增 `src/freepi-note.mjs`：识别 `Note from Freepi:` + 签名短语，支持 JSON `content`、SSE `delta`/`message`、`text/plain`、跨 chunk 与跨多帧；流式前缀候选帧暂留，命中后丢弃并输出 SSE error 帧，不把提示当 assistant 文本透传。
- `src/errors.mjs` / `src/relay.mjs` / `src/echo-model.mjs` / `src/sse.mjs`：新增 `403 api_key_required`（流式 200 已发出时改为 SSE error 帧 `status:403` + `[DONE]`），中文 hint 指向 `https://freepi.ai/dashboard/api`、`https://inference.freepi.ai/v1`、`deepseek-v4.1-flash`；保留上游原文但经 `src/redact.mjs` 脱敏（新增 `ref`/`referral` 查询参数打码）；非 2xx 同类提示保留状态码并加 hint/kind，不触发冷却；正常以 `N`/`Note from Freepi: hello` 开头的回答不受影响（签名不命中会回放）。
- `index.mjs` / `src/auth.mjs` / `src/client.mjs` / `src/provider.mjs` / `src/catalog.mjs`：新增 `api` 登录方式（保存 `{type:"api", key}`，不打日志、不把 Key 发往旧版 `/me`/广告接口）；`isApiKeyAuth` 区分旧版 OAuth 与 API Key；loader `baseURL` 按认证方式选择（API Key → `https://inference.freepi.ai/v1`；旧版 → `https://api.freepi.ai/v1`）；`config.provider.freepi.api` 默认改官方新地址；API Key 模式聊天只带 `Authorization: Bearer`，聊天模型经 `apiModelIdOf` 映射为 `deepseek-v4.1-flash`，跳过广告，`/models` 与 `provider.models` 走官方 `GET /v1/models`（失败静态兜底单模型 `deepseek-v4.1-flash-1214`，默认 true、`api.url` 为新 base、保留 1M 上下文规则与显示名）；API Key 模式 `usage` 返回空窗口且不调用旧版 `/me`。旧版 OAuth 的 GitHub 登录、32 模型目录、广告保活与请求头保持不变。
- `scripts/probe-live.mjs`：默认改为 dry-run（不联网、不要求 token，打印端点/模型/模式）；加 `--live` 才发真实请求；支持 `FREEPI_API_KEY` / `--api-key` 走新端点，旧 `FREEPI_TOKEN` 保持原逻辑。`README.md`（保留本地 LOGO）、`ERROR-CODES.md`、`AGENTS.md`、`docs/protocol.md`、`NOTICE.md`、`PROVENANCE.md` 同步，版本 0.1.16。
- 测试：新增 `tests/unit/freepi-note.test.mjs`、`tests/contract/note-guard.test.mjs`、`tests/contract/api-key.test.mjs`、`tests/contract/probe.test.mjs`，覆盖提示出现在非流式 JSON content、SSE data 帧（单帧/跨帧/跨 chunk）、`text/plain`、非 2xx、401、脱敏、hint、正常回答不误伤、新 base/模型映射/API Key 请求头（假 key `test-key`）、API Key 模型目录与兜底、usage 不调用旧版 `/me`、旧版兼容与 probe dry-run；更新 mount 测试。离线测试 185 个全部通过；`node scripts/check.mjs`、`node scripts/doctor.mjs`、`node scripts/probe-live.mjs` 均 exit 0。
- 已验证：仓库离线 `node --test` 185/185、`node scripts/check.mjs`、`node scripts/doctor.mjs`、`node scripts/probe-live.mjs`（默认 dry-run）；公开文档/公开 `/v1/models` 核对（WebFetch，未带凭据）。
- 未验证：未用真实 API Key 向 `inference.freepi.ai/v1/chat/completions` 发对话；未验证 API Key 格式/长度/过期、限流、`/me`/广告/旧 `/client-version` 对 API Key 的行为、旧 GitHub 登录 token 是否可用于新端点；上游 Notes 真实响应形态仅按任务描述与四种可能形态做 mock；未部署到 `C:\Users\85703\.config\magpie` 安装目录、未 reload magpie、未改配置/凭据；官方 API 文档示例写 `max_context_size = 131072`，新端点实际上下文未复测，插件继续保留现有 1M 归一规则。

## 0.1.15 本地打磨 r8 — 2026-12-18（未发布）

按真实上下文/输出与账号可用性收口模型列表，并统一回显为请求的公开模型 id：

- `src/provider.mjs`：新增 `MODEL_LIMITS`（20 个实测模型，来源 2026-12-18 `freepi.ai/models/compare.md` + `/client-version` `stats_id` 的 OpenRouter 复核）；`modelEntry` 对真实上下文 >= 1,000,000 的 17 个模型统一写 `limit.context = 1,000,000`（前端显示 1M）且不加上下文 tag；3 个 <1M 模型保留真实值并带 K 值 tag（131K/262K/524K），已有 tag 合并为 `K值 · 原tag` 且不超过 16 字；`mergeModelTag` 按码点截断（不拆代理对），无上下文 tag 时原 tag 也截到 16 字；其余 12 个未核实模型省略 `limit`（移除 `CLI_CONTEXT_WINDOW` / `CLI_MAX_OUTPUT` 猜测）；移除 `FAKE_SERVED_MODEL_LABELS` / `KNOWN_MODEL_ECHO_ALIASES`。
- `src/catalog.mjs`：目录的上下文/输出字段继续优先于静态实测表，经 `modelEntry` 统一 1M 归一与 tag 合并；上下文读取补上 `max_input_tokens`（非正值跳过看后续字段）；支持目录自带 `tag`。
- `src/availability.mjs`：`filterModelsForAccount` 过滤为空时回退原目录（剥离内部 `access`、保留 tag）；`premium_only` 只认 `premium_credits > 0` 或覆盖该模型的 active perk（不再凭 `credit_usd` / `subscription` 放宽）；已知账号 `remaining_credits_today <= 0` 且 bonus / regular wallet / credit_usd 都 <= 0 时隐藏 `free` 模型；`free_unlimited` 始终保留。
- `src/echo-model.mjs`、`src/relay.mjs`：所有 2xx 响应（含 201/202）的 `model` 无条件改写为请求的公开模型 id（旧 raw 请求也归一公开 id），SSE 每个 data JSON 与非流式 JSON 都执行；非流式 2xx 即使没有 json content-type 也尝试解析 JSON；移除已知回声标签门与固定目标别名；保留 `[DONE]` / CRLF / reasoning 双写 / 超时。
- 测试：156 个离线测试全过；更新目录/挂载/可用性/回声/relay 断言，新增 1M 归一、K tag 合并、无上下文 tag 原 tag 截断与代理对安全、`max_input_tokens` 读取、未知模型不写 limit、availability 空结果回退、free 额度耗尽、未知 raw id/厂商前缀流式与非流式回显、201 响应与 served 一致性用例；`scripts/check.mjs` 改为校验全部 32 条模型的 limit/tag/名称规则，不再禁止 tag。
- 文档：README、AGENTS、NOTICE、PROVENANCE、`docs/protocol.md`、`ERROR-CODES.md` 同步，版本 0.1.15。
- 已验证：仓库 `node --test` 156/156、`node scripts/check.mjs` 通过；对照 `freepi.ai/models/compare.md` 实时表核对 20 个有值模型。
- 未验证：未同步安装目录、未 reload magpie、未发真实上游对话请求；12 个未公开上下文的模型保持省略 `limit`；`free` 额度耗尽隐藏、201 与无 json content-type 回显基于 CLI 源码与离线 mock，未做真机请求。

## 0.1.14 本地打磨 r7 — 2026-12-18（未发布）

按账号权限筛选模型列表，替代 0.1.13 的满屏可用性标签：

- `src/provider.mjs`：`MODEL_DEFS` 每条模型带 `access`（3 个 `free_unlimited`、6 个 `free`、23 个 `premium_only`），
  `modelEntry` 透传内部 `access`，不再用 `premium` 标志。
- `src/catalog.mjs`：目录条目按 `access` 映射；旧目录缺少 `access` 时按 `free`/`note` 推断，未知非免费模型保守归 `premium_only`。
- `src/usage.mjs`：新增 `buildAccount(me)` 与 `usageReader.account(auth)`（与额度共用 60 秒 `/me` 缓存），
  取 `premium_credits`、`credit_usd`、`subscription`、`active_perks` 等权限字段，只保留安全字段。
- `src/availability.mjs`：重写为 `filterModelsForAccount(models, account)`；`free_unlimited`/`free` 始终显示，
  `premium_only` 仅在有 premium credits（或对应 active perk）时显示；顺序 free_unlimited → free → premium_only；
  输出不带 `tag`/`access`。当前无 premium credits 的账号只看到 9 个免费模型，不再显示必 403 的 GPT-6.3 Astra 等。
- `index.mjs`、`src/relay.mjs`：`config.models`、`provider.models`、`/v1/models` 统一按账号权限筛选。
- 测试：更新/新增 149 个离线测试；检查脚本改为禁止模型带 `tag` 或泄漏 `access`。
- 错误提示：403 正文含 “This conversation belongs to another free-pi account” 时归类为 `conversation_ownership`，中文 hint 提示回到原账号或新开对话、不要在同一分组混用多个 free-pi 账号。
- 文档：README、AGENTS、NOTICE、PROVENANCE、`docs/protocol.md` 同步，版本 0.1.14。

## 0.1.13 本地打磨 r6 — 2026-12-17（未发布）

模型列表按当前账号标注可用性并排序，让用户直接看出哪些模型能用、哪些不能用：

- 新增 `src/availability.mjs`：`accountStateOfUsage` 从 `/me` 额度窗口取 tier 与今日剩余积分；
  `availabilityOf` / `annotateModels` 给每个模型加 `tag` 并排序，不修改目录 store。
  标签：`免费无限`、`可用 · 扣积分 xN`、`今日不可用 · 积分不足`、`需积分 xN`、`需高级积分`、
  `当前不可用 · 需高级积分`。
- `src/provider.mjs` 给目录里 `note` 含 `premium credits` 的模型（`Kimi K3.1 Pro`）打内部 `premium` 标志；
  `annotateModels` 输出时去掉该内部字段，只留宿主认识的 `tag`。
- `index.mjs`：静态 `config.models` 带无账号标签；`provider.models` 登录后读只读 `/me`（60 秒缓存，不发广告/对话）
  并返回按可用性排序的标签；未登录或读取失败回退未知标签。
- 排序：免费无限 → 可用/未知积分（倍率从低到高）→ 高级积分 → 当前不可用（倍率从低到高）。
- 测试：新增 `tests/unit/availability.test.mjs`（5 个），更新挂载/目录来源测试，离线测试 142 → 147 个全部通过；
  `scripts/check.mjs` 增加每个模型必须有 `tag` 的检查。
- 文档：README 增加模型可用性标签表，AGENTS / NOTICE / PROVENANCE / `docs/protocol.md` 同步，版本 0.1.13。
- 已验证：仓库离线测试 147/147、`node scripts/check.mjs` 通过；已装插件同步重载，宿主缓存 32 个模型均带标签、
  顺序符合分组，3426 `/v1/models` 返回正常；补丁集与 reapply 校验通过。
- 未验证：桌面 UI 目检未重测；young 账号 Kimi 的真实 403 仅在旧记录与单测中体现，未再发真实付费请求。

## 0.1.12 本地打磨 r5 — 2026-12-17（未发布）

公开模型 id 与上游 raw id 分离：free-pi 的 `DeepSeek V4.1 Flash 1214` 在 Magpie 里改为公开 id
`deepseek-v4.1-flash-1214`，上游 raw id 仍为 `deepseek-v4.1-flash`（Magpie 侧不再露出无版本后缀的旧 id）：

- `src/provider.mjs` 新增 `PUBLIC_MODEL_IDS` / `API_MODEL_IDS`、`publicModelIdOf` / `apiModelIdOf`；
  `modelEntry` 输出 `id = 公开 id`、`api.id = 上游 raw id`，静态表与动态目录都以公开 id 为键，
  显示名固定为 `DeepSeek V4.1 Flash 1214`。
- 新增 `PUBLIC_MODEL_NAMES` 统一显示名：`GLM-5.3-Flash`、`GLM-5.4`、`GLM-4.7-Flash-Heretic · Defense`、
  `Kimi K3.1 Pro`（去掉 premium credits 后缀）、`MiMo V2.6 Flash`、`Amazon Ergo 1.0`、
  `DeepSeek V4.1 Flash 1017 Ultrafast`；每个显示名都包含公开 id 的字母数字，UI 不再打印 raw id。
- 包名从 `@baijiu666/magpie-freepi` 改为 `magpie-freepi`（registry-entry 同步），移除会发布公共 npm 的
  `.github/workflows/publish.yml`；`scripts/probe-live.mjs` 改用公开 id 请求。
- `src/catalog.mjs` 的目录条目映射公开 id/raw id；默认模型比较仍按 raw 目录 id 匹配。
- `src/relay.mjs` 请求转发前用 `apiModelIdOf` 把公开 id 映射回 raw id；旧 `freepi/deepseek-v4.1-flash`
  请求继续兼容。`src/echo-model.mjs` 把等价回声（含 raw id、公开 id、provider 前缀和已知上游池标签）
  统一归一为公开 id，未知模型与真实换模型继续透传。
- 测试：更新目录/挂载/relay/回声断言并补充公开↔raw 映射、旧 raw 请求兼容、真实换模型与全部模型
  显示名不含 raw id 的断言；离线测试 142 个全部通过。
- 文档：README、AGENTS、NOTICE、PROVENANCE、`docs/protocol.md` 同步公开 id、显示名、包名与安装方式。
- 已验证：`magpie plugin off/on` 重载，3426 `/v1/models` 返回公开 id；3426 流式最小请求 HTTP 200，响应 `model` 与 `usage.jsonl` 的 `model`/`served` 均为 `deepseek-v4.1-flash-1214`；离线测试 142/142、`node scripts/check.mjs` 通过；配置迁移备份与 SHA-256 已记。
- 未验证：桌面 UI 目检与真机多轮回合/工具调用未重测；历史 `usage.jsonl` 旧 `served` 行不回溯。

## 0.1.11 本地打磨 r4 — 2026-12-17（未发布）

第四轮回显归一：上游会把 `deepseek-v4.1-flash` 响应 `model` 回显成 `deepseek-ai/...` 上游池标签，
`glm-5.3-flash` 回显成 `glm5.3flash`，magpie 会把该值记为 `usage.jsonl` 的 `served`：

- 回声别名：`src/provider.mjs` 的 `KNOWN_MODEL_ECHO_ALIASES` 新增 `deepseek-ai/deepseek-v4.1-flash-1214`、
  `deepseek-ai/deepseek-v41-flash-1017` → `deepseek-v4.1-flash`，`glm5.3flash` → `glm-5.3-flash`；
  `src/echo-model.mjs` 的 `ECHO_LABELS` 由该表键生成，SSE 与 JSON 两条重写路径自动生效。
  仅收录 usage 有证据的等价标签，未知标签与真实换模型（如请求 `glm-5.3-flash` 回 `deepseek-v4.1-flash`）继续透传。
- 测试：`tests/unit/echo-model.test.mjs` 与 `tests/contract/relay-resilience.test.mjs` 新增 deepseek-ai 变体、
  `glm5.3flash` 的 JSON/SSE 改写与真实换模型透传断言；离线测试 138 → 141 个。
- 文档：`docs/protocol.md` 已知回声列表、`AGENTS.md` 测试数、README 功能与已知限制同步。
- 未验证：未 reload magpie 宿主、未发真实上游请求；宿主把响应 `model` 写入 `usage.jsonl` 的链路未在运行中复测；
  历史 `usage.jsonl` 已落盘的 raw `served` 行不回溯改写。

## 0.1.11 本地打磨 r2 — 2026-12-17（未发布）

对标 marvis 独立插件与 bohr 私有分支的第二轮打磨：

- 回显与 SSE 安全网：新增 `src/echo-model.mjs` 与 `src/sse.mjs`。成功 JSON/SSE 只重写已知回声 `model`
  （`deepseek-v4-flash-202605` 假标签、`deepseek/deepseek-v4.1-flash-1214` / `deepseek-v4.1-flash-1214`
  后端标签、`freepi/<模型>` 等价回声），未知透传；SSE 逐行跨 chunk 保留 LF/CRLF/空行，缺 `[DONE]` 补齐，
  收到 `[DONE]` 停读并取消上游，`reasoning_content` ↔ `reasoning` 双写，首包 60s / 空闲 300s 超时发 error 帧。
- 错误分类与提示：`errors.mjs` 新增 `classifyUpstream` 与中文 hint；403/404/409/426/429/5xx 保留状态、`code`/`message`
  与 `Retry-After`，JSON 错误体追加 `hint`（`error.hint`）和 `x-freepi-error-kind` 头；新增 `src/redact.mjs`
  用于错误/日志/探测/usage 输出；非法 JSON 只报字符数；修超时双前缀。
- 请求韧性：新增 `src/pacing.mjs` 同账号节流+抖动闸（广告与 chat 共用，relay 等本轮广告最多 4s）；
  `src/cooldown.mjs` 402（5 分钟）/ 403（1 分钟）/ 429（按 `Retry-After`，上限 30 分钟）短冷却，冷却期回
  `429 account_cooldown`；流式改用首包超时（连接 60s + SSE 首包/空闲）替代 600s 总上限，非流式保留 600s。
- 广告保活安全默认：`package.json` / `auth.options` 新增 `ads_keepalive`（默认开，可关）；只读钩子
  `loader` / `provider.models` / `usage` 不再触发广告；广告失败不引入定时退避；删除 `client.sessionReset` 死代码。
- 模型目录同源：`createCatalogStore` 让 `config` 与 `provider.models` 共用目录快照；`default_model` 优先；
  `cleanName` 清前导装饰符（`✨`）；`modelEntry` 支持目录提供的 context/output/efforts，缺失时保留 CLI 默认且不臆造。
- 工程验收：测试分层到 `tests/unit` / `tests/contract` / `tests/fixtures` / `tests/live` 并新增回显/SSE/错误/脱敏/
  冷却/节流/选项/首包超时/共享目录测试；新增 `scripts/doctor.mjs`、`.github/workflows/test.yml`、`NOTICE.md`；
  README 补模型表/文件对照/已知限制/选项；修正 `docs/protocol.md` 版本与模型数、`AGENTS.md` 版本与测试数；
  `check.mjs` 增补选项与文档事实校验。
- 未验证：magpie 宿主未 reload，新代码未在 3425/3426 真机运行；未抓真实 SSE 流样本，SSE 行为只由 fixture/mock 覆盖；
  上游仓库 404 无法走 `plugin update`；广告与 chat 并发是否真会触发 409/429、0.6.36 下广告保活兼容性、
  真实流式 `[DONE]`/`reasoning_content` 字段、`deepseek-v4.1-flash` 实际后端版本均未验证。

## 0.1.11 — 2026-12-16

- `magpie.name` 按官方名称改为 `free-pi`，与单 provider `providers.freepi.name` 一致；插件包名与安装方式不变。
- 验证：`node scripts/check.mjs` 通过；`node --test` 67 项通过；skill check 通过。
- 未验证：上游仓库 404 无法走 npm/发布流；0.6.36 真机 chat/广告是本地补丁前序探针的旁证，不是 0.1.11 发布记录。

## 0.1.10 — 2026-12-01

- 额度卡片去掉伪造的 0% 进度条与「广告保活」状态窗口：上限未知时只显示余额钱包，
  额度字段全缺时不画窗口。广告保活仍在后台运行。
- 未验证：本版只改额度卡片，未留下真机卡片复测记录。

## 0.1.9 — 2026-11-22

- 修正 CLI 0.6.23 的最大输出：`MAX_OUTPUT_TOKENS` 是 **32768**，不是 8192（context 仍 200000）。
- 静态兜底目录刷新到 2026-11-22 的 28 个可用模型（新增 Gemini 4 Carbon/Hydrogen/Neon、
  GPT-6.2 Astra、GPT-OSS 20B、Inkling 2 Mini、Ling 3.0/3.1 Flash、Qwen 3.7 Flash、Solar Mini 4）。
- 错误处理以「非 2xx 原样透传」为准：426 / `upgrade_required`、`403 consent_required`、
  `premium_allowance` / `reward_required` 均保留上游状态码、正文与 `Retry-After`；仅 401 在有登录失效证据时加 `X-Magpie-Sign-In: expired`，402 加 `kept`。
- 广告节奏对齐 CLI 的 launch 复用：session start 的 launch banner 被第一条用户消息复用
  （60 分钟内），不再重复取；宿主重试同一 body 也复用 turnId，不重复计 turn。
- 登录不再 await 广告；设备码 consent 与打开 GitHub 页并行，登录返回更快。
- 目录请求加 30 秒失败负缓存 + stale-while-revalidate，`/client-version` 抖动时不再每次
  阻塞 5 秒；`Retry-After` 优先，`/session/reset` 超时从 20s 降到 5s。
- 清理死代码与重复：client 的 `origin` / `clientVersion` / `readJson.ok/headers`、errors 的
  `url/internal`、重复的 `detailOf`、`runSlot` / `fetchCatalog` / 冗余 `register` 导出；
  会话名、错误体解析、登录 callback、turnId 生成各收成一处。
- 测试 66 个。
- 未验证：本版真机广告/chat 记录未随仓库保存，仅有离线测试结论。

## 0.1.8 — 2026-11-18

- 修复上游 426 `free_pi_error`：服务端要求 `free-pi-cli >= 0.6.21`，插件原来发 0.6.19。
  现在按官方 npm 最新 **0.6.23** 发 `x-client-version`。
- chat 头补上 0.6.23 的 `x-ad-context: none`（无广告上下文时显式 opt-out）。
- 静态兜底目录刷新到 2026-11-18 的 18 个模型：新增 `hy4-flash`（x0.2）；
  `deepseek-v4-pro` x5.9、`kimi-k3.1-pro` x22 / premium credits、`solar-pro-4` x1.2、
  `mimo-v2.6-flash` x0.8、`qwen3.5-35b-darkbloom` x2.1、`qwen3.6-plus-uncensored` x37、
  `deepseek-v4.1-flash-1017-ultrafast` x1.6 / 600tps。
- 测试 59 个。
- 未验证：0.6.23 真机响应未随仓库保存。

## 0.1.7 — 2026-11-12

- 恢复多模态输入：`deepseek-v4.1-flash`（文本/图片）、`glm-5.3-flash`（文本/图片/视频）、
  `kimi-k3.1-pro`（文本/图片/视频）、`mimo-v2.6-flash`（文本/图片/音频/视频）。
  之前照抄 CLI 的 `input=["text"]` 是错的 —— 那是 CLI 自己走 vision 工具的配置；
  Magpie 直接透传图片，按实测/站点详情页标注。上下文/输出/reasoning/工具仍按 CLI。
- `kimi-k3.1-pro` 在 `young` 账号上会 403 `model_requires_credits`；插件把它映射成
  429 `rate_limited`，让 Magpie 自动换一个 `established` 账号（实测 established 可跑）。
- 测试 59 个。
- 未验证：多模态实测仅文字记载，无本机原始日志。

## 0.1.6 — 2026-11-12

- 去掉设备码登录里的条款 prompt（用量卡片上那块「同意并继续/不同意」）。
  条款移到 README「登录与条款」；登录时仍按 CLI 自动 `POST /auth/consent`（4）。
- 测试 57 个。
- 未验证：设备码条款流程未记录复测。

## 0.1.5 — 2026-11-12

- 修正广告节奏：**150 秒是旧 Python 反代的经验值，不是官方 CLI**。CLI 的真实行为是
  session start / 每个新用户消息取一条 banner + impression，每 5 个用户轮次取一条
  inline，banner 为 Gravity 时跳过 inline。插件改为同样的 turn 驱动，删掉 150s
  定时器和定时退避；tool 续轮沿用同一 turn id，不重复刷广告。
- 测试 58 个（广告测试按 turn 重写）。
- 未验证：turn 节奏按 CLI 逆向实现，未附真机广告日志。

## 0.1.4 — 2026-11-12

- 清理未使用代码：`DEVICE_TIMEOUT_MS`、`modelEntries` 导出、`_internal`、client 的
  `request`/`readJson` 暴露、广告的 `forceByToken` / `uid` / `lastSeen`、usage 的
  `clear`、`sleep` / `modelsResponse` / `CATALOG_TTL_MS` 的多余导出，以及
  `modelNotFound` / `concurrencyConflict` 两个从未使用的错误码。
- 全面对齐 CLI 的默认模型：按 `models[0].id`（当前 `particle`）标 default；
  静态兜底也把 `particle` 放第一。
- `/client-version` 请求补上 CLI 的 `x-freepi-cost-exp: 1`。
- 请求头严格对齐 CLI：`/auth/*`、`/me`、`/client-version`、`/ads/impression`
  不再带多余的 `x-client-*`；`/session/reset` 只带 authorization（与
  `/close-other-session` 一致）。
- 测试 60 个。
- 未验证：清理后未留真机回归记录。

## 0.1.3 — 2026-11-12

- 去掉 `auth.checkin` 钩子：free-pi 没有每日签到，免费额度靠后台广告保活。
  之前返回 `inactive` 仍会让宿主在用量里画「立即签到」，现在整块入口消失。
- 未验证：无签到为界面/协议推断，未附上游签到接口探针记录。

## 0.1.2 — 2026-11-12

逆向官方 `free-pi-cli@0.6.19` 的 dist 后，把插件对齐到 CLI 的真实行为：

- **模型目录改为动态**：`provider.models` 调 `GET /client-version`，按官方的
  `free` / `usage_x` / `section` / `note` 生成条目，过滤 `unavailable`；
  10 分钟缓存，失败回 `MODEL_DEFS` 静态兜底（17 个可用模型）。
- **模型能力按 CLI 的 provider 配置统一**：context 200,000 / max output 8,192 /
  纯文本输入 / `reasoning: true` / 工具由 agent 提供 / `cost: 0`。
  不再使用网页的 1M 上下文与图片/视频模态声明（CLI 走自己的 vision 工具）。
- **对话请求头**：带 `x-session-id` + `x-client-version` + `x-turn-id`，与 CLI 的
  `buildProviderConfig` / turn header 扩展一致。
- **广告**：`/ads/next` 带 `x-turn-id`；Gravity 广告先 GET `imp_url`
  （只允许 `https://*.trygravity.ai|com`），再上报 `imp_fired: true`；
  其它来源省略该字段。
- **设备码登录**：先弹出条款同意（consent_version=4），设备码 session 建立后
  调 `POST /auth/consent`，再轮询 `/auth/token`，与 CLI 顺序一致。
- 测试 60 个。
- 未验证：CLI 0.6.19 逆向细节未附原始摘录。

## 0.1.1 — 2026-11-12

模型表扩到 [freepi.ai/models](https://freepi.ai/models) 的完整清单（17 个）：

- **4 个免费无限**：`deepseek-v4.1-flash`（默认）、`deepseek-v4-flash`、`glm-5.3-flash`、`particle`，仍标 `free: true`。
- **13 个按用量计费**：`free: false`，带上站点的 `~Nx usage` 倍率（`rate`），不会进 Free first 优先档。
- 上下文 / 输出 / 输入模态 / 工具 / 推理 / 发布日期按各模型详情页填写；站点没给规格的
  Defense 系列与 Ultrafast 版不编 `limit`，保守标 text-only、不声明工具。
- `particle` 的工具调用 2026-11-12 实测通过，转为 `toolcall: true`。
- 测试 56 个（新增完整模型表的免费/倍率/模态/规格断言）。
- 未验证：模型规格来自站点页面，未逐项实测。

## 0.1.0 — 2026-11-12

首个版本：把 `freepi-proxy` 的 Python 反代改写成 magpie 原生插件。

- **登录**：GitHub 设备码登录（`/auth/github/device` + `/auth/token` 轮询）；
  也支持直接粘贴 Bearer token。
- **广告保活**：进程级调度器，每 150 秒对每个账号拉 banner / inline 两条广告并上报曝光；
  失败按 30s / 60s / 120s 退避。
- **对话转发**：`/v1/chat/completions` 流式 / 非流式透传；200 的 `Response` 原样交回。
- **并发处理**：`409 concurrent_session` 自动 `/session/reset` 重试；
  `429 concurrent` 同账号短退避重试，耗尽后回 429 让 magpie 换号。
- **广告要求**：`402/403 ads_required` 同步补刷后重试。
- **额度卡片**：`/me` → 「今日额度」窗口（`used` 参与路由）+「广告保活」aside 文字。
- **模型**：`deepseek-v4.1-flash`（默认）、`deepseek-v4-flash`、`glm-5.3-flash`、`particle`，
  全部 `free: true`；图片与工具调用能力按 2026-11-12 真机实测标注。
- **无 refresh**：上游 token 是 90 天 JWT，没有续期端点；过期后重新登录。
- **测试**：52 个单元测试覆盖登录、广告调度、重试分支、额度窗口与入口装配。
- 未验证：首版真机测试记录未随仓库保存。
