# free-pi 协议事实

来源：2026-11-12 起对 api.freepi.ai 与 free-pi-cli（0.6.23 起，本机补丁 0.6.36）的实测与逆向；
2026-12-18 补充官方 Inference API 公开文档（https://freepi.ai/docs/api）与公开 `GET https://inference.freepi.ai/v1/models` 核对。

## 两套端点与认证

- 旧版端点：`https://api.freepi.ai`（模型目录 `/client-version`、用量 `/me`、广告、GitHub 设备码登录、`/v1/chat/completions`）。
  本次问题中旧端点 200 返回 `Note from Freepi: ...` 文本提示（不是正常模型回答），插件已在响应层拦截，见下文「Freepi Note 拦截」。
- 官方 Inference API（API Key）：base URL `https://inference.freepi.ai/v1`（Anthropic/Claude Code 用根 `https://inference.freepi.ai`），
  认证头 `Authorization: Bearer <YOUR_API_KEY>`（`/v1/messages` 也可 `x-api-key`），Key 在 https://freepi.ai/dashboard/api 创建；
  端点 `POST /v1/chat/completions`、`POST /v1/responses`、`POST /v1/messages`、`GET /v1/models`；公开模型只有 `deepseek-v4.1-flash`。
  官方文档未说明旧 GitHub 登录 token 可用于新端点，也未说明 API Key 可用于旧版 `/me`、`/client-version`、广告接口（均未验证）。
- 插件 `isApiKeyAuth(auth)` 用 magpie 认证结构区分：API Key 登录保存 `{type:"api", key}`（不写 `refresh`/`access`），
  loader `baseURL` 选 `https://inference.freepi.ai/v1`，聊天只带 `Authorization: Bearer`，跳过广告与旧版 `/me`，
  模型目录走 `GET /v1/models`（失败静态兜底单模型 `deepseek-v4.1-flash-1214`，`api.id = deepseek-v4.1-flash`，默认 true，1M 规则不变）；
  旧版 OAuth 仍走 `https://api.freepi.ai/v1`、32 条目录与 CLI 请求头。`config.provider.freepi.api` 默认写新 base。
  API Key 格式/有效期、限流、旧 token 兼容与新端点真实上下文（文档示例写 131072，与现有 1M 归一不一致）均未验证。

## 通道形状

- 上游是 OpenAI 兼容的反代。免费额度靠两个额外动作维持：
  看广告并上报曝光；同一账号同时只允许一个请求（冲突时上游返回 409/429；插件只在 `409 concurrent_session` 时于每账号 60 秒间隔内最多一次 `POST /session/reset` 后重试一次，429 原样透传）。
- 插件把这两件事都放在进程内完成，不再需要 freepi-proxy 的 Python 进程。
- 上游没有 `/v1/models`（实测 404），模型表必须静态写死，或从
  `GET /client-version` 动态拉。

## 端点与请求头

```
POST /auth/github/device   → { session_id, user_code, verification_uri, ... }
POST /auth/token           → HTTP 200 { token } / { status: "pending"[, retry_after] } / { code|error: "authorization_pending"|"pending"|"slow_down" }
                             终态：502 { code: "upstream_error", message: "expired_token"|"access_denied" }；
                             403 consent_required；429 account_ceiling（message 为上游原文）
GET  /me                   → 额度、tier、handle
GET  /client-version       → 官方 CLI 的模型目录
POST /auth/consent         → { session_id, consent_version }
GET  /ads/next?slot=…      → 一条广告
POST /ads/impression       → 上报曝光（保活的关键一步）
POST /session/reset        → 释放卡住的并发会话（只在 `409 concurrent_session` 时每账号 60 秒最多一次，只带 authorization）
POST /v1/chat/completions  → OpenAI 兼容对话（流式/非流式）
```

- 请求头按 free-pi-cli：`/ads/next` 带 `x-client-version` / `x-client-os` /
  `x-client-arch` / `x-client-timezone` / `x-client-locale`；chat 的 provider 头
  由 relay 统一加：`x-session-id` / `x-client-version` / `x-ad-context: none` /
  `x-turn-id`；`/me`、`/auth`、`/session/reset` 只带必要的 authorization。
