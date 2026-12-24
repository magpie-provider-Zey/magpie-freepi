# AGENTS.md —— 给 AI 执行者的入口

这个仓库只做一件事：把 free-pi（旧版 `api.freepi.ai` + 官方 Inference API `inference.freepi.ai`）的免费模型池接进 magpie，
取代早期的 Python 反代（原 `freepi-proxy/` 已删除）。

## 命令

```bash
npm test          # 192 个离线测试（tests/unit + tests/contract）
npm run check     # 形状 / 选项 / 文档事实 / 无本机路径检查
npm run doctor    # 只读体检（登录态 / 版本 / 目录 / 广告状态，不发广告或对话）
node scripts/probe-live.mjs               # 默认 dry-run：不联网，只打印端点/模型/模式
FREEPI_API_KEY=... node scripts/probe-live.mjs --live   # API Key 真机探测（新端点）
FREEPI_TOKEN=... node scripts/probe-live.mjs --live     # 旧版真机探测（花少量额度，含一次广告；按 raw id deepseek-v4.1-flash 发上游）
# node scripts/probe-live.mjs --accounts <accounts.json | plugin-auth.json>
```

`probe-live.mjs` 旧版模式经 `apiModelIdOf` 发上游 raw id（公开 id `deepseek-v4.1-flash-1214` 不是上游模型名，直发会 403 `model_requires_credits`）；dry-run 计划带 `upstreamModel`；`/ads/next` HTTP 204 记为广告跳过；chat 426 `unofficial Freepi client` 换一次会话 id 重试。

## 六条不能改坏的规则

1. **广告按 CLI 的 turn 节奏，且受 `ads_keepalive` 开关控制**：session start 取一条 `banner` +
   `/ads/impression`；启动后的第一条用户消息复用这条 launch banner（60 分钟内），
   之后每个新用户消息取一条 `banner`；每 5 个用户轮次再取一条 `inline`；banner 是
   Gravity 时跳过 inline。只读钩子（`loader` / `provider.models` / `usage`）**不触发广告**；
   广告与 chat 共用同账号节流闸（最小间隔 + 小抖动）并串行，relay 发 chat 前等待本轮广告。
   没有 150s 定时器，也没有定时退避 —— 全部在 `src/ads.mjs` / `src/pacing.mjs`。
2. **`maxConcurrency: 1`**：服务端同一账号只允许 1 个并发请求。多账号是 magpie 的事，
   不要把插件改成内部账号池 —— 那样会绕过 magpie 的额度路由。402/403/429 后本地短冷却，
   冷却期回 `429 account_cooldown` + `Retry-After`（模型级 403 不冷却；402 取 `/me` `refill_at` 剩余时长，未知回落 5 分钟）。
3. **非 2xx 原样透传（带两处有限自愈）**：
   - 上游状态码、`code`/`message`、必要头（含 `Retry-After`）不改写；仅在 JSON 错误体上追加中文 `hint`（`error.hint` 同步）与 ASCII 头 `x-freepi-error-kind`；
     错误响应带 `x-magpie-error-model` 头（实际发往上游的模型 id），JSON 错误体顶层与 `error` 对象补 `model`（上游已有则不动）；400/422 也加 `bad_request` hint；
   - 自动重试只限：网络错误（600ms + 抖动，一次）；`409 concurrent_session`（每账号 60 秒间隔内最多一次 `POST /session/reset` 后按 `Retry-After`/`retry_after_seconds`/`clears_at` 等待，缺省重试延迟、封顶 30 秒，重试一次）；`403 ads_required`（广告保活开启时 `adKeeper.force` 补看一次广告，成功才重试一次，每请求一次上限）。其余非 2xx 不重试；
   - `401` 仅在正文/业务码有登录失效证据时加 `X-Magpie-Sign-In: expired`，裸 401 不加头；
   - `402` 加 `X-Magpie-Sign-In: kept`，保留上游状态与正文；
   - 上游正文出现 `Note from Freepi:` 旧接口限制提示时（见 `src/freepi-note.mjs`）：2xx 改为 `403 api_key_required`（流式在返回响应头前预读开头帧，命中时直接回真正的 HTTP 403，不先发 200 再给 SSE error 帧），同时按 `api_key_required` 给该账号记 1 分钟冷却（后续直接 `429 account_cooldown` 快速失败），流式签名命中即停读取消上游；非 2xx 保留原状态码并加 `api_key_required` hint/kind，不触发冷却；上游原文保留但经 `redactText` 脱敏（含 `ref` 查询参数）。
