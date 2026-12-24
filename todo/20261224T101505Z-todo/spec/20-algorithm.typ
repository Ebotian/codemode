#import "../lib/schema.typ": algo

= Target Algorithmic Specification (Backward-Reconstructed from Fixed Semantics)

#algo(
  id: "A0",
  name: "因果账本与三态作用域绑定",
  domain: "causal-ledger-and-scope",
  formula: true,
  complexity: (time: "O(V + E) topological", space: "O(activeIDs + epochs)"),
  error-bound: "分区计数零误差 N_raw = N_canonical + N_alias；未知态显式三态不插补 0",
  priors: (
    parallel: (mode: "adopted", spec: "不同 source 与并发 session 分片并行记账与核验。", justification: ""),
    probabilistic: (mode: "deviated", spec: "确定性规范 ID 与单向 epoch 配对。", basis: "invariant", evidence: ("EV-CODE-01", "EV-PAPER-02"), justification: "概率匹配会混并同文异义事件并破坏跨 actor/cwd 作用域隔离边界。"),
    rolling: (mode: "adopted", spec: "增量登记 EventLedger，旧代际快照只读冻结并在压缩后驱逐。", justification: ""),
    continuous: (mode: "deviated", spec: "离散三态 TriState<T> (known | unknown | unavailable) 与单调整数 epoch。", basis: "invariant", evidence: ("EV-PAPER-02",), justification: "权限、作用域代际与生命周期有效性属于不可插值的离散状态边界。"),
  ),
  evidence: ("EV-CODE-01", "EV-PAPER-02"),
  body: [事件仅计入账本一次；`ScopeEpoch` 校验 `(scopeId, actor, cwd, epoch, permissions, expiresAtUtc)` 与显式三态字段。],
)

#algo(
  id: "A1",
  name: "受限幂等只读纠偏",
  domain: "route-01-bounded-repair",
  formula: true,
  complexity: (time: "O(1) table lookup + single AST check", space: "O(tree)"),
  error-bound: "单步最多一次归一，保留原 veto 集且 zero write-redirection",
  priors: (
    parallel: (mode: "adopted", spec: "静态规则表与环境变量前置检查无依赖并行校验。", justification: ""),
    probabilistic: (mode: "deviated", spec: "精确只读别名等价见证，拒绝概率猜测参数。", basis: "invariant", evidence: ("EV-CODE-02", "EV-PROBE-01"), justification: "G4 实测证明模型及启发式猜测会触发越权或语义漂移，等价见证必须精确可证。"),
    rolling: (mode: "adopted", spec: "宿主能力或工作目录变更即失配重载，单次调用瞬时失效即旁路。", justification: ""),
    continuous: (mode: "deviated", spec: "离散授权等价类匹配，未命中则逐字旁路。", basis: "invariant", evidence: ("EV-CODE-02",), justification: "参数权限边界与输入类型不存在连续半允许状态，必须严格二分放行或拒绝。"),
  ),
  evidence: ("EV-CODE-02", "EV-PROBE-01"),
  body: [如仅在只读查看中规范化整数 `lines: N -> "1-N"` 与冻结只读别名，任何写路径、歧义或 veto 直接原路退回。],
)

#algo(
  id: "A2",
  name: "单调保护性证据聚焦",
  domain: "route-02-protective-focus",
  formula: true,
  complexity: (time: "O(L) line pass", space: "O(B)"),
  error-bound: "基线关键锚点集合满足 S subset.eq T（丢失 0）；增量仅占 freedBytes <= B",
  priors: (
    parallel: (mode: "adopted", spec: "行首/行尾锚点抽取与连续重复行折叠按块独立扫描。", justification: ""),
    probabilistic: (mode: "deviated", spec: "保护集 S 与释放预算内中段错误/FAIL 锚点确定性保留。", basis: "probe", evidence: ("EV-PROBE-02",), justification: "G3 与既往消融显示三种无护栏学习投影均会丢失中段错误与同名文件锚点。"),
    rolling: (mode: "adopted", spec: "按流增量检测连续重复并计算精确可复用字节 freedBytes。", justification: ""),
    continuous: (mode: "adopted", spec: "按剩余 freedBytes 连续回填最高优先级诊断行直至字节上限。", justification: ""),
  ),
  evidence: ("EV-PROBE-02", "EV-OSS-01"),
  body: [仅将连续重复折叠释放的 `freedBytes` 用于增补中段高价值诊断片段，严禁删除基线锚点 $S$。],
)