- `x-session-id` 每个进程、每个账号随机生成一个 uuidv7 形状的会话 id（与官方 CLI 每次启动新 uuid 一致），
  对话与广告共用同一个；不再使用按账号固定的 `magpie-<uid>` 值——实测上游对它回 426
  「You are using an unofficial Freepi client」，换成随机 uuid 即 200。
- 官方客户端版本：服务端当前要求最低 **0.6.28**；静态 `CLIENT_VERSION` 为 **0.6.36**（上游 0.1.11 原树写 0.6.23）。`/client-version` 返回 min/latest：latest 是同 `0.6.x` 三段版本号、不低于 `0.6.36`、不超过上限 `0.6.99` 时会被采用并用于 `x-client-version`（单调只升不降）；latest 缺失/非法/超上限或拉取失败时回落静态 0.6.36 并告警。
  升级时先改 `src/provider.mjs` 的 `CLIENT_VERSION`，再重新跑 `scripts/probe-live.mjs`。

## 登录

- 旧版只有一种凭据：Bearer token（JWT，90 天）。没有 refresh_token、没有续期端点。
- token 过期后 `/me` 或对话返回 401，magpie 会标记账号并提示重新登录。
- 设备码流程：`POST /auth/github/device` 发起，callback 轮询 `/auth/token`。
  上游的待授权可以是 HTTP 200：`{ status: "pending" }`（可带 `retry_after` 秒数，插件取 `max(当前间隔, retry_after*1000)` 且不回落），
  也可以是 `authorization_pending` / `pending` / `slow_down`（放在 `code` 或 `error`，任意 HTTP 状态）。
  非 200 的 `slow_down` 仍把间隔加 5 秒。
  终态（立即失败）：`expired_token` / `access_denied` / `invalid_grant`（可能在 502 `{ code: "upstream_error", message: ... }` 或 200 的 status/code/message 里，报 401 `sign_in_required`）；
  `consent_required`（403 或 200 的 status/code，报 401 `sign_in_required`）；`account_ceiling`（429，报 429 `rate_limited` 并带上游 message）。
  200 的 JSON 对象但没有 token 也没有可识别状态（如空对象）按待授权继续；200 但正文不是 JSON 对象（`data: null`，例如门户 HTML）连续 2 次报 502 `upstream_error`，收到可识别响应清零。
- CLI 的顺序是先提交 consent 再轮询。consent 与用户打开 GitHub 并行，
  不阻塞把授权 URL 交给 magpie。`consent_version=4`。
- 非终态的非 200（含上游偶发 5xx、未知 429/4xx）继续轮询，但连续 6 次报 503 `upstream_unavailable`，中途任意 200 清零；404 仍立即报设备码会话已失效（401 `sign_in_required`）。
- 轮询的总期限由发起时的 `expires_in` 控制，到期报「设备码已过期」401 `sign_in_required`。
- API Key 登录：`type:"api"` 方法，prompt key `key`，`authorize` 不发网络请求、返回 `{type:"success", key, metadata:{site:"https://inference.freepi.ai"}}`，
  由 magpie 保存为 `{type:"api", key}`；不打印 Key、不把 Key 发往旧版 `/me`/广告/`/client-version`。
  API Key 模式的 `usage` 返回空窗口（官方未公开额度接口）。
- `scripts/probe-live.mjs` 默认 dry-run；`--live` 才发请求；`FREEPI_API_KEY` 走新端点，`FREEPI_TOKEN` 走旧版。
  旧版 OAuth 模式经 `apiModelIdOf` 发上游 raw id `deepseek-v4.1-flash`（公开 id `deepseek-v4.1-flash-1214` 不是上游模型名，
  2026-12-24 实测直发上游 403 `model_requires_credits`，直发 raw id 200）；dry-run 计划带 `upstreamModel`；
  `/ads/next` HTTP 204 记为广告跳过；chat 426 `unofficial Freepi client` 换一次会话 id 重试。

## 广告保活

free-pi-cli 0.6.23 起（本机补丁 0.6.36）的真实行为（pi-ads）：