4. **成功的流式 Response 不整段缓冲**：`src/relay.mjs` 在所有 2xx 时交给 `src/echo-model.mjs` /
   `src/sse.mjs` 做逐行 SSE 安全网（`model` 无条件改写为请求的公开模型 id、`reasoning_content` ↔ `reasoning`
   双写、缺 `[DONE]` 补齐、收到 `[DONE]` 停读并取消上游、首包/空闲超时；识别 `Note from Freepi:` 时暂留候选前缀帧、
   命中后丢弃并回 HTTP 403）；非流式 2xx 解析 JSON 并改写 `model`，非 JSON 原样返回，命中提示改 403。
   流式只允许预读开头到「判定不是提示」为止（已读帧字节原样回放），禁止把整段 SSE 读干再返回，也禁止把提示当 assistant 文本透传。
5. **没有 refresh 端点**：token 是 90 天 JWT。不要伪造续期；过期后 401 即可。
6. **模型表来自官方 CLI 的 `/client-version`**：`src/catalog.mjs` 调
   `GET /client-version`，按 `free` / `usage_x` / `section` / `note` 生成条目，
   过滤 `unavailable: true`（上游实时目录字段，不是本地写死的不可用列表）；默认优先目录 `default_model`，缺失时回退
   第一条非 defense。拉不到才回退 `src/provider.mjs` 的 `MODEL_DEFS`（2026-12-17 线上 **32 个**可用模型）；
   `config` 与 `provider.models` 共用同一目录 store。上下文/输出取核实值（`MODEL_LIMITS`，2026-12-18
   `freepi.ai/models/compare.md` + OpenRouter `stats_id` 复核）：真实上下文 >= 1,000,000 的 17 个统一写
   `limit.context = 1,000,000` 且不加上下文 tag；<1M 的 3 个保留真实值并带 K 值 tag（131K/262K/524K），
   已有 tag 合并为 `K值 · 原tag` 且 <= 16 字（无上下文 tag 时原 tag 也截到 16 字，按码点截断不拆代理对）；
   其余 12 个未核实模型省略 `limit` 不猜（CLI 的 200000/32768
   是压缩预算，不是真实窗口）。`reasoning=true / 工具由 agent 提供 / cost 0`；目录提供
   `context_window` / `context_length` / `max_input_tokens` / `max_output_tokens` / `reasoning_efforts` 时优先于静态表，当前目录不提供，
   所以 `capabilities.efforts` 为空数组、不臆造 `variants`。**输入模态不照抄 CLI 的 text**
   （它走自己的 vision 工具）：`MODEL_INPUTS` 里 4 个模型支持图片/视频/音频，其余 text-only。
   `free` 只给目录里 `free: true` 的 3 个，其余用 `rate: "xN"`；显示名清前导装饰符与用量后缀；
   不要自己从倍率反推免费。公开 id 与上游 raw id 分开：公开 `deepseek-v4.1-flash-1214` 的 `api.id` 是
   `deepseek-v4.1-flash`；请求转发按 `PUBLIC_MODEL_IDS` 映射，2xx 响应 `model` 无条件改写为请求的公开 id，
   不能把 raw id 暴露为公开模型键或透传给宿主。
   `src/availability.mjs` 按目录 `access`（free_unlimited/free/premium_only）和账号 `/me` 权限筛选模型：
   `free_unlimited` 始终显示；`free` 在账号已知且 `remaining_credits_today <= 0` 且 bonus / regular wallet /
   credit_usd 都 <= 0 时隐藏；`premium_only` 只有 `premium_credits > 0`（或覆盖该模型的 active perk）才显示
   （不凭 credit_usd / subscription 放宽）；过滤结果为空时回退原目录；不贴可用性标签，不把内部 `access`
   透传给宿主；顺序为 free_unlimited → free → premium_only。
   `provider.models`、`config.models`、`/v1/models` 共用同一筛选；`/me` 只读走 60 秒缓存，不触发广告/对话。