#algo(
  id: "A3",
  name: "七状态异步等待与取消栅栏",
  domain: "route-03-async-watch-fsm",
  formula: true,
  complexity: (time: "O(1) per transition", space: "O(activeJobs + barriers)"),
  error-bound: "WRITING_UNCONFIRMED 重试 0；CancelBarrier 激活后兄弟提交数 === 0",
  priors: (
    parallel: (mode: "adopted", spec: "独立并发句柄各自独立推进状态机，无全局完成屏障饥饿。", justification: ""),
    probabilistic: (mode: "deviated", spec: "凭提交回执与显式事件驱动迁移，禁止时间估计猜测完成。", basis: "invariant", evidence: ("EV-PAPER-02", "EV-PROBE-01"), justification: "静默或超时不等于进程退出或写入已被消费，概率推断会造成非幂等重放。"),
    rolling: (mode: "adopted", spec: "维护单调 eventSeq 游标与渐进状态迁移 $s_(t+1) = delta(s_t, e)$。", justification: ""),
    continuous: (mode: "deviated", spec: "严格 7 离散状态 FSM 与显式取消代际号栅栏。", basis: "invariant", evidence: ("EV-PAPER-02", "EV-OSS-01"), justification: "协议控制流须杜绝 WRITING_UNCONFIRMED 状态重写及取消后的幽灵兄弟提交。"),
  ),
  evidence: ("EV-PAPER-02", "EV-PROBE-01", "EV-OSS-01"),
  body: [7 状态：`IDLE -> WRITING_UNCONFIRMED -> RUNNING_CONFIRMED -> { NEED_INPUT, TERMINATED_OK, TERMINATED_ERR, STREAM_CLOSED }`。],
)

#algo(
  id: "A4",
  name: "UTF-8 安全可逆字节帧编码",
  domain: "route-04-reversible-codec",
  formula: true,
  complexity: (time: "O(bytes)", space: "O(B)"),
  error-bound: "decode(encode(x)) == x，UTF-8 输出严格 <= B，zero surrogate/UTF-8 split",
  priors: (
    parallel: (mode: "adopted", spec: "独立响应片段及前后缀公共长度扫描相互独立执行。", justification: ""),
    probabilistic: (mode: "deviated", spec: "精确字节账本与可逆 `@F <head> <tail> <ver>` 帧头及 `@@` 字节填充。", basis: "invariant", evidence: ("EV-CODE-01", "EV-OSS-01"), justification: "修复 AUD-07 120B->1616B 溢出及 UTF-8 截断损毁要求精确解码恒等与 zero collision。"),
    rolling: (mode: "adopted", spec: "流式计算 `utf8ByteLength` 并按码点边界逐步回退至 `<= maxBytes`。", justification: ""),
    continuous: (mode: "adopted", spec: "头尾预算在 `budgetB >= minHeaderBytes` 下随剩余空间连续按字节伸缩分配。", justification: ""),
  ),
  evidence: ("EV-CODE-01", "EV-OSS-01"),
  body: [若预算不足以容纳最小 `@F` 帧与必须保留的核心事实，立即退回安全锚点/提示模式，绝不超预算输出。],
)

