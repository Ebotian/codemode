#import "../lib/schema.typ": goal

= 审查目标与工程约束

#goal(
  id: "GOAL-AUD-01",
  title: "对 20261224T075507Z-todo/report-sync.pdf 实施零盲区独立审查、Z3/Lean4 形式化验算、W6800+CPU 双机真权重实测并产出可执行的 10-Commit 提交链",
  time-budget: "离线静态审查与 Z3/Lean4 证明 < 30s；单次 W6800 GPU 实测批次 < 180s；零 time.sleep/Bun.sleep 阻塞等待（轮询间隔 <= 250ms）；GPU slot 仅复用空闲常驻进程。",
  space-budget: "本独立审查全部脚本、FV、GPU 产物与报告严格隔离于新建 UTC 目录；不修改 20261224T075507Z-todo/、src/、test/、tests/ 或 .tddmc/ 任何字节；单 TS 文件 <= 500 行。",
  snr-runtime: "100% 复现并量化原方案 Ch 1–15 的数学/SMT/GPU/代码缺陷（AUD-01..AUD-10）；W6800 每次请求必须记录 drm-engine-compute > 0、id_task 连续性、cache_n、n_probs logit 边距与 MTP draft_n；FV 全量 unsat 且含负控拒绝。",
  snr-static: "4 层无环双图（11 模块，Ce <= 4，非叶内聚 >= 0.33，scatter <= 2）；10-Commit 提交链零 @RO 越权且 100% 覆盖 R01–R17 与 A0–A7。",
  tradeoffs: (
    "零污染原则：不改动原方案目录与仓库脏工作区，提交链以机器校验的 JSON + Z3 DAG 契约交付。",
    "GPU 安全原则：绝不重启或切换 llama-server，仅直连已驻留的 W6800 55031 与 CPU 8082 worker。",
    "证据优先原则：审查结论与补充规格只引用真实 Z3/Lean4/TS-AST/W6800 实测 JSON 产物。",
  ),
)
