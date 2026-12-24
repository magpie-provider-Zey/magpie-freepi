# 错误码规范

一条错误必须同时说清三件事：**状态码**（宿主拿它决定换号 / 换模型 / 退避）、
**稳定的 code**（机器读）、**有信息量的 message**（人读，保留上游原文）。

## 状态码 → 宿主行为

| 状态 | 含义 | magpie 的行为 |
|---|---|---|
| 400 | 请求体坏了 | 不重试，直接报给用户 |
| 401 | 登录失效 | 标记这个账号（`signIn: "expired"`） |
| 403 / 404 | 模型级不可用 | 只搁置这个模型 |
| 409 | 会话冲突 | 宿主可重试 |
| 429 | 限流 / 账号被占用 | 换账号或按退避重试 |
| 499 | 客户端已取消 | 不重试 |
| 501 | 端点没实现 | 不重试 |
| 503 / 504 | 上游不可用 / 超时 | 可重试、可换号 |
| 502 | 插件内部错误 | **不重试**（不要拿它当上游错误） |

## code 词表（冻结）

| code | 什么时候用 |
|---|---|
| `sign_in_required` | 还没登录就发请求 |
| `session_expired` | token 被上游 401 拒绝 |
| `invalid_request` | 请求体不是 JSON、缺 `model` |
| `rate_limited` | 保留未使用：当前 402/409/426/429 等非 2xx 原样透传，由宿主处理 |
| `account_cooldown` | 本地短冷却：402/403/429 或 2xx 命中旧接口提示后的冷却期内不发上游，回 429 + `Retry-After`（402 取 `/me` refill_at，未知回落 5 分钟） |
| `upstream_unavailable` | 连不上 free-pi（网络错误、5xx 重试后） |
| `upstream_timeout` | 等待上游超时（含流式首包超时） |
| `stream_first_chunk_timeout` | SSE 已 200 后首包超时（SSE error 帧，504） |
| `stream_idle_timeout` | SSE 已 200 后空闲超时（SSE error 帧，504） |
| `stream_error` | SSE 已 200 后读流失败（SSE error 帧，502） |
| `client_canceled` | 客户端中止请求 |
| `upstream_error` | 其它上游错误（通常直接透传上游 body） |
| `internal_error` | 插件自身 bug |
| `not_implemented` | 请求了 `/chat/completions`、`/models` 之外的端点 |
| `api_key_required` | 上游返回 `Note from Freepi:` 旧接口限制提示：2xx 改为真正的 HTTP 403（流式在返回响应头前预读开头帧判定，命中直接 403；普通回答流出后才出现提示时用 SSE error 帧 `status:403`）并记 1 分钟账号冷却；非 2xx 保留原状态码并加 hint |

## 本插件的具体映射

| 上游情况 | 插件出口 | 说明 |
|---|---|---|
| `2xx` 流式 | 开头预读 + SSE 安全网包装 | 先预读开头帧直到能判定不是 `Note from Freepi:` 提示（或 `[DONE]`/结束）；命中提示直接返回 `403` JSON（不先发 200），让宿主把这次调用当失败并换人；判定普通回答后原样回放已读帧再继续逐行透传；`model` 无条件改写为请求的公开模型 id、reasoning 双写；缺 `[DONE]` 补齐、收到 `[DONE]` 停读；首包/空闲超时；普通回答已流出后正文才出现提示时，仍丢弃候选帧并输出 SSE error 帧（`code: api_key_required`、`status: 403`）后补 `[DONE]`，不把提示当 assistant 文本；命中后该账号冷却 1 分钟 |
| `2xx` 非流式 | 解析 JSON 并把 `model` 改写为请求的公开模型 id（非 JSON 原样返回） | 即使 content-type 不是 JSON 也尝试解析；201/202 同样处理；正文（JSON content 或纯文本）识别到 `Note from Freepi:` 时改为 `403 api_key_required` JSON 错误（含 `hint`、`error.hint`、`upstream_message` 脱敏原文、`x-freepi-error-kind: api_key_required`），不返回 `choices`；命中后该账号冷却 1 分钟 |
| `401` | 原样透传；有登录失效证据时加 `X-Magpie-Sign-In: expired` | 裸 401 不写头 |
| `402` | 原样透传并加 `X-Magpie-Sign-In: kept`；JSON 错误体追加 `hint` | 保留额度耗尽正文；触发账号冷却：取 `/me` 的 `refill_at` 剩余时长，未知或已过期回落 5 分钟 |
| `403 / 404 / 409 / 426 / 429 / 5xx` | 原样透传；JSON 错误体追加 `hint`（`error.hint` 同步），加 `x-freepi-error-kind` 与 `x-magpie-error-model`（实际发往上游的模型 id），JSON 错误体补 `model` / `error.model` | 保留上游状态、`code`/`message`、`Retry-After`；403/429 触发账号短冷却（模型级 403 除外）。例外：`409 concurrent_session` 先每账号 60 秒最多一次 `/session/reset` 再重试一次；`403 ads_required` 在广告保活开启时补看一次广告后重试一次，仍失败才透传 |
| `5xx` | 原样透传 | 不改写成 503 |
| `400`（上游参数错） | 原样透传并追加 `bad_request` hint | 保留厂商 message；同样带 `x-magpie-error-model` 与 `model` |
| 账号冷却中 | `429 account_cooldown` + `Retry-After` | 不发上游 |
| 网络错误 | `503 upstream_unavailable` | 可重试（600ms + 0–300ms 抖动，一次） |
| `409 concurrent_session` | 先 `POST /session/reset`（每账号 60 秒最多一次）再重试一次；仍失败透传 | 等待取 `Retry-After` / `retry_after_seconds` / `clears_at`，缺省重试延迟，封顶 30 秒 |
| `403 ads_required` | 广告保活开启时补看一次广告后重试一次；仍失败或补看失败透传 403 | 每请求一次上限；关闭广告保活不补刷 |
| `TimeoutError` | `504 upstream_timeout` | 可重试；消息单前缀「等待 free-pi 超时：…」 |
| 客户端中止 | `499 client_canceled` | 不重试 |

