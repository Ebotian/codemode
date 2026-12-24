#import "../lib/schema.typ": evidence

= Evidence Index (4-Source Intake)

#evidence(
  id: "EV-CODE-01",
  kind: "code",
  goals: ("GOAL-001",),
  source: "repo:src/pty/sanitize.ts:286-339 & src/core/autofix/autofix.ts:1-494 & src/cli/hooks/pi/evaluate.ts:1-494",
  summary: "truncateLinesBudget 原实现使用 UTF-16 .length 与硬编码 sum=80 导致 120B 预算溢出至 1616B/8059B；autofix.ts 与 evaluate.ts 均达 494 行（距 W405 500 行红线仅余 6 行）。",
  metrics: (sanitize_overflow_bytes: 1616, autofix_loc: 494, evaluate_loc: 494),
)

#evidence(
  id: "EV-CODE-02",
  kind: "code",
  goals: ("GOAL-001",),
  source: "repo:src/frontends/shell/parser.ts & integrations/pi/codemode/src/pty/tool.ts & tests/core/topology-drift.test.ts",
  summary: "Shell AST 解析准确识别引号/heredoc 内伪管道，消除正则 2/2 误报；REQ-TOP-001 强制 integrations/pi/** 与 src/** zero crossIpcEdges 及 mod.shell_autofix/mod.hook_pi_eval >= 0.60 内聚度。",
  metrics: (regex_fp_eliminated: 2, cross_ipc_edges: 0, max_loc: 500),
)

#evidence(
  id: "EV-PAPER-01",
  kind: "paper",
  goals: ("GOAL-001",),
  source: "Hoeffding (1963) JASA Theorem 2 + 20261224T091815Z-todo/fv/StatisticalBounds.lean",
  summary: "三类占优门控区分 J_hard <= 0、J_behavior (< 0) 与 J_prot (<= tau_j)；Typst 使用 overline(d) 避免 bar(d)->|d| 解析错误；w=2, K=60, delta=0.05, alpha=0.05 时 80% 功效需 n_power80=12365（vs 半宽 5673）。",
  metrics: (halfwidth_n: 5673, power80_n: 12365, lean_sorry: 0),
)

#evidence(
  id: "EV-PAPER-02",
  kind: "paper",
  goals: ("GOAL-001",),
  source: "RFC 8259 UTF-8 Byte Ledger + RFC 9110 Sec. 9.2.2 Non-Idempotent Write + ToolBench/Context Management",
  summary: "非幂等写入处于 WRITING_UNCONFIRMED 状态严禁重试，只能降级只读 status；最终可见内容须按真实 UTF-8 字节与码点/代理对边界统一记账。",
  metrics: (max_hint_utf8_bytes: 96, write_unknown_retries: 0),
)

#evidence(
  id: "EV-PROBE-01",
  kind: "probe",
  goals: ("GOAL-001",),
  source: "live:W6800 (127.0.0.1:55031, Qwen4-35B-A3B-Heretic-v3:Q4_K_XL) + CPU (127.0.0.1:8082, Qwen3-0.6B-Q8_0)",
  summary: "G1 36 轮实测确认同 token 序列冷/热 cache_n (0 vs 121) 导致 2 例决策翻转（first/delta -0.661->+0.7721，middle/plus +0.398->-0.1746）；G2 揭示等长中性词 6/6 vs NEW/ADD cue 2/6。",
  metrics: (kv_flips: 2, cue_new_acc: 0.333, neutral_acc: 1.0, model_06b_route: 0.0),
)

#evidence(
  id: "EV-PROBE-02",
  kind: "probe",
  goals: ("GOAL-001",),
  source: "live:W6800 G3 (18.3 KiB 日志闭环) & G4 (边界路由 01/03/05/06)",
  summary: "G3 中 head_tail_1024B 在 middle/namesake 静默错答 NONE (3/5)，head_tail_plus_delta 实现 5/5（1.16 KiB，约 575-585 tokens，~0.8s，较全量 7348 tokens 提速 ~8x）；G4 证实模型仅 6/10，边界校验必须下沉至确定性运行态。",
  metrics: (raw_full_pass: 5, head_tail_pass: 3, delta_pass: 5, prompt_tokens_delta: 585),
)

#evidence(
  id: "EV-OSS-01",
  kind: "oss",
  goals: ("GOAL-001",),
  source: "oss:cm-pty (src/pty/sanitize.ts, session/helpers.ts) + pi-mono truncate + Z3 4.16.0 / Lean 4.36.0",
  summary: "对比截断框架与异步流状态机，确立不可重发 7 状态机、取消栅栏以及逐字可逆 @@ 字节填充帧格式，保障与既有 test/pty-*.test.ts 100% 后向兼容。",
  metrics: (fsm_states: 7, escape_overhead_min: 1),
)