- session start → 取一条 launch banner 并上报 impression。
- 启动后的第一条用户消息复用 launch banner（60 分钟内、同一 token），不重复取。
- 之后每个新用户消息 → 取一条 banner 并上报 impression。
- 每 5 个 turn（默认 `AD_INLINE_TURN_FREQUENCY=5`）→ 取一条 inline 广告。
- banner 是 Gravity 时跳过 inline（同一轮只展示一个第三方广告）。
- 没有「每 150 秒」的定时器。150 秒是旧 Python 反代的经验值。
- Gravity 广告先 GET 一次 `imp_url`，再上报 impression 并把 `imp_fired` 设为 true；
  其它来源不碰 `imp_url`，`imp_fired` 省略。失败不影响保活。
- 只取 next 不上报 impression 不算看完；impression 是保活完成的判据。
- 每个 turn 的 `x-turn-id` 是 UUID；没有 `crypto` 时退化为 `turn-<时间戳>`。

插件没有终端 UI，所以 turn 按 magpie 的一次用户请求计：relay 看到请求体最后
一条消息是 user 时调用 `noteUserTurn`，tool 续轮不重复刷广告。宿主重试同一 body
时用 60 秒指纹去重，不重复计 turn。

- 广告保活是插件选项 `ads_keepalive`（默认开启，可在 provider 选项里关闭）。关闭后插件不发任何广告请求，免费额度可能无法保活。
- 只读钩子（`loader`、`provider.models`、`usage`）不触发广告；只有登录成功（launch banner）与用户对话轮次会触发。
- 广告请求与 chat 共用同账号节流闸（最小间隔 + 小抖动）并串行：relay 会在发 chat 前等待本轮广告（最多 4 秒）。

## 模型目录

`GET /client-version` 返回：

```
{ min, latest, model, models: [{ id, name, display_name, free, usage_x,
  section?, note?, unavailable?, stats_id? }], fusion, experiments }
```

- 这是 free-pi-cli 0.6.36 真正用的目录，不是 freepi.ai/models 的网页表。
- CLI 的默认优先用目录里的 `default_model`（当前 `particle`）；缺失或指向不可用条目时回退 `models[0]`（第一条非 defense）。
- `unavailable: true` 的模型不列，免得用户选中必报错（上游实时目录字段，不是本地写死的不可用列表；2026-12-24 实测只 `ling-3.0-flash`，直发上游 409 `model_at_capacity`）。
- 目录一天变不了几次。缓存 10 分钟；失败后 30 秒内直接回兜底。
- 静态兜底 `MODEL_DEFS` 与 2026-12-17 的可用模型一致（**32 个**）。
  `free=true` 只给 Free Unlimited 的 3 个；`rate` 是官方 `usage_x`。
- `config` 与 `provider.models` 共用同一个目录 store：读到过线上目录后，config 用进程内最近一次成功快照；重载后首次为空时回退静态表。
- 能力字段：每模型 `context` / `output` 取核实值：`MODEL_LIMITS`（2026-12-18 `freepi.ai/models/compare.md`，并用 `/client-version` 的 `stats_id` 在 OpenRouter `/api/v1/models` 复核）20 条；目录若提供
  `context_window` / `context_length` / `max_input_tokens` / `context` / `max_output_tokens` / `max_tokens` 则优先于静态表（非正值跳过，继续看后面的字段）。真实上下文 >= 1,000,000 的 17 个模型统一写
  `limit.context = 1,000,000`（不写 1,048,576/1,050,000，避免前端 `ctxShort` 显示 1.0M/1.1M），不加上下文 tag；<1M 的 3 个保留真实上下文并带 K 值 tag：
  `gpt-oss-20b` 131K、`ling-3.0-flash` 262K、`solar-pro-4` 524K（已有其他 tag 时合并为 `K值 · 原tag`，总长 <= 16 字；无上下文 tag 时原 tag 也截到 16 字，截断按码点进行不拆代理对）。其余 12 个没有公开上下文/输出值的模型省略 `limit` 不猜
  （CLI 的 200000/32768 是压缩预算，不是真实窗口）。`capabilities.efforts` 为空数组（目录未提供，不臆造 variants）。
  工具由 agent 统一提供，cost 全 0（真正的成本是 credits）。
