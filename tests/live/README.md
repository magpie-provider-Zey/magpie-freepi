# Live tests

真机探测脚本是 `scripts/probe-live.mjs`（会发一次广告与一次 chat，花少量额度）：

```bash
FREEPI_TOKEN=<token> node scripts/probe-live.mjs
node scripts/probe-live.mjs --accounts <accounts.json | plugin-auth.json>
```

只读体检是 `scripts/doctor.mjs`（只查 `/me` 与 `/client-version`，不发广告/对话）：

```bash
node scripts/doctor.mjs
node scripts/doctor.mjs --accounts <accounts.json>
```

两者都不在 CI 与 `node --test` 里跑：CI 只跑离线 unit / contract 测试与形状检查。
