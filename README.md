# magpie-FreePI

把 free-pi（freepi.ai）的模型池接进 magpie。本机安装版是上游 0.1.11（commit `97b8de5`）的本地补丁版：
`CLIENT_VERSION` 为 **0.6.36**（服务端最低 0.6.28），模型兜底表对齐 2026-12-17 线上目录 32 条。

## 功能

- GitHub 设备码登录，也可以粘贴已有的 Bearer token。
- 模型列表跟随 free-pi 官方 `/client-version` 目录自动更新，支持流式对话；`config` 与 `provider.models` 共用同一目录来源。
- 广告保活受插件选项 `ads_keepalive` 控制（默认开启）；只读钩子（`loader` / `provider.models` / `usage`）不触发广告。
- 非 2xx 错误保留状态码、`code`/`message` 与 `Retry-After`，只在 JSON 错误体追加中文 `hint`（`error.hint`）和 `x-freepi-error-kind` 头；插件不自动重试、不自动换号。
- 同账号广告与对话串行 + 小幅抖动；402/403/429 后本地短冷却（回 `429 account_cooldown` + `Retry-After`）。
- 成功流式响应经 SSE 安全网：只重写已知回声 `model`、`reasoning_content` ↔ `reasoning` 双写、缺 `[DONE]` 补齐、收到 `[DONE]` 停读、首包/空闲超时。
- 用量卡片显示今日剩余额度（只读，不触发广告）。
- 错误文本、日志与探测输出统一脱敏（Bearer / JWT / token 字段）。

> 登录即表示同意 free-pi 的条款。免费版靠展示广告维持，并可能用对话训练模型。

## 插件选项

| 选项 | 作用 | 默认 |
|---|---|---|
| `ads_keepalive` | 对话前自动领取并上报 free-pi 广告，维持免费额度；关闭后不发任何广告请求 | 开 |

- 关闭广告保活可能让免费额度无法保活，请自行确认账号额度。
- 选项在 `package.json` 的 `magpie.providers.freepi.options` 与 `auth.options` 同时声明，宿主重读自 `input.magpie.option("freepi", key)`。

## 模型目录

静态兜底表 `MODEL_DEFS`（2026-12-17 线上 `/client-version` 32 条；运行时优先线上目录，默认模型取目录 `default_model`，当前 `particle`）：

| 模型 id | 显示名 | 免费 | 倍率 | 输入 |
|---|---|---|---|---|
| `particle` | Particle-1 | 是 | — | 文本 |
| `deepseek-v4.1-flash` | DeepSeek V4.1 Flash 1214 | 是 | — | 文本 / 图片 |
| `glm-5.3-flash` | GLM 5.3 Flash | 是 | — | 文本 / 图片 / 视频 |
| `abliterated-large-flash` | Abliterated Large Flash · Defense | 否 | x24 | 文本 |
| `abliterated-large-v2` | Abliterated Large V2 · Defense | 否 | x73 | 文本 |
| `amazon-ergo-1.0` | Amazon Ergo | 否 | x4.3 | 文本 |
| `deepseek-v4.1-flash-1017-ultrafast` | DeepSeek V4.1 Flash 600tps | 否 | x2.2 | 文本 |
| `deepseek-v4.1-flash-abliterated` | DeepSeek V4.1 Flash Abliterated · Defense | 否 | x24 | 文本 |
| `deepseek-v4-pro` | DeepSeek V4 Pro | 否 | x5.9 | 文本 |
| `gemini-4-carbon` | Gemini 4 Carbon | 否 | x13 | 文本 |
| `gemini-4-hydrogen` | Gemini 4 Hydrogen | 否 | x9.6 | 文本 |
| `gemini-4-neon` | Gemini 4 Neon | 否 | x19 | 文本 |
| `gemma-4-uncensored` | Gemma 4 Uncensored · Defense | 否 | x24 | 文本 |
| `glm-4.7-flash-heretic` | GLM 4.7 Flash Heretic · Defense | 否 | x24 | 文本 |
| `glm-5.4` | GLM 5.4 | 否 | x9.2 | 文本 |
| `gpt-6.2-astra` | GPT-6.2 Astra | 否 | x51 | 文本 |
| `gpt-6.3-astra` | GPT-6.3 Astra | 否 | x51 | 文本 |
| `gpt-oss-20b` | GPT-OSS 20B | 否 | x0.2 | 文本 |
| `hy4-flash` | Hy4 Flash | 否 | x0.2 | 文本 |
| `inkling-2-mini` | Inkling 2 Mini | 否 | x0.5 | 文本 |
| `kimi-k3.1-pro` | Kimi K3.1 Pro · premium credits | 否 | x15 | 文本 / 图片 / 视频 |
| `ling-3.0-flash` | Ling 3.0 Flash | 否 | x0.1 | 文本 |
| `ling-3.1-flash` | Ling 3.1 Flash | 否 | x0.3 | 文本 |
| `mimo-v2.6-flash` | MiMo V2.6 Flash (Xiaomi) | 否 | x0.6 | 文本 / 图片 / 视频 |
| `qwen3.5-35b-darkbloom` | Qwen3.5 35B (Darkbloom) | 否 | x1.6 | 文本 |
| `qwen3.6-plus-uncensored` | Qwen 3.6 Plus Uncensored · Defense | 否 | x24 | 文本 |
| `qwen3.7-flash` | Qwen 3.7 Flash | 否 | x0.7 | 文本 |
| `qwen4-35b-a3b` | Qwen 4 35B A3B | 否 | x0.3 | 文本 |
| `solar-mini-4` | Solar Mini 4 | 否 | x0.3 | 文本 |
| `solar-pro-4` | Solar Pro 4 | 否 | x0.9 | 文本 |
| `ultra-ultra-fast-credits` | Ultra Ultra Fast (credits) | 否 | x2.6 | 文本 |
| `uncensored-1.2` | Uncensored 1.2 · Defense | 否 | x24 | 文本 |