- 公开模型 id 与上游 raw id 分开：`deepseek-v4.1-flash-1214` 是 Magpie 显示与路由的公开 id，
  `api.id` 仍为上游 `deepseek-v4.1-flash`（静态表与动态目录都经 `PUBLIC_MODEL_IDS` 映射）；
  两者差异只用于内部映射，模型显示名取公开名 `DeepSeek V4.1 Flash 1214`。
- 显示名由 `PUBLIC_MODEL_NAMES` 统一规范（`GLM-5.3-Flash`、`Kimi K3.1 Pro`、`Amazon Ergo 1.0`、
  `DeepSeek V4.1 Flash 1017 Ultrafast` 等），并确保每个显示名的字母数字都包含公开 id，避免宿主在名称旁
  打印 raw id；目录的 `section` / `note` 仍只在没有规范名时拼入显示名。
- input 模态不照抄 CLI 的 `["text"]`：CLI 的 agent 走单独的 vision 工具，
  把模型请求固定成 text；magpie 直接透传图片，所以按实测/站点详情页标：
  `deepseek-v4.1-flash-1214`（上游 `deepseek-v4.1-flash`） / `glm-5.3-flash` / `kimi-k3.1-pro` / `mimo-v2.6-flash`
  支持图片。
- `display_name` 可能带前导装饰符（如 `✨`）与 `· Free Unlimited: limited time`、`· ~Nx usage`、
  `· unavailable` 等后缀。插件清掉前导装饰符和后缀，再把 `section` / `note` 拼回名字。
- 目录缓存过期后先返回旧表，后台刷新；刷新失败仍用旧表。
- 按账号权限筛选模型（`src/availability.mjs`）：`/client-version` 每条模型带 `access`：
  `free_unlimited`（3 条）、`free`（6 条）、`premium_only`（23 条）。插件读只读 `/me`（60 秒缓存，
  不发广告、不发对话）取 `remaining_credits_today`、`bonus_credits`、`regular_wallet_credits`、`credit_usd`、
  `premium_credits`、`active_perks`：
  - `free_unlimited` 始终显示（每日额度用完后仍可走闲时容量）；
  - `free` 在今日额度未耗尽（`remaining_credits_today > 0`）或仍有 `bonus_credits` / `regular_wallet_credits` /
    `credit_usd` 余额时显示；账号已知且 `remaining_credits_today <= 0` 且上述余额都 <= 0 时隐藏（premium credits 不垫付 `free` 模型）；
  - `premium_only` 只有 `premium_credits > 0`（或有覆盖该模型且未过期的 active perk）才显示；
    旧服务端缺 `premium_credits` 时保守隐藏，不凭 `credit_usd` / `subscription` 放宽；
  - 未登录/读 `/me` 失败时只显示 9 个免费模型，不列 premium_only；
  - 过滤结果为空时回退原目录（仍剥离内部 `access`），保证模型列表不为空；
  - 输出顺序：`free_unlimited` → `free` → `premium_only`，同组保持目录顺序；内部 `access` 字段不返回给宿主，
    不贴可用性标签（<1M 模型带上下文 K tag）。`config.models`、`provider.models`、`/v1/models` 用同一套筛选。

## 对话转发

- 所有 2xx 成功响应：流式走 SSE 安全网，非流式尝试解析 JSON 并改写 `model`；`model` 无条件改写为请求的公开模型 id
  （`publicModelIdOf(requested)`，未知 raw id、`deepseek-ai/...` 等上游池标签、旧假标签与真实换模型都不透传；旧 raw 请求也归一公开 id），
  保证响应 `model` 与 `usage.jsonl` 的 `served` 跟请求的公开 id 一致。
  - 请求模型先经 `apiModelIdOf` 映射到上游 raw id 再发出（公开 `deepseek-v4.1-flash-1214` → raw `deepseek-v4.1-flash`，旧的 raw 请求继续兼容）。
  - 非流式 2xx 即使 `content-type` 不是 JSON（缺失或 `text/plain` 等）也尝试按 JSON 解析并改写；非 JSON 原样返回。
  - SSE 逐行跨 chunk 保留 LF/CRLF 与空行；`data: [DONE]` 缺失时在 EOF 补齐，收到后立刻停止读取并取消上游；
    `reasoning_content` 与 `reasoning` 双向补写（空值才补，已有不同值不覆盖）。
  - 流式不使用 600 秒总超时：连接阶段用首包超时（默认 60 秒），读取阶段用首包/空闲超时（默认 60s / 300s），
    超时或读流失败会发出 SSE error 帧（`stream_first_chunk_timeout` / `stream_idle_timeout` / `stream_error`）后结束。
  - 不做整段缓冲，按行实时转换。