#algo(
  id: "A5",
  name: "快照钉扎只读组合",
  domain: "route-05-snapshot-compose",
  formula: true,
  complexity: (time: "O(snapshotLines)", space: "O(matchedLines)"),
  error-bound: "严格保持 filter -> slice 顺序与退出语意一致；epoch 漂移零执行",
  priors: (
    parallel: (mode: "adopted", spec: "多组无写冲突快照的只读投影核对可并行检验。", justification: ""),
    probabilistic: (mode: "deviated", spec: "仅对字面匹配 + 行切片做确定性代数融合，拒绝推测语义重写。", basis: "invariant", evidence: ("EV-PROBE-01",), justification: "非交换操作顺序（先 slice 后 filter 与先 filter 后 slice）与活跃写入极易导致静默语义背离。"),
    rolling: (mode: "adopted", spec: "绑定 snapshotEpoch；一旦写事件递增 epoch 或流仍活跃即自动撤销融合。", justification: ""),
    continuous: (mode: "deviated", spec: "严格离散组合边界与顺序代数校验。", basis: "invariant", evidence: ("EV-PROBE-01",), justification: "只读代数融合仅在完整不可变快照且字面过滤前置的离散条件全满足时合法。"),
  ),
  evidence: ("EV-PROBE-01",),
  body: [验证 `execEpoch == snapshot.epoch && !writeConflict && !liveStream`，顺序执行 `slice(literalFilter(lines))`。],
)

#algo(
  id: "A6",
  name: "唯一绑定作用域参数恢复",
  domain: "route-06-scoped-args",
  formula: true,
  complexity: (time: "O(candidates)", space: "O(scopeBindings)"),
  error-bound: "仅 |candidates| == 1 时展开；显式参数 100% 优先；过期/跨区零命中",
  priors: (
    parallel: (mode: "adopted", spec: "候选集合中各绑定的 actor/cwd/epoch 谓词独立并查。", justification: ""),
    probabilistic: (mode: "deviated", spec: "严格单义集合匹配（|C| == 1）与显式覆盖优先，禁用模糊相似检索。", basis: "probe", evidence: ("EV-PROBE-01",), justification: "G4/G5 证实模糊或模型侧推断会在压实过期与跨作用域场景下产生高风险误绑。"),
    rolling: (mode: "adopted", spec: "随 compaction/epoch 推进即时驱逐失效绑定。", justification: ""),
    continuous: (mode: "deviated", spec: "离散集合基数判定 |C| == 1 与布尔作用域合取检验。", basis: "invariant", evidence: ("EV-PROBE-01", "EV-PAPER-02"), justification: "参数恢复不存在部分匹配，任何 >1 或 0 候选必须 fail-closed 要求完整显式输入。"),
  ),
  evidence: ("EV-PROBE-01", "EV-PAPER-02"),
  body: [检验 `candidates.length == 1 && !compacted && sameEpoch`，且模型显式给定字段永远覆盖历史绑定。],
)

#algo(
  id: "A7",
  name: "证书门控的三类支配判定与旁路",
  domain: "release-dominance-gate",
  formula: true,
  complexity: (time: "O(groups * metrics)", space: "O(groups * metrics)"),
  error-bound: "overline(d) 三类同时界 alpha=0.05/K，n_power80=12365；凭证任一字段漂移即 0 B 旁路",
  priors: (
    parallel: (mode: "adopted", spec: "各分组端点统计界与 SHA-256 证书验签独立并行评估。", justification: ""),
    probabilistic: (mode: "adopted", spec: "采用单侧 Bonferroni-Hoeffding 同时上界 U = overline(d) + r 与 tau_j 非劣效界判定随机端点。", justification: ""),
    rolling: (mode: "adopted", spec: "运行时持续校验证书绑定 6 元组并在任一偏移时即时重置失效并旁路。", justification: ""),
    continuous: (mode: "deviated", spec: "签名证书 ActivationCertificate 二元开关（激活或逐字节旁路）。", basis: "invariant", evidence: ("EV-PAPER-01", "EV-PROBE-01"), justification: "G1 冷热 KV 翻转表明底层环境切换无法平滑插值，必须离散验签并即时全量旁路退回。"),
  ),
  evidence: ("EV-PAPER-01", "EV-PROBE-01"),
  body: [强制检验非空 $J_"behavior"$（$exists j in J_"behavior", overline(d) + r < 0$）、全量 $J_"hard" <= 0$ 与 $J_"prot" <= tau_j$；任何漂移立即退回 `bypass`（deltaBytes = 0）。],
)