- 上下文 / 输出按 CLI 固定 **200,000 / 32,768**；`reasoning=true`、`toolcall=true`、cost 0。
  目录若提供 `context_window` / `max_output_tokens` / `reasoning_efforts` 才覆盖；当前目录不提供，故 `capabilities.efforts` 为空数组、不生成 `variants`。
- 输入模态按 `MODEL_INPUTS` 标 4 个多模态模型（CLI 自己走 vision 工具，所以 CLI 配置写 text-only；Magpie 直接透传图片）。
- 显示名清理前导装饰符（如 `✨`）与 `· ~Nx usage` 等后缀。

## 文件对照

```text
index.mjs                 插件钩子装配（config / auth / provider）
src/provider.mjs          地址、CLIENT_VERSION、静态模型表、模态、回声别名、超时常量
src/auth.mjs              JWT、身份、设备码登录
src/client.mjs            所有 HTTP 请求出口、公共请求头、流式首包超时
src/ads.mjs               广告保活调度器（按账号、串行、可等待空闲）
src/catalog.mjs           /client-version 目录缓存/映射、default_model、共享目录 store
src/relay.mjs             对话转发、非 2xx 透传 + hint + 冷却、SSE 接入
src/echo-model.mjs        已知回声 model 重写、reasoning 双写
src/sse.mjs               行级 SSE 安全网（[DONE]、首包/空闲超时）
src/errors.mjs            错误码、classifyUpstream 中文 hint、错误体
src/redact.mjs            Bearer/JWT/token 字段脱敏
src/cooldown.mjs          402/403/429 账号短冷却
src/pacing.mjs            同账号请求节流 + 抖动闸
src/options.mjs           ads_keepalive 选项声明与读取
src/usage.mjs             /me → 额度窗口（只读）
scripts/check.mjs         形状 / 选项 / 文档事实 / 敏感模式检查
scripts/doctor.mjs        只读体检（登录态、版本、目录、广告状态）
scripts/probe-live.mjs    真机探测（会发广告与 chat）
tests/unit/               单元测试
tests/contract/           钩子与 relay 契约测试
tests/fixtures/           共用夹具（token / JSON / SSE 样本）
tests/live/               真机脚本说明（不进 CI）
```

## 安装与使用

```bash
magpie plugin add github:baijiu666/magpie-FreePI   # 上游仓库 2026-12-17 为 404；本机走补丁集重放
```

作为 magpie 插件加载后，在供应商列表里选择 **free-pi**，按提示登录即可。本机补丁重放见
`E:\Claude\.code\magpie-runtime\plugin-patches\magpie-freepi\reapply.ps1`（插件包外台账）。

## 自检与测试

在插件根目录运行：

```bash
npm test                 # node --test（tests/unit + tests/contract，离线）
npm run check            # 形状 / 选项 / 文档事实 / 无本机路径 / 无真 JWT
npm run doctor           # 只读体检：登录态、CLIENT_VERSION vs min/latest、目录条数、广告状态
node scripts/doctor.mjs --accounts <accounts.json>
FREEPI_TOKEN=... npm run probe   # 真机探测（会发一次广告与 chat）
```

CI（`.github/workflows/test.yml`）在 push / PR 跑语法检查、`npm test`、`npm run check` 与离线 doctor；真机脚本不进 CI。

## 已知限制

- 非官方插件，与 free-pi / freepi.ai 无从属关系；上游协议与目录随时可能变化。
- 上游仓库 404，无法 `magpie plugin update`；升级/重装后需用补丁集重放本地修改。
- 上游流式样本尚未在真机抓取：SSE 安全网按 OpenAI 兼容 SSE 规格实现（`[DONE]`、`reasoning_content` / `reasoning`），未知 `model` 值一律透传，不掩饰真实换模型。
- 每模型上下文 / 输出当前统一用 CLI 保守值 200,000 / 32,768；官网标称值（如 1M）未采用，目录也未提供 efforts，故不生成 `variants`。
- 402/403/429 冷却为账号级短冷却（402 5 分钟、403 1 分钟、429 按 `Retry-After` 上限 30 分钟）；模型级 403 不冷却，但连续失败可能让整号短暂等待。
- 0.6.36 下广告保活与真机流式长连接只在离线 mock 覆盖，真实上游行为未验证；`deepseek-v4.1-flash` 实际后端版本需另跑指纹确认。
- 关闭 `ads_keepalive` 后插件不发任何广告请求，免费额度可能无法保活。

## 许可与来源

MIT，见 [LICENSE](LICENSE)；上游来源与本地修改见 [NOTICE.md](NOTICE.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。