- 非 2xx 状态码、正文与头（含 `Retry-After`）原样透传，不本地改写；仅在 JSON 错误体上追加中文
  `hint` 字段（同时加 ASCII 响应头 `x-freepi-error-kind`），不改上游 `code`/`message`。错误响应另带
  `x-magpie-error-model` 头（实际发往上游的模型 id），JSON 错误体顶层与 `error` 对象补 `model`（上游已有则不动），
  便于定位是哪个 id 出错。
  例外（自动恢复）：`409 concurrent_session` 每账号 60 秒间隔内最多一次 `POST /session/reset`（失败忽略），再按 `Retry-After`/正文 `retry_after_seconds`/`clears_at` 等待（无则用默认重试延迟，封顶 30 秒）重试一次；重试仍 409 就原样透传。`426` 且正文为 `unofficial Freepi client`（`unofficial_client`）时换一个新会话 id 重试一次，仍 426 原样透传；版本门槛类 426 不重试。`403 ads_required` 在广告保活开启时调用一次 `force` 补看广告（`/ads/next` → `/ads/impression`），成功才重试一次，失败或关闭保活时原样透传 403。
- 请求体字段保守归一：只在键缺失时把 `developer` 角色映射为 `system`（请求里没有 `system` 角色消息时）、`max_completion_tokens` 映射为 `max_tokens`；未知字段与已存在的键不动。
- 401 仅在正文/业务码有登录失效证据时加 `X-Magpie-Sign-In: expired`；裸 401 不加头。
- 402 加 `X-Magpie-Sign-In: kept`。
- 400/403/404/426/429/5xx 保留状态与头；400/403/404/426/429/5xx 按 `errors.mjs` 的 `classifyUpstream` 给出中文 hint；错误响应带 `x-magpie-error-model` 与 `model`。
- 按账号短冷却：402 取 `/me` 的 `refill_at` 剩余时长（未知/非法/已过期回落 5 分钟）、403（通用/风控）1 分钟、429 按 `Retry-After`（缺省 60 秒，上限 30 分钟）；
  冷却期内在本地回 429 `account_cooldown` + `Retry-After`，不发上游。模型级 403（`model_requires_credits` /
  `premium_allowance` / `reward_required` / `ads_required` / `consent_required`）不触发账号冷却。
  2xx 命中旧接口 `Note from Freepi:` 提示并按 `api_key_required` 拦截后冷却 1 分钟（`DEFAULT_COOLDOWN_API_KEY_MS`）。
- 除了上述 `concurrent_session`/`ads_required` 自动恢复，只有网络错误做一次有限重试（600ms + 0–300ms 抖动）；不支持的端点回 501，不能用 404（会被当成模型不存在而搁置模型）。
- 错误文本、日志与探测输出统一经 `src/redact.mjs` 脱敏（Bearer/JWT/token 字段/key）；非法 JSON 只报字符数，不回显正文。

## Freepi Note 拦截

- 识别目标：旧端点返回的 `Note from Freepi: this endpoint is for Freepi's own apps...` 提示（含 `create a free API key` /
  `https://inference.freepi.ai/v1` / `deepseek-v4.1-flash` 签名短语），可能出现在非流式 JSON `content`、SSE `delta`/`message`、
  `text/plain` 200 正文，或非 2xx 错误正文。