## 中文 hint

- 403：区分 `ads_required` / `consent_required` / 积分档位（`model_requires_credits`、`premium_allowance`、`reward_required`）、对话归属（`conversation_ownership`：上游提示对话属于另一个 free-pi 账号）、旧接口限制（`api_key_required`：提示到 https://freepi.ai/dashboard/api 创建 API Key、新 base URL https://inference.freepi.ai/v1、模型 deepseek-v4.1-flash）与通用风控/内容过滤。
- 404：模型或接口不存在，提示刷新模型列表。
- 400 / 422：上游拒绝了请求参数，`bad_request` hint；同 403/404 一样带出错的模型 id（`x-magpie-error-model`、`model`）。
- 426 / `upgrade_required`（含 503）：提示客户端版本过旧，需更新 `CLIENT_VERSION`。
- 429：提示按 `Retry-After` 等待或换账号。
- 5xx：提示上游异常，可稍后重试或换账号。
- 每个非 2xx 响应都带 `x-magpie-error-model`（实际发往上游的模型 id，公开 id 映射后是 raw id），JSON 错误体补 `model` / `error.model`，用来定位是哪个 id 出错。hint 只新增字段/响应头，不改上游 `code`、`message`、状态码与头。

## 流式通道

流式请求在 2xx 之后无法再改状态码。插件按行实时转换 SSE（不整段缓冲）：
- 保留 LF/CRLF、空行、跨 chunk 半行与未改动的行字节不变；
- `model` 无条件改写为请求的公开模型 id（旧 raw 请求也归一公开 id；未知 raw id / 厂商前缀 / 真实换模型都不透传）；
- `reasoning_content` ↔ `reasoning` 双向补写；
- 上游 EOF 没发 `[DONE]` 时补 `data: [DONE]`；收到 `[DONE]` 立即取消上游读取；
- 首包 60s / 空闲 300s 超时或读流失败时，发一条 SSE error 帧（再补 `[DONE]`）后关闭流；
- 识别 `Note from Freepi:` 提示（跨帧/跨 `data:` 内容/纯文本）时暂留候选前缀帧；在返回响应头前命中则直接返回 `403` JSON 错误，已返回 200 后命中则立即停读取消上游并输出 `{"error":{"code":"api_key_required","status":403,...,"hint":"..."},...,"upstream_message":"<脱敏原文>"}` 的 SSE error 帧，再补 `[DONE]`；签名不命中（如普通回答以 `Note from Freepi: hello` 开头）会把暂留帧原样回放。

## 验收清单

- [ ] 每个非 2xx 出口都有 `status` + `code` + `message`
- [ ] 401 只用于登录失效，不用于模型错误
- [ ] 超时 / 断连落 503 / 504，不落 502
- [ ] 不支持的端点落 501，不落 404
- [ ] 流式 200 经 SSE 安全网：补 `[DONE]`、停读、首包/空闲超时
- [ ] `Note from Freepi:` 提示不作为 assistant 文本返回；hint 指向 API Key 创建页、新 base URL 与 `deepseek-v4.1-flash`；原文脱敏（含 `ref`）
- [ ] 错误/日志/探测输出经 `src/redact.mjs` 脱敏
- [ ] 403/404/426/429/5xx 保留状态与头并带中文 hint；错误响应带 `x-magpie-error-model` 与 `model`