7. **官方 Inference API / API Key 模式**：`https://freepi.ai/docs/api` 公开事实为 base URL `https://inference.freepi.ai/v1`、
   `Authorization: Bearer <YOUR_API_KEY>`、Key 创建页 `https://freepi.ai/dashboard/api`、公开模型只有 `deepseek-v4.1-flash`
   （`GET /v1/models` 只列它）。`api` 登录方式保存为 magpie 现有 `{type:"api", key}`；Key 绝不打日志/不改写到旧版接口。
   API Key 模式 loader `baseURL` = `https://inference.freepi.ai/v1`，聊天只带 `Authorization: Bearer`（无旧版
   `x-client-version`/`x-session-id`/`x-ad-context`/`x-turn-id`），跳过广告与旧版 `/me`，模型目录走 `GET /v1/models`
   并静态兜底 `deepseek-v4.1-flash-1214`（`api.id = deepseek-v4.1-flash`，默认 true，保留 1M/K 规则）。旧版 OAuth 仍走
   `https://api.freepi.ai/v1`、32 条目录、广告保活与 CLI 请求头。官方文档未说明旧 GitHub token 可用于新端点（未验证）。
   `config.provider.freepi.api` 默认写官方新 base；`scripts/probe-live.mjs` 默认 dry-run，`--live` 才发请求。

## 文件

| 文件 | 管什么 |
|---|---|
| `index.mjs` | 钩子装配，不放协议细节 |
| `src/provider.mjs` | 地址、模型事实、MODEL_LIMITS、图标、超时常量、`x-client-version` 校准状态 |
| `src/auth.mjs` | JWT、身份、设备码登录 |
| `src/client.mjs` | 所有 HTTP 请求的唯一出口与公共请求头；流式首包超时 |
| `src/ads.mjs` | 广告保活调度器（按 token 记账、串行、等待空闲） |
| `src/catalog.mjs` | `/client-version` 目录拉取、缓存、映射、共享目录 store |
| `src/availability.mjs` | 按账号权限筛选模型（access + premium credits/perks）、排序 |
| `src/relay.mjs` | 对话转发、非 2xx 透传 + hint、冷却、流式接入 |
| `src/echo-model.mjs` | 2xx 响应 `model` 回显归一（统一改为请求的公开 id）、reasoning 双写、Note 流式拦截 |
| `src/freepi-note.mjs` | `Note from Freepi:` 提示识别、跨帧候选前缀状态 |
| `src/sse.mjs` | 行级 SSE 安全网（`[DONE]`、首包/空闲超时、暂留候选帧时继续泵） |
| `src/errors.mjs` | 错误码、中文 hint、OpenAI 形状错误体 |
| `src/redact.mjs` | 错误/日志/探测输出脱敏 |
| `src/cooldown.mjs` | 402/403/429 账号短冷却、402 refill_at 计算、/session/reset 每账号限频 |
| `src/pacing.mjs` | 同账号请求节流 + 抖动闸 |
| `src/options.mjs` | `ads_keepalive` 等插件选项声明与读取 |
| `src/usage.mjs` | `/me` → 额度窗口（只读，不触发广告） |
| `scripts/doctor.mjs` | 只读体检（登录态 / 版本 / 目录 / 广告状态） |
| `tests/` | `unit/` 单元、`contract/` 接口契约、`fixtures/` 夹具、`live/` 真机说明 |

## 官方 CLI（free-pi-cli 0.6.36）逆向要点

- 模型目录：`GET /client-version`（Bearer 可选，头 `x-freepi-cost-exp: 1`）→ `models[]`，每项
  `{id, name, display_name, free, usage_x, section?, note?, unavailable?, stats_id?}`；
  CLI 用 `section === "defense"` 把 Defense 拆成第二个 provider。
- 默认模型：优先目录 `default_model`（当前 `particle`）；缺失或指向不可用条目时回退第一条非 defense；静态兜底也把 `particle` 放第一。
- provider 配置：`baseUrl = api.freepi.ai/v1`，请求头 `x-session-id` +
  `x-client-version`（本机补丁 0.6.36；上游 0.1.11 原树 0.6.23；服务端最低 0.6.28）、`x-ad-context: none`，模型统一 `contextWindow=200000`、`maxTokens=32768`
  （CLI 的 agent/压缩预算，不是真实模型窗口；插件模型表用 `MODEL_LIMITS` 的核实值）、
  `input=["text"]`、`reasoning=true`、`cost=0`。⚠ 这是 CLI 的 agent 配置；Magpie 直接
  透传图片，所以插件按 `MODEL_INPUTS` 给 4 个模型标了图片/视频/音频。