- 非流式 2xx：解析 JSON 或原文命中后改为 `403` JSON 错误：`error.code = api_key_required`、`error.status = 403`、`error.type = upstream_error`、
  `error.hint` + 顶层 `hint`（中文，指向 https://freepi.ai/dashboard/api、新 base URL `https://inference.freepi.ai/v1`、模型 `deepseek-v4.1-flash`）、
  `upstream_message` 保留上游原文但经 `redactText` 脱敏（`ref`/`referral` 查询参数打码、Bearer/JWT 打码），响应头 `x-freepi-error-kind: api_key_required`；不返回 `choices`。
- 流式 2xx：`src/echo-model.mjs` 的 line guard 在跨 chunk/多帧中识别：以 `Note from` 开头的候选前缀帧暂留不发；
  返回响应头前先预读开头帧，`:` 注释与 `event:` / `id:` / `retry:` 元数据行无论 `content-type` 是否为 `text/event-stream` 都不算正文（旧端点会用 `text/plain` 发 `: keepalive`）；签名短语命中时立即停读并取消上游、丢弃暂留帧，直接返回 `403` JSON（同一个 `api_key_required` 错误体），
  不再先发 HTTP 200 再在 SSE 里报错（magpie 对 200 不换人，对 403 会换下一个成员）；判定为普通回答（签名不命中，或先出现 `[DONE]`/结束）后，
  把已读帧按原字节回放并继续流式透传；若普通回答已经流出后正文才出现提示，仍停读取消上游、丢弃候选帧并输出一条 SSE error 帧
  （`error.code = api_key_required`、`error.status = 403`、`hint`、脱敏后的 `upstream_message`）再补 `data: [DONE]`。
- 2xx 命中提示后：relay 不再先清冷却，而是按 `api_key_required` 给该 token 记 1 分钟冷却；未命中提示才清冷却。冷却期内后续请求直接本地 `429 account_cooldown`，不发给旧接口。
- 非 2xx：`classifyUpstream` 优先识别为 `api_key_required`，保留原状态码/`code`/`message`（message 经脱敏），JSON 体加 `hint`/`error.hint` 与
  `x-freepi-error-kind`，纯文本体返回脱敏后的原文；非 2xx 的 `api_key_required` 不触发账号冷却；401 命中提示时不写 `X-Magpie-Sign-In: expired`。

## 额度卡片（宿主契约）

- 有 `used` 的窗口参与路由排序；只有 `balance` 的窗口不参与路由。
- 没有额度字段时返回空 `windows`，不发占位窗口。
- `resetsAt` 必须是 ISO 字符串或数字。`refill_at` 已经是 ISO；解析失败就整条不写。
- `/me` 字段：`allowance_credits` / `remaining_credits_today` / `refill_at` / `handle` /
  `tier`。额度缓存 60 秒，同 token 并发合并。
- `/me` 的 `user_id` 是 UUID；`handle` 是显示名。

## 宿主契约（插件侧）

- `config`：用户已在 plugins.json 配了 provider 段就不覆盖它。未登录时也要给
  `models`，否则界面显示 0 models。
- 粘贴 token 分支用空 `url` + `opened: true`，阻止宿主打开 `about:blank`。
- `loader` 的 `apiKey` 留空；`authorization` 由插件 `fetch` 自己加。
- oauth 登录结果必须有 `refresh` 字段，值可以是空串；宿主靠它判断 oauth 账号。
- `getAuth()` 可能返回 oauth（`access`）或 api（`key`），两种都读。
- config 的静态表读 `tool_call`，`provider.models` 读 `toolcall`；两个字段都写。
- `ICON` 必须与 package.json 的 `magpie.icon` 一致。
- OpenAI SDK 传 body 可能是 string / Uint8Array / ArrayBuffer / ReadableStream / Request。

## 错误语义

- 每个出口都带 status + code + 有信息量的 message。
- 上游 code 可能在顶层 `code`，也可能在 `error.code`。
- 登录失效才用 401；模型级错误用 404，不拿 401 顶。
- 超时 / 连不上落 503 / 504（可重试），不落 502（宿主不换号）。
- 429 `account_cooldown` 是插件本地短冷却；SSE 内错误码是 `stream_first_chunk_timeout` / `stream_idle_timeout` / `stream_error`。
- 词表与出口见 ERROR-CODES.md。
