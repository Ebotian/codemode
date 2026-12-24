#import "../lib/schema.typ": algo

= 审查算法与形式化先验

#let adopted(s) = (mode: "adopted", spec: s)
#let deviated(s, b, e, j) = (mode: "deviated", basis: b, spec: s, justification: j, evidence: e)

#algo(
  id: "ALGO-AUD-01",
  name: "统计学门禁与支配关系形式化验算",
  domain: "Ch 5, Ch 9, evidence/dominance.smt2",
  formula: true,
  complexity: (time: "O(G * M + Q_z3)", space: "O(G + M)"),
  error-bound: "有理数区间与整数缩放零舍入误差；Z3/Lean4 零 unknown/sorry。",
  evidence: ("EV-CODE-SYNC", "EV-PAPER-STATS"),
  priors: (
    parallel: adopted("各组独立检验并发求值，Z3 多查询按 Push/Pop 分区检查"),
    probabilistic: deviated("确定性 Z3 SMT + Lean4 定理证明，禁止采样代替数学证明", "invariant", ("EV-PAPER-STATS",), "数学定理与支配不等式必须在全称域上零反例成立，随机采样不能替代证明。"),
    rolling: adopted("逐条记录审计数理边界并增量校核新反例"),
    continuous: adopted("连续有理区间与非劣效容忍界 tau_j >= 0 平滑替代零宽悬崖"),
  ),
  body: [
    形式化检验：1) Typst `bar(d)` 导致的 $|d| + r > 0$ 不可满足性；2) Hoeffding 80% 功效精确样本量 $n = 12{,}365 > 5{,}673$；3) 零差异受保护随机端点的 $U <= 0$ 必拒悖论与三类端点支配模型 $"ok"_(v 2)$。
  ],
)

#algo(
  id: "ALGO-AUD-02",
  name: "核心算子 A0–A6 性质证明与源码漂移核验",
  domain: "Ch 9–10, study/*, src/pty/sanitize.ts, src/frontends/shell/parser.ts",
  formula: true,
  complexity: (time: "O(N_lines + |AST| + Q_z3)", space: "O(|AST|)"),
  error-bound: "算子不变量在 Z3 有界整数/集合模型下零反例；源码行数与 AST 零漏报。",
  evidence: ("EV-CODE-SYNC", "EV-CODE-REPO", "EV-PROBE-BASE"),
  priors: (
    parallel: adopted("算子 SMT 查询与各源码文件 AST 扫描相互独立并行"),
    probabilistic: deviated("基于 TypeScript Compiler AST 与 Z3 符号求值的确定性验证", "invariant", ("EV-CODE-REPO",), "语法树漂移、UTF-8/UTF-16 边界与反序列化双射属于确定性结构约束。"),
    rolling: adopted("流式扫描文件行数与 AST 节点"),
    continuous: deviated("算子代数律（A0 守恒、A1 唯一类、A3 前缀、A4 双射、A5 非交换）离散精确判定", "invariant", ("EV-CODE-SYNC",), "原子状态迁移、字节帧边界与非交换代数不存在连续近似中间态。"),
  ),
  body: [
    对 A0–A6 逐一建立 Z3 unsat 证明，并在真实源码上复现 `sanitize.ts` 120B 溢出、Shell AST vs `STAGES` 正则假阳性、`experiment.py` UTF-8 截断与 `@repeat` 哨兵碰撞及 `W405` 494 行逼近风险。
  ],
)

#algo(
  id: "ALGO-AUD-03",
  name: "W6800 + CPU 双端受控实测与多轮反事实回放",
  domain: "Ch 6, Ch 8, live/*",
  formula: false,
  complexity: (time: "O(R_gpu * (T_prefill + T_gen))", space: "O(ctx_len + events)"),
  error-bound: "100% 校验 id_task 连续性、drm-engine-compute > 0、cache_n 精确相等。",
  evidence: ("EV-PROBE-BASE", "EV-OSS-LLAMA"),
  priors: (
    parallel: deviated("单槽位 W6800 串行排队（防 KV 污染），仅 CPU 8082 与 W6800 55031 可跨设备并发", "invariant", ("EV-OSS-LLAMA",), "W6800 worker total_slots=1，并发请求会破坏 cache_n 与 id_task 隔离性。"),
    probabilistic: deviated("temperature=0, seed=317 确定性贪心解码 + n_probs=10 对数概率分布采集", "probe", ("EV-PROBE-BASE",), "必须分离 KV 量化数值微扰与随机采样方差，直接观测首 token logit 边距。"),
    rolling: adopted("SSE 流式逐 token 记录到达时间戳与两轮交互状态"),
    continuous: adopted("直接量测连续对数概率边距 delta_logit 与毫秒级延迟向量"),
  ),
  body: [
    实测 G1（冷热 KV 翻转与 logit 边距）、G2（等 token 中性词 / 原生 tools / enable_thinking）、G3（>=8 KiB 长日志与 2 轮 READ 回放）、G4（01/03/05/06 四条未测路线）、G5（Qwen3-0.6B 跨模型差异）。
  ],
)

#algo(
  id: "ALGO-AUD-04",
  name: "10-Commit 原子提交链 DAG 与边界闭环校验",
  domain: "Ch 10–12, tddmathcheck @RW/@RO, audit 自身双图",
  formula: true,
  complexity: (time: "O(V + E + |Files|)", space: "O(V + E)"),
  error-bound: "Kosaraju SCC 零环、@RO 越权 0、R01–R17/A0–A7 覆盖率 100%。",
  evidence: ("EV-CODE-REPO",),
  priors: (
    parallel: adopted("独立 commit 验证门与各模块 AST 抽边并行检查"),
    probabilistic: deviated("基于 Kahn + Kosaraju SCC 与 Z3 拓扑序的精确判定", "invariant", ("EV-CODE-REPO",), "提交依赖图无环性与 @RO 路径隔离为硬安全不变量，不容许概率近似。"),
    rolling: adopted("按提交序号逐层递增验证覆盖与行预算"),
    continuous: deviated("提交边界离散切分与原子准入/回滚门", "invariant", ("EV-CODE-REPO",), "Git commit 与 tddmathcheck 边界为严格离散原子单位。"),
  ),
  body: [
    通过 Z3 与运行时 TS 校验器联合证明 10 个提交构成无环 DAG，前置拆分 494 行 `W405` 风险文件，零侵入 `@RO` 契约，且全覆盖 17 个需求与 8 个算子。
  ],
)