- `/model_requires_credits`（young 账号用 Kimi）：上游 403 原样透传，不本地改写。
- 2026-11-18 目录：18 个可用模型，新增 `hy4-flash`（x0.2）；Kimi 变 `premium credits`（x22），
  ultrafast 变 `DeepSeek V4.1 Flash 1017 Ultrafast`（x1.6，旧显示名 600tps）。
- 2026-11-22 目录：28 个可用模型，新增 Gemini 4 Carbon/Hydrogen/Neon、GPT-6.2 Astra、
  GPT-OSS 20B、Inkling 2 Mini、Ling 3.0/3.1 Flash、Qwen 3.7 Flash、Solar Mini 4；
  静态兜底与实时目录同步更新。
- 每个对话请求还会带 `x-turn-id`（turn UUID）。`x-session-id` 为每进程每账号随机 uuidv7（对话与广告共用），
  不能用按账号固定的 `magpie-<uid>` 值（上游会回 426 unofficial client）。广告 `/ads/next` 带
  `x-turn-id` + `x-client-os/arch/timezone/locale`，`/ads/impression` 带 `x-session-id`。
- Gravity 广告：先 GET `imp_url`（只允许 `https://*.trygravity.ai|com`），
  成功发起后 `/ads/impression` 才带 `imp_fired: true`；其它来源省略该字段。
- 首次登录：设备码建立 session 后先 `POST /auth/consent`（`consent_version: "4"`）
  再轮询 `/auth/token`；新账号没有 consent 会拿到 `consent_required`。
  待授权是 HTTP 200 `{status:"pending"}`（可带 `retry_after` 秒）或 `authorization_pending`/`pending`/`slow_down`；
  终态 `expired_token`/`access_denied`/`invalid_grant`（多为 502 `{code:"upstream_error",message:...}`）、
  `consent_required`（403）、`account_ceiling`（429）立即失败；其它非 200 连续 6 次报 503，200 空正文连续 2 次报 502。
  条款文本写在 README「登录与条款」，插件 UI 不再弹同意问题。
- 错误码词表里有 `context_ceiling`、`context_too_long`、`hourly_ceiling`、
  `rolling_cap`、`global_cap`、`queue_wait`、`daily_cap`、`concurrent`,
  `concurrent_session`、`ads_required`、`upgrade_required` 等；插件对非 2xx
  状态码、正文与头原样透传，只在 401/402 按证据或语义加标记头。

## 本机现状

- 仓库版本：0.1.18 本地补丁（0.1.17 + 2xx 旧接口提示流式改回真正 403 让 magpie 换人）；本机已装插件同步为 0.1.18 本地补丁（上游 0.1.11 原树 `CLIENT_VERSION` 0.6.23，本地补丁 0.6.36，服务端最低 0.6.28）；包名 `magpie-freepi`；`CLIENT_VERSION` 在 `src/provider.mjs`，补丁台账见 `plugin-patches/magpie-freepi`。
- 安装方式：`magpie plugin add github:magpie-provider-Zey/magpie-freepi`（本机目录 `C:\Users\85703\.config\magpie\plugins\node_modules\magpie-freepi`，改代码后 `magpie plugin off/on magpie-freepi`）。
- provider id：`freepi`；模型前缀：`freepi/<model>`。
- 已用本机 token 登录，卡片账号 `999AAAXXX`；旧 `freepi-proxy/accounts.json` 已删除。
- 与 Python 反代同时跑同一个 token 会互相抢并发；调试时只留一个。

## 上游协议要点（2026-11-12 实测）

见 `README.md` 与 `src/client.mjs` 的注释。关键端点：

```
POST /auth/github/device   → { session_id, user_code, verification_uri_complete, interval, expires_in }
POST /auth/token           → { token } / { status: "pending", retry_after? }（200）；终态见上文登录说明
GET  /me                   → { handle, tier, allowance_credits, remaining_credits_today, refill_at }
GET  /ads/next?slot=...    → { ad_id, click_token, ... }
POST /ads/impression       → { ok: true }
POST /session/reset        → { released }（只在 409 concurrent_session 时每账号 60 秒最多调用一次，只带 authorization）
POST /v1/chat/completions  → OpenAI 兼容
```

`code` 字段在错误 body 的顶层（`{"code":"concurrent",...}`），不是只在 `error.code` 里；
`src/relay.mjs` 两个位置都读。
