# Provenance

This repository is an independent private fork maintained under the GitHub organization [magpie-provider-Zey](https://github.com/magpie-provider-Zey).
It no longer follows upstream updates automatically; this repository is the source of truth.

- Upstream origin (baseline import, commit 1): github:baijiu666/magpie-FreePI @ 97b8de5 (0.1.11)
- Local polish (commit 2): 2026-12-17, two rounds against the magpie-marvis / bohr bar.
- Current package: `magpie-freepi` 0.1.18, repo `github:magpie-provider-Zey/magpie-freepi`
- Local patch ledger (machine-local snapshot before this fork): `.code/magpie-runtime/plugin-patches/magpie-freepi`
- Offline test suite: node --test -> 192 passed (2026-12-21 stream notice HTTP 403 round, cooldown round, Freepi Note interception + official Inference API / API Key round)
- Live acceptance: legacy 3426 shim `/v1/models` exposes public id `freepi/deepseek-v4.1-flash-1214`;
  minimal stream probe HTTP 200 with response `model` and `usage.jsonl` `model`/`served` both `deepseek-v4.1-flash-1214`
  (that live record predates 0.1.16; the 0.1.16 API-key path and notice interception are offline-mock verified only).
- Maintainer: Zey0829 (org member)

