# NOTICE

本仓库是面向 magpie 的 free-pi（freepi.ai）供应商插件，基于上游仓库 `baijiu666/magpie-FreePI` 0.1.11
（commit `97b8de5`，MIT，2026-12-16）维护；本仓库包名 `magpie-freepi`，本机安装的是本地补丁版，
补丁台账见 `.code/magpie-runtime/plugin-patches/magpie-freepi`（不属于插件包内容）。

## 上游

- 上游包名：`@baijiu666/magpie-freepi` 0.1.11；许可证 MIT，见 [LICENSE](LICENSE)。
- 上游仓库 2026-12-17 访问为 404，本机无法从上游同步；升级或重装后用补丁集重放本地修改。

## 本地修改（相对上游 0.1.11）

- `CLIENT_VERSION` 由 `0.6.23` 升到 `0.6.36`（服务端最低要求 0.6.28）。
- 模型兜底表同步 2026-12-17 线上 `/client-version` 的 32 个可用模型；上下文/输出取 2026-12-18 核实的
  `MODEL_LIMITS`（`freepi.ai/models/compare.md` + OpenRouter `stats_id` 复核）：>=1M 的 17 个统一写 `1,000,000`
  且不加上下文 tag，<1M 的 3 个保留真实值并带 K 值 tag（131K/262K/524K），其余 12 个省略 `limit` 不猜。
- 新增回显重写与 SSE 安全网（所有 2xx 响应的 `model` 统一改写为请求的公开模型 id，reasoning 双写、`[DONE]` 补齐/停读、首包/空闲超时）；
  第五轮把公开模型 id 与上游 raw id 分开：公开 `deepseek-v4.1-flash-1214`、`api.id` 为 `deepseek-v4.1-flash`，
  请求转发公开→raw，响应 `model` 无条件归一为请求的公开 id（旧 raw 请求也归一公开 id，未知 raw id / 厂商池标签 / 真实换模型不再透传）；
  显示名统一规范（`GLM-5.3-Flash`、`Kimi K3.1 Pro`、`Amazon Ergo 1.0`、
  `DeepSeek V4.1 Flash 1017 Ultrafast` 等），所有显示名都包含公开 id 字母数字。
- 按账号权限筛选模型：`src/availability.mjs` 按目录 `access`（free_unlimited/free/premium_only）和只读 `/me`
  （60 秒缓存，不触发广告/对话）的 `premium_credits`/active perks 过滤模型；免费 `free` 模型在每日额度与
  bonus/钱包余额都耗尽时隐藏，`free_unlimited` 始终保留，过滤为空时回退原目录；免费账号只看到 9 个免费模型，
  有 premium credits 的账号看到全部 32 个；不贴可用性标签（<1M 模型带上下文 K tag），顺序为免费无限 → 免费额度 → premium credits。
- 新增错误分类中文 hint、文本脱敏、按账号广告/对话节流与 402/403/429 短冷却。
- 新增 `ads_keepalive` 插件选项、只读钩子不再触发广告、共享目录来源、doctor/CI/测试分层与文档修正；
  仓库改为 `magpie-freepi` 私有包名并移除会发布到公共 npm 的 publish workflow。
- 0.1.16 新增官方 Inference API / API Key 登录（base `https://inference.freepi.ai/v1`，`Authorization: Bearer`，模型
  `deepseek-v4.1-flash`，Key 创建页 `https://freepi.ai/dashboard/api`；来源 https://freepi.ai/docs/api 与公开 `/v1/models`），
  保留旧版 GitHub 登录；新增 `Note from Freepi:` 提示识别与拦截（2xx 改 `403 api_key_required`，流式开头命中直接 403、已流出后改 SSE error 帧 + `[DONE]`，
  原文脱敏含 `ref`），`probe-live.mjs` 默认 dry-run。API Key 路径未用真实 Key 发过请求，未部署到本机安装目录。
- 0.1.17 旧接口 200 提示拦截后给该账号记 1 分钟本地冷却，冷却期内直接返回 `429 account_cooldown`，避免反复等旧接口几十秒才失败；流式签名命中即停读。
- 0.1.18 流式 2xx 在返回响应头前预读开头帧：命中 `Note from Freepi:` 提示时返回真正的 HTTP 403（不再先发 200 再在 SSE 里报错，magpie 能按失败换组内下一个成员），普通回答原样回放已读帧后继续流式。

## 声明

本插件为非官方插件，与 free-pi / freepi.ai 没有隶属或合作关系。上游协议随时可能变化，使用风险自负。
真实凭据与账号数据只保存在 magpie 自己的配置目录，仓库、日志与测试不保存明文凭据。
