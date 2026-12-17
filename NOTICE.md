# NOTICE

本仓库是面向 magpie 的 free-pi（freepi.ai）供应商插件，基于上游仓库 `baijiu666/magpie-FreePI` 0.1.11
（commit `97b8de5`，MIT，2026-12-16）维护；本机安装的是在此基线上的本地补丁版，补丁台账见
`E:\Claude\.code\magpie-runtime\plugin-patches\magpie-freepi`（不属于插件包内容）。

## 上游

- 包名：`@baijiu666/magpie-freepi` 0.1.11；许可证 MIT，见 [LICENSE](LICENSE)。
- 上游仓库 2026-12-17 访问为 404，本机无法从上游同步；升级或重装后用补丁集重放本地修改。

## 本地修改（相对上游 0.1.11）

- `CLIENT_VERSION` 由 `0.6.23` 升到 `0.6.36`（服务端最低要求 0.6.28）。
- 模型兜底表同步 2026-12-17 线上 `/client-version` 的 32 个可用模型。
- 新增回显重写与 SSE 安全网（模型只重写已知回声、reasoning 双写、`[DONE]` 补齐/停读、首包/空闲超时）；
  第四轮按 usage 证据扩充回声别名：`deepseek-ai/deepseek-v4.1-flash-1214`、`deepseek-ai/deepseek-v41-flash-1017`
  → `deepseek-v4.1-flash`，`glm5.3flash` → `glm-5.3-flash`，未知标签与真实换模型仍透传。
- 新增错误分类中文 hint、文本脱敏、按账号广告/对话节流与 402/403/429 短冷却。
- 新增 `ads_keepalive` 插件选项、只读钩子不再触发广告、共享目录来源、doctor/CI/测试分层与文档修正。

## 声明

本插件为非官方插件，与 free-pi / freepi.ai 没有隶属或合作关系。上游协议随时可能变化，使用风险自负。
真实凭据与账号数据只保存在 magpie 自己的配置目录，仓库、日志与测试不保存明文凭据。
