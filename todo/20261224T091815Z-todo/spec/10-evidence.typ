#import "../lib/schema.typ": evidence

= 四源基线证据登记

#evidence(
  id: "EV-CODE-SYNC",
  kind: "code",
  goals: ("GOAL-AUD-01",),
  source: "todo/20261224T075507Z-todo/spec/08-contract.typ:53 · evidence/dominance.smt2:9-10 · live/gpu.py:175-189 · study/*.py",
  summary: "直接静态审查发现：Typst bar(d) 渲染为 |d| 导致 Hoeffding 上界恒正；dominance.smt2 未分离 J_behavior 与存储字节；gpu.py 构造双 system 与裸 tool 模板；experiment.py 按字节切片破坏 UTF-8 并用未转义 @repeat 标记；scan.py STAGES 正则误匹配引号/heredoc 内管道。",
  metrics: (bar_d_abs: true, smt_jbehavior_missing: true, gpu_time_sleep: true),
)

#evidence(
  id: "EV-CODE-REPO",
  kind: "code",
  goals: ("GOAL-AUD-01",),
  source: "src/core/autofix/autofix.ts (494L) · src/cli/hooks/pi/evaluate.ts (494L) · src/pty/sanitize.ts:286-339 · scripts/verify/pi/fv-z3.ts · tddmathcheck scope --json",
  summary: "仓库基线核对：autofix.ts 与 evaluate.ts 均已达 494 行（距 W405 500 行红线仅差 6 行）；truncateLinesBudget 按 UTF-16 length 与 sum=80 计算且下界 h+t>4 导致 120B 溢出反例；fv-z3.ts 为仓库权威 Z3 门禁接口；test/**/*.test.ts、package.json、tsconfig.json、.tddmc/** 为 @RO。",
  metrics: (autofix_lines: 494, evaluate_lines: 494, w405_cap: 500),
)

#evidence(
  id: "EV-PROBE-BASE",
  kind: "probe",
  goals: ("GOAL-AUD-01",),
  source: "20261224T075507Z-todo/recheck.sh · study/preview.ts · live/runs/20261224T084649Z/scored.json",
  summary: "基线复跑确认：recheck.sh 与 preview.ts 全量字节级复现通过；但进一步按 (case, arm, mode) 分组分析 scored.json 发现：temp=0, seed=317 下 identical tokens 在 cold(cache_n=0) 与 warm(cache_n=121) 之间出现双向 3/3 确定性翻转（first/delta 0/3->3/3, middle/plus 3/3->0/3），原 Ch 8 未报告或解释。",
  metrics: (recheck_exit: 0, preview_cmp_exit: 0, cold_warm_flips: 2),
)

#evidence(
  id: "EV-PAPER-STATS",
  kind: "paper",
  goals: ("GOAL-AUD-01",),
  source: "Hoeffding 1963 Thm 2 · Typst 0.15 Math Reference · arXiv:2612.05657 (HarnessTax) · arXiv:2406.12045 (τ-bench)",
  summary: "统计学与形式化校验：双侧/单侧 Hoeffding 80% 功效需 (sqrt(ln(K/alpha))+sqrt(ln(1/beta)))^2 * (u-l)^2 / (2*delta^2) = 12,365 簇（原方案 5,673 仅控半宽未达 80% 功效）；且严格 U <= 0 在零差异随机端点上必以概率 1 拒绝（需区分严格改善端点、硬不变量与非劣效界 tau_j）。",
  metrics: (halfwidth_n: 5673, power80_n: 12365, ratio: 2.18),
)

#evidence(
  id: "EV-OSS-LLAMA",
  kind: "oss",
  goals: ("GOAL-AUD-01",),
  source: "llama.cpp b4-5612da1 server-common.cpp:148-169,1812-1875 · Qwen4-35B-A3B Vulkan1 (port 55031) · Qwen3-0.6B CPU (port 8082) · Lean v4.36.0 · Z3 4.16.0",
  summary: "实测引擎与证明器就绪：llama-server 暴露 /slots (id_task, is_processing), /props (chat_template), /tokenize, /completion (n_probs, timings, draft_n) 及 /v1/chat/completions (tools, enable_thinking)；W6800 drm-engine-compute 可在 /proc/<pid>/fdinfo 实时读取；Z3 4.16.0 与 Lean 4.36.0 本地可用。",
  metrics: (w6800_port: 55031, cpu_port: 8082, z3: "4.16.0", lean: "4.36.0"),
)
