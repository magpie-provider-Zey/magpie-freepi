<div align="center">

<img src="assets/icon.svg" width="112" alt="free-pi">

# free-pi for magpie

### 免费的模型池也接进来：目录自动同步，看广告保活维持免费额度，流式对话走 OpenAI 兼容 SSE。

[![version](https://img.shields.io/badge/version-0.1.18-111111)](CHANGELOG.md)
[![models](https://img.shields.io/badge/models-catalog-6ea8fe)](#模型目录)
[![channel](https://img.shields.io/badge/channel-HTTP-2f81f7)](#通道)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>@baijiu666/magpie-freepi</code> 0.1.11（<code>baijiu666/magpie-FreePI</code>） · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与 free-pi / freepi.ai 没有隶属或合作关系。
> 私人仓库，请勿外传或公开分发。登录即表示同意 free-pi 的条款；免费版靠展示广告维持，并可能用对话训练模型。

把 [magpie](https://usemagpie.ai) 接到 free-pi（freepi.ai）的模型池。`CLIENT_VERSION` 为 **0.6.36**（服务端最低 0.6.28），读到 `/client-version` 的 `latest` 且在同 0.6 系列上限内时会把 `x-client-version` 校准为 `latest`，取不到或超出上限回落 0.6.36；旧版模型目录优先读取线上 `/client-version`，拉不到时使用随包静态兜底表；官方 Inference API 支持 **API Key 登录**（base URL `https://inference.freepi.ai/v1`，模型 `deepseek-v4.1-flash`）。

## 通道

- 入口：旧版 free-pi 端点（`https://api.freepi.ai/v1`）走 GitHub 设备码 / Bearer token；官方 Inference API（`https://inference.freepi.ai/v1`）走 API Key。模型目录旧版来自 `/client-version`，API Key 模式来自 `GET /v1/models`；用量来自 `/me`（仅旧版）。
- **API Key（官方 Inference API，推荐）**：官方文档（https://freepi.ai/docs/api）给出 base URL `https://inference.freepi.ai/v1`、`Authorization: Bearer <YOUR_API_KEY>`、Key 在 https://freepi.ai/dashboard/api 创建；公开 `GET /v1/models` 返回 `deepseek-v4.1-flash`。插件提供 `api` 登录方式，保存为 magpie 现有 `{type:"api", key}` 结构，不打印 Key、不把 Key 发往旧版 `/me` 或广告接口；API Key 模式不触发广告保活，也不调用旧版 `/client-version`。
- **旧版端点提示拦截**：若旧端点（`api.freepi.ai`）返回 200 且正文是 `Note from Freepi: ...`（可能位于非流式 JSON `content`、SSE `delta`/`message` 帧或 `text/plain`），插件不会把它当模型回答透传，而是改为 `403 api_key_required` 错误（流式响应在返回给宿主前先预读开头帧判定，命中时只回真正的 HTTP 403，不先发 200 再在 SSE 里报错；这样 magpie 能按失败换下一个成员），中文 hint 提示到 https://freepi.ai/dashboard/api 创建 API Key、改用 `https://inference.freepi.ai/v1` 和 `deepseek-v4.1-flash`，上游原文保留但经脱敏（`ref` 等查询参数打码）。命中后该账号本地冷却 1 分钟（期间直接 `429 account_cooldown`，不再等旧接口几十秒才失败）。非 2xx 的同类提示保留状态码并加 `api_key_required` hint 与脱敏，不触发冷却。
- 模型目录（旧版）：`config` 与 `provider.models` 共用同一份 `/client-version` 目录缓存；登录后跟随线上目录自动更新，目录拉不到时退回随包的静态兜底表。API Key 模式只使用官方 Inference API 的模型列表，拉不到时静态兜底为 `deepseek-v4.1-flash-1214`（上游 `api.id = deepseek-v4.1-flash`，`api.url = https://inference.freepi.ai/v1`，默认模型）。
- 流式对话：支持流式与非流式；所有 2xx 成功响应经安全网把 `model` 统一改写为请求的公开模型 id（上游 raw id、`deepseek-ai/...` 等厂商池标签与真实换模型都不透传，旧 raw 请求也归一公开 id），`reasoning_content` ↔ `reasoning` 双写、缺 `[DONE]` 自动补齐、收到 `[DONE]` 立即停读，并有首包与空闲超时。非流式 2xx 即使没有 json content-type 也会尝试解析 JSON 并改写。
- 只读钩子（`loader` / `provider.models` / `usage`）不触发广告。
- 同账号的广告与对话串行执行并带小幅抖动。
- 非 2xx 错误保留状态码、`code` / `message` 与 `Retry-After`，只在 JSON 错误体追加中文 `hint`（`error.hint`）和 `x-freepi-error-kind` 头，并带 `x-magpie-error-model` 头（实际发往上游的模型 id）以及 JSON 错误体的 `model` / `error.model`，一眼看出是哪个 id 出错；插件不自动换号。例外：`409 concurrent_session` 会在同账号 60 秒间隔内最多一次 `POST /session/reset` 后按 `Retry-After` 重试一次；`403 ads_required` 会在广告保活开启时补看一次广告（`/ads/next` → `/ads/impression`）后重试一次；网络错误重试一次。
- 冷却：收到 402 / 403 / 429 后进入账号级短冷却（402 取 `/me` 的 `refill_at` 剩余时长、未知或已过期回落 5 分钟；403 为 1 分钟；429 按 `Retry-After`，缺省 60 秒；上限 30 分钟），期间返回 `429 account_cooldown` 与 `Retry-After`。200 响应命中旧接口 `Note from Freepi:` 提示并按 `api_key_required` 拦截后也冷却 1 分钟；非 2xx 的 `api_key_required` 不触发冷却。
- 请求体字段保守归一（仅在目标键缺失时）：`developer` 角色改为 `system`（请求里没有 `system` 消息时）、`max_completion_tokens` 改名为 `max_tokens`；未知字段和已存在的键保持原样。
- 错误文本、日志与探测输出统一经 `src/redact.mjs` 脱敏（Bearer / JWT / token 字段 / `ref` 查询参数）。

## 模型目录

静态兜底表 `MODEL_DEFS` 为随包的内置目录，运行时优先线上 `/client-version` 目录，实际模型列表以账号目录为准；默认模型取目录的 `default_model`（静态表中为 `particle`）。

| 模型 id | 显示名 | 免费 | 倍率 | 输入 |
|---|---|---|---|---|
| `particle` | Particle-1 | 是 | — | 文本 |
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | 是 | — | 文本 / 图片 |
| `glm-5.3-flash` | GLM-5.3-Flash | 是 | — | 文本 / 图片 / 视频 |
| `abliterated-large-flash` | Abliterated Large Flash · Defense | 否 | x24 | 文本 |
| `abliterated-large-v2` | Abliterated Large V2 · Defense | 否 | x73 | 文本 |
| `amazon-ergo-1.0` | Amazon Ergo 1.0 | 否 | x4.3 | 文本 |
| `deepseek-v4.1-flash-1017-ultrafast` | DeepSeek V4.1 Flash 1017 Ultrafast | 否 | x2.2 | 文本 |
| `deepseek-v4.1-flash-abliterated` | DeepSeek V4.1 Flash Abliterated · Defense | 否 | x24 | 文本 |
| `deepseek-v4-pro` | DeepSeek V4 Pro | 否 | x5.9 | 文本 |
| `gemini-4-carbon` | Gemini 4 Carbon | 否 | x13 | 文本 |
| `gemini-4-hydrogen` | Gemini 4 Hydrogen | 否 | x9.6 | 文本 |
| `gemini-4-neon` | Gemini 4 Neon | 否 | x19 | 文本 |
| `gemma-4-uncensored` | Gemma 4 Uncensored · Defense | 否 | x24 | 文本 |
| `glm-4.7-flash-heretic` | GLM-4.7-Flash-Heretic · Defense | 否 | x24 | 文本 |
| `glm-5.4` | GLM-5.4 | 否 | x9.2 | 文本 |
| `gpt-6.2-astra` | GPT-6.2 Astra | 否 | x51 | 文本 |
| `gpt-6.3-astra` | GPT-6.3 Astra | 否 | x51 | 文本 |
| `gpt-oss-20b` | GPT-OSS 20B | 否 | x0.2 | 文本 |
| `hy4-flash` | Hy4 Flash | 否 | x0.2 | 文本 |
| `inkling-2-mini` | Inkling 2 Mini | 否 | x0.5 | 文本 |
| `kimi-k3.1-pro` | Kimi K3.1 Pro | 否 | x15 | 文本 / 图片 / 视频 |
| `ling-3.0-flash` | Ling 3.0 Flash | 否 | x0.1 | 文本 |
| `ling-3.1-flash` | Ling 3.1 Flash | 否 | x0.3 | 文本 |
| `mimo-v2.6-flash` | MiMo V2.6 Flash | 否 | x0.6 | 文本 / 图片 / 视频 |
| `qwen3.5-35b-darkbloom` | Qwen3.5 35B (Darkbloom) | 否 | x1.6 | 文本 |
| `qwen3.6-plus-uncensored` | Qwen 3.6 Plus Uncensored · Defense | 否 | x24 | 文本 |
| `qwen3.7-flash` | Qwen 3.7 Flash | 否 | x0.7 | 文本 |
| `qwen4-35b-a3b` | Qwen 4 35B A3B | 否 | x0.3 | 文本 |
| `solar-mini-4` | Solar Mini 4 | 否 | x0.3 | 文本 |
| `solar-pro-4` | Solar Pro 4 | 否 | x0.9 | 文本 |
| `ultra-ultra-fast-credits` | Ultra Ultra Fast (credits) | 否 | x2.6 | 文本 |
| `uncensored-1.2` | Uncensored 1.2 · Defense | 否 | x24 | 文本 |

- 上下文 / 输出值来源为公开模型页 `freepi.ai/models/compare.md`，并用 `/client-version` 的 `stats_id` 在 OpenRouter 复核：有公开值的模型写入 `MODEL_LIMITS`；上下文 >= 1,000,000 的统一写 `limit.context = 1,000,000`（前端显示 1M，不写 1,048,576/1,050,000），不加上下文 tag；不足 1M 的保留真实上下文并带 K 值 tag：`gpt-oss-20b` 131K、`ling-3.0-flash` 262K、`solar-pro-4` 524K（已有其他 tag 时合并为 `K值 · 原tag`，总长不超过 16 字；无上下文 tag 时原 tag 也截到 16 字，按码点截断不拆代理对）。没有公开上下文/输出值的模型省略 `limit` 不猜（CLI 的 200000/32768 是压缩预算，不是真实窗口）。目录条目若提供 `context_window` / `context_length` / `max_input_tokens` / `max_output_tokens` / `reasoning_efforts` 则优先于静态表；未提供 `reasoning_efforts` 时 `capabilities.efforts` 为空数组、不生成 `variants`。`reasoning=true`、`toolcall=true`、cost 0。
- 输入模态按 `MODEL_INPUTS` 标出多模态模型（`deepseek-v4.1-flash-1214`、`glm-5.3-flash`、`kimi-k3.1-pro`、`mimo-v2.6-flash`）；CLI 自己走 vision 工具所以 CLI 配置写 text-only，magpie 直接透传图片。
- 公开模型 id 与上游 raw id 分开：`deepseek-v4.1-flash-1214` 是 Magpie 显示/路由的 id，`api.id` 仍是上游 `deepseek-v4.1-flash`；请求转发自动把公开 id 映射回 raw id，旧的 `freepi/deepseek-v4.1-flash` 请求仍兼容。
- 显示名统一清理为规范名（如 `GLM-5.3-Flash`、`Kimi K3.1 Pro`、`Amazon Ergo 1.0`、`DeepSeek V4.1 Flash 1017 Ultrafast`），所有显示名的字母数字都包含对应公开 id，Magpie UI 不在名称旁打印 raw id；`Kimi K3.1 Pro` 走 premium credits（x15）。

### 按账号权限显示模型

上游目录每个模型带 `access` 字段，插件按账号的权限与额度筛选模型列表，不贴可用性标签（只有 <1M 模型带上下文 K tag）：

| `access` | 谁能看到 |
|---|---|
| `free_unlimited` | 所有账号（Particle-1、DeepSeek V4.1 Flash 1214、GLM-5.3-Flash） |
| `free` | 每日额度未耗尽，或有 bonus / 钱包余额的账号（每日免费额度模型） |
| `premium_only` | 只有 `/me` 返回 `premium_credits > 0`（或有对应 active perk）的账号 |

- 未登录或没有 premium credits 的账号只看到 `free_unlimited` 与 `free` 模型；有 premium credits 的账号按权限看到 `premium_only` 模型。
- `free` 模型在账号已知且 `remaining_credits_today <= 0`，且 `bonus_credits` / `regular_wallet_credits` / `credit_usd` 都没有余额时隐藏（`free_unlimited` 不受影响；premium credits 不垫付 `free` 模型）。
- `premium_only` 只认 `premium_credits > 0` 或覆盖该模型的 active perk；旧响应缺 `premium_credits` 时保守隐藏，不凭 `credit_usd` / `subscription` 列出。
- 过滤结果为空时回退原目录（仍剥离内部 `access`、保留 tag），模型列表不会变成 0 个。
- 列表顺序固定为 `free_unlimited` → `free` → `premium_only`，同组内保持目录顺序。
- `/me` 只读、走 60 秒缓存，不触发广告或对话；`provider.models`、`config.models` 和 `/v1/models` 都按同一规则过滤。
- 显示名会清理前导装饰符（如 `✨`）与 `· ~Nx usage` 之类的后缀。

## 登录与续期

- **API Key（推荐）**：在 https://freepi.ai/dashboard/api 创建免费 API Key，然后在插件里选择「API Key（推荐 · Freepi Inference API）」粘贴。插件把它保存为 magpie 现有 `{type:"api", key}` 认证结构；端点 base URL 为 `https://inference.freepi.ai/v1`，认证头 `Authorization: Bearer <API_KEY>`，模型用 `deepseek-v4.1-flash`。
- **旧版 GitHub 设备码登录**：走 `https://api.freepi.ai`，按提示打开页面并输入设备码完成授权（保留给已有账号；官方 API 文档未说明旧 GitHub 登录 token 可用于 Inference API）。
- **粘贴旧版 Bearer token**：粘贴已有 GitHub 登录 JWT（旧版端点）。
- 旧版登录态失效时，错误按上游返回原样透传；插件不做自动登录或换号。
- API Key 模式不调用旧版 `/me`（用量卡片返回空窗口），也不触发广告保活；官方 Inference API 的额度/广告接口未见于公开文档。

## 额度与选项

用量卡片显示每日剩余额度，读取过程只读，不触发广告。

| 选项 | 作用 | 默认 |
|---|---|---|
| `ads_keepalive` | 对话前自动领取并上报 free-pi 广告，用来维持免费额度；关闭后不发任何广告请求 | 开 |

- 关闭广告保活可能让免费额度无法保活，请自行确认账号额度。
- 选项在 `package.json` 的 `magpie.providers.freepi.options` 与 `auth.options` 同时声明，宿主通过 `input.magpie.option("freepi", key)` 读取。
- 插件不做签到、邀请或后台定时任务。

## 安装与测试

```bash
magpie plugin add github:magpie-provider-Zey/magpie-freepi
```

包名：`magpie-freepi`。仓库是私有的，本地 git 需要具备对应 GitHub 授权，例如先执行 `gh auth login`。作为 magpie 插件加载后，在供应商列表里选择 **free-pi**，按提示登录即可。

在插件根目录运行：

```bash
npm test                 # node --test（tests/unit + tests/contract，离线）
npm run check            # 形状 / 选项 / 文档事实 / 无本地路径 / 无真 JWT
npm run doctor           # 只读体检：登录态、CLIENT_VERSION vs min/latest、目录条数、广告状态
node scripts/doctor.mjs --accounts <accounts.json>
node scripts/probe-live.mjs            # 默认 dry-run：只打印将调用的端点/模型，不联网
FREEPI_API_KEY=... node scripts/probe-live.mjs --live   # 联网 API Key 探测（发一次 chat）
FREEPI_TOKEN=... node scripts/probe-live.mjs --live     # 旧版联网探测（发一次广告与 chat；按 raw id deepseek-v4.1-flash 发上游）
```

`probe-live.mjs` 的旧版 OAuth 模式按插件同一映射发送上游 raw id `deepseek-v4.1-flash`（公开 id `deepseek-v4.1-flash-1214` 不是上游模型名，直发会 403 `model_requires_credits`）；dry-run 计划里的 `upstreamModel` 显示实际发送的 id。广告位无填充（HTTP 204）记为跳过，不挡后面的 chat 自检；chat 遇到 426 `unofficial Freepi client` 时换一次会话 id 重试。

CI（`.github/workflows/test.yml`）在 push / PR 时跑语法检查、`npm test`、`npm run check` 与离线 doctor；联网脚本不进 CI。

## 目录结构

```text
index.mjs                 插件钩子装配（config / auth / provider）
src/provider.mjs          地址、CLIENT_VERSION、静态模型表、MODEL_LIMITS、公开 id/显示名映射、模态、超时常量
src/auth.mjs              JWT、身份、设备码登录
src/client.mjs            所有 HTTP 请求出口、公共请求头、流式首包超时
src/ads.mjs               广告保活调度器（按账号、串行、可等待空闲）
src/catalog.mjs           /client-version 目录缓存/映射、默认模型、共享目录 store、Inference API /v1/models 目录
src/relay.mjs             对话转发、旧版/API Key 端点选择、非 2xx 透传 + hint + 冷却、SSE 接入
src/echo-model.mjs        2xx 响应 model 回显归一、reasoning 双写、Freepi Note 流式拦截
src/freepi-note.mjs       "Note from Freepi: ..." 提示识别与跨帧前缀判定
src/sse.mjs               行级 SSE 安全网（[DONE]、首包/空闲超时、候选帧暂留）
src/errors.mjs            错误码、classifyUpstream 中文 hint、错误体
src/redact.mjs            Bearer/JWT/token 字段脱敏
src/cooldown.mjs          402/403/429 账号短冷却
src/pacing.mjs            同账号请求节流 + 抖动闸
src/options.mjs           ads_keepalive 选项声明与读取
src/usage.mjs             /me → 额度窗口（只读）
scripts/check.mjs         形状 / 选项 / 文档事实 / 敏感模式检查
scripts/doctor.mjs        只读体检（登录态、版本、目录、广告状态）
scripts/probe-live.mjs    联网探测（会发广告与 chat）
tests/unit/               单元测试
tests/contract/           钩子与 relay 契约测试
tests/live/               联网脚本说明（不进 CI）
docs/protocol.md          协议证据
assets/icon.svg           本地 README / 插件图标
PROVENANCE.md             来源与本地打磨记录
```

## 已知限制

- 本仓库以本地补丁集维护（补丁集放在插件包之外）；升级或重装需用补丁集重放本地修改，不从上游直接同步。
- **API Key 模式**：按公开文档实现（base URL `https://inference.freepi.ai/v1`、Bearer 头、模型 `deepseek-v4.1-flash`、Key 创建页 `https://freepi.ai/dashboard/api`）；Key 的格式与有效期、限流、官方 Inference API 的 `/me` 或广告接口、旧 GitHub 登录 token 是否可用于官方 Inference API，公开文档未说明。官方 `docs/models-and-limits` 未明确 Inference API 是否计入免费无限档。官方 API 文档示例写 `max_context_size = 131072`，与模型表对 `deepseek-v4.1-flash-1214` 的 1M 归一（`MODEL_LIMITS`）不一致；模型表保留 1M/K 规则，真实上下文以服务端为准。
- **旧端点提示拦截**：`Note from Freepi:` 提示在 2xx 非流式响应中改为 `403 api_key_required`；流式响应在把响应头交给宿主前先预读开头帧，确认是普通回答（或 `[DONE]`）才返回 200 并把已读帧原样回放，命中提示则直接返回 `403 api_key_required` JSON（不先发 200 + SSE error 帧），让 magpie 识别失败并换组内下一个成员。开头预读阶段把 `:` 注释和 `event:` / `id:` / `retry:` 元数据行一律当元数据（即使上游用 `text/plain` 发流式 `: keepalive` 也不提前判定）。若普通回答已经流出后正文才出现提示，仍按 SSE error 帧（`code/api_key_required`、`status:403`、中文 hint 与脱敏原文）+ `[DONE]` 截断。2xx 命中提示后该账号冷却 1 分钟，后续请求直接 `429 account_cooldown`。流式在签名短语命中时立即停读并取消上游，不再等 `blocked later.` 或 EOF。非 2xx 提示保留原状态码并加 hint，不触发冷却。识别依赖 `Note from Freepi:` + 签名短语（`create a free API key` / `this endpoint is for Freepi` / `inference.freepi.ai/v1`），纯文本场景跨多行可识别。流式开头预读会让普通回答的响应头等到第一段可判定内容到达才发出（通常就是首字；最长受首包 60 秒超时约束）。
- 所有 2xx 响应的 `model` 都无条件改写为请求的公开模型 id（`deepseek-ai/...`、`z-ai/...` 等厂商前缀与未知 raw id 都不透传；旧 raw 请求归一公开 id），`served` 与请求的公开 id 一致；上游真实换模型不对外可见。
- 模型上下文/输出值来自公开模型页与 OpenRouter 复核（见模型目录）；没有公开值的模型省略 `limit` 不猜；目录未提供 `reasoning_efforts` 时不生成 `variants`。
- 402 / 403 / 429 冷却为账号级短冷却（402 取 `/me` `refill_at` 剩余时长，未知或已过期回落 5 分钟；403 1 分钟、429 按 `Retry-After` 缺省 60 秒；上限 30 分钟）；模型级 403 不冷却，但连续失败可能让整号短暂等待。2xx 旧接口提示拦截后按 `api_key_required` 冷却 1 分钟。
- 自动重试仅限三种：网络错误、`409 concurrent_session`（每账号 60 秒内最多一次 `/session/reset` 后按上游等待重试一次）、`403 ads_required`（广告保活开启时补看一次广告后重试一次，每请求一次上限）；其余非 2xx 原样透传。
- 关闭 `ads_keepalive` 后插件不发任何广告请求，免费额度可能无法保活。

## 许可与来源

MIT，见 [LICENSE](LICENSE)；上游来源与本地修改见 [NOTICE.md](NOTICE.md) / [PROVENANCE.md](PROVENANCE.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。
