#import "../lib/schema.typ": goal

= Goals & Objective Function

#goal(
  id: "GOAL-001",
  title: "证书门控、冷热缓存可审计与跨宿主保真的行为优化层",
  time-budget: "L0/L1/L2/L3 纯决策开销 p99 <= 2.0 ms; KV 等长前缀下长日志交互端到端延迟降低 >= 30% (18 KiB 场景 ~6.6s -> ~0.8s)",
  space-budget: "UTF-8 编码传输零预算溢出 (bytes_out <= B, zero split UTF-8/surrogate); 18 KiB 回执 <= 1.2 KiB; 控制区每窗口新增 <= 96 B",
  snr-runtime: "每簇双臂行为端点存在 U_{g,j} = overline(d)_{g,j} + r_{g,j} < 0 (alpha=0.05/K) 且随机受保护端点满足 <= tau_j; KV cache_n 严格对齐零未审计翻转",
  snr-static: "L0..L5 六层 17 模块严格无环双 DAG (Ce <= 3, cohesion >= 0.33, scatter <= 2, 每文件 <= 500 LOC), L4 零交叉导入, L5 oracle 零产品导入",
  tradeoffs: (
    "确定性与可逆性 vs. 极致压缩率: 采用带字节计数前缀的 @F 帧与 @@ 行首转义替代不可逆摘要",
    "端到端功耗/精度稳定性 vs. 启发式激进改写: 采用签名 ActivationCertificate + 逐字节 bypass 防止模型/KV 漂移污染",
    "工程安全余量 vs. 单文件紧凑: 494L 既有钩子模块 pre-split 至 <= 360L，避免触发 W405 500 行红线",
  ),
  body: [
    $min_(x in cal(X)) (T_"exec" (x), space S_"space" (x), space -"SNR"_"rt" (x), space -"SNR"_"st" (x))$ \
    从 `AUD-01..AUD-10`（见 `todo/20261224T091815Z-todo/spec/60-supplemented-spec.typ`）全部修正约束出发逆向重构本方案：
    所有统计上界使用 `overline(d)`（严禁 `bar(d)`），随机保护端点使用非劣效容忍界 $tau_j$，样本效能按 $n_"power80" = 12{,}365$ 校准，且全链路以 Z3/Lean4 与真实 W6800/CPU 实测双证闭环。
  ],
)
