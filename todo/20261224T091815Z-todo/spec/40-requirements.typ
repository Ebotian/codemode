#import "../lib/schema.typ": req

= 审查与实测规范要求

#req(
  id: "REQ-AUD-01",
  goal: "GOAL-AUD-01",
  rfc: "MUST",
  statement: "MUST 以 Z3 与 Lean 4.36.0 形式化证明原方案 bar(d)->|d| 不可满足性、80% 功效 n=12,365 与修正后支配门 ok_v2（含负控），并在本地真实执行 recheck.sh、Typst eval 及 scored.json 冷热翻转复算。",
  owners: ("mod.fv_runner", "mod.proposal_audit"),
  algo: "ALGO-AUD-01",
  evidence: ("EV-CODE-SYNC", "EV-PAPER-STATS", "EV-PROBE-BASE"),
  binary: true,
  formula: true,
  verify-method: ("A", "T"),
  verify-level: "system",
  verify-tier: ("fv", "live"),
  probes: (
    fv: "bun audit/cli/audit.ts fv-stats",
    live: "bun audit/cli/audit.ts proposal-stats",
  ),
  probe-rev: 1,
)

#req(
  id: "REQ-AUD-02",
  goal: "GOAL-AUD-01",
  rfc: "MUST",
  statement: "MUST 以 Z3 对核心算子 A0–A6 全量建立无反例性质证明，并在真实源码与二进制解析器上实测复现 sanitize.ts 120B 溢出、Shell AST vs 正则 STAGES 假阳性、UTF-8 切片/哨兵碰撞及 494 行 W405 风险。",
  owners: ("mod.fv_runner", "mod.proposal_audit"),
  algo: "ALGO-AUD-02",
  evidence: ("EV-CODE-SYNC", "EV-CODE-REPO", "EV-PROBE-BASE"),
  binary: true,
  formula: true,
  verify-method: ("A", "T"),
  verify-level: "system",
  verify-tier: ("fv", "live"),
  probes: (
    fv: "bun audit/cli/audit.ts fv-ops",
    live: "bun audit/cli/audit.ts proposal-code",
  ),
  probe-rev: 1,
)

#req(
  id: "REQ-AUD-03",
  goal: "GOAL-AUD-01",
  rfc: "MUST",
  statement: "MUST 在 W6800 真机（pid/端口/DRM compute 实时校验）完成 G1（冷热 KV 缓存与 n_probs=10 首 token logit 边距测量）与 G2（等 token 中性词对照、原生 tools schema 调用与 enable_thinking=true 成本测量）。",
  owners: ("mod.gpu_exp_core", "mod.cli_gpu"),
  algo: "ALGO-AUD-03",
  evidence: ("EV-PROBE-BASE", "EV-OSS-LLAMA"),
  binary: true,
  formula: false,
  verify-method: ("D", "T"),
  verify-level: "system",
  verify-tier: ("live",),
  probe: "bun audit/cli/gpu.ts g1-g2",
  probe-rev: 1,
)

#req(
  id: "REQ-AUD-04",
  goal: "GOAL-AUD-01",
  rfc: "MUST",
  statement: "MUST 在 W6800 真机完成 G3（>=8 KiB 真实尺度日志的 head/middle/tail/namesake/none 与真实两轮 READ 补读反事实回放），实测并比较总输入/输出 token、cache_n 复用、错误幻觉率与端到端时延。",
  owners: ("mod.gpu_exp_core", "mod.cli_gpu"),
  algo: "ALGO-AUD-03",
  evidence: ("EV-CODE-SYNC", "EV-OSS-LLAMA"),
  binary: true,
  formula: false,
  verify-method: ("D", "T"),
  verify-level: "system",
  verify-tier: ("live",),
  probe: "bun audit/cli/gpu.ts g3",
  probe-rev: 1,
)

#req(
  id: "REQ-AUD-05",
  goal: "GOAL-AUD-01",
  rfc: "MUST",
  statement: "MUST 在 W6800 真机完成 G4（补齐路线 01 故障三联、03 未知写边界、05 快照组合与 06 短引用消歧/过期实测）并在 Qwen3-0.6B（8082）完成 G5 跨模型对照实测。",
  owners: ("mod.gpu_exp_routes", "mod.cli_gpu"),
  algo: "ALGO-AUD-03",
  evidence: ("EV-CODE-SYNC", "EV-OSS-LLAMA"),
  binary: true,
  formula: false,
  verify-method: ("D", "T"),
  verify-level: "system",
  verify-tier: ("live",),
  probe: "bun audit/cli/gpu.ts g4-g5",
  probe-rev: 1,
)

#req(
  id: "REQ-AUD-06",
  goal: "GOAL-AUD-01",
  rfc: "MUST",
  statement: "MUST 以 Z3 与运行时 TS 校验器证明 10-Commit 提交链构成严格无环 DAG、100% 覆盖 R01–R17/A0–A7/17 模块、零 @RO 越权且包含 W405 前置拆分，同时验证本审查目录 AST 双图与 spec/30-topology.typ 零漂移。",
  owners: ("mod.chain_validator", "mod.drift"),
  algo: "ALGO-AUD-04",
  evidence: ("EV-CODE-REPO",),
  binary: true,
  formula: true,
  verify-method: ("A", "T"),
  verify-level: "system",
  verify-tier: ("fv", "live"),
  probes: (
    fv: "bun audit/cli/audit.ts fv-chain",
    live: "bun audit/cli/audit.ts chain-and-drift",
  ),
  probe-rev: 1,
)
