#let stats-data = json("../artifacts/proposal-stats.json")
#let code-data = json("../artifacts/proposal-code.json")
#let gpu12 = json("../artifacts/gpu-g1-g2/summary.json")
#let gpu3 = json("../artifacts/gpu-g3/summary.json")
#let gpu45 = json("../artifacts/gpu-g4-g5/summary.json")

= 逐章节独立审查与实测发现

本节基于 `artifacts/proposal-stats.json`、`artifacts/proposal-code.json`、`artifacts/gpu-*/summary.json` 以及 Z3/Lean4 证明结果，对 `20261224T075507Z-todo/report-sync.pdf` 第 1–15 章进行逐环节独立审计。

== Ch 1–15 逐章审查记分卡

#table(
  columns: (0.9fr, 1.5fr, 1.1fr, 2.5fr),
  inset: 4pt,
  stroke: 0.4pt + luma(195),
  fill: (x, y) => if y == 0 { rgb("#e4f0ee") } else if calc.odd(y) { luma(249) },
  table.header([*章节*], [*原方案内容*], [*审查结论*], [*实测与形式化发现*]),
  [Ch 1], [GOAL G-ALL 与四重严格正优化门], [需增补容忍界], [原门对随机保护端点 $Delta=0$ 要求 $U<=0$，必以概率 1 拒绝；须区分硬不变量、行为目标与非劣效端点。],
  [Ch 2], [5,637 规范记录与四格/敏感性表], [复核通过但存 AST 缺口], [`recheck.sh` 字节级通过；但 `scan.py` `STAGES` 正则对引号/heredoc 管道产生假阳性（2/2 陷阱样本误报）。],
  [Ch 3.1], [路线 01 受限纠正], [缺故障三联实测], [W6800 实测 G4 证明：遇到 `stale epoch` 冲突时模型仍输出 `RETRY`，必须由工具层硬阻断。],
  [Ch 3.2], [路线 02 后查反推投影], [拒绝对但切片有漏洞], [正确否决了 3 种丢失锚点的学习选择器；但 `experiment.py` 按字节 `b[:512]` 切片会破坏多字节 UTF-8。],
  [Ch 3.3], [路线 03 异步等待与写入凭据], [缺 7 状态 FSM 与 W3 实测], [W6800 实测 G4 证明：取消后兄弟任务场景模型会建议 `REPLAY`，必须由宿主取消屏障硬拦截。],
  [Ch 3.4], [路线 04 可逆字节编码], [120B 根因已定位], [实测 `src/pty/sanitize.ts:286` `truncateLinesBudget` 给定 `120 B` 预算实际输出 #raw(str(code-data.sanitize120B.actualBytes) + " B")（#code-data.sanitize120B.overflowFactor 倍超限）。],
  [Ch 3.5], [路线 05 只读操作组合], [缺非交换性与 epoch 锁], [Z3 证明 `slice(filter(x)) != filter(slice(x))`；W6800 实测发现无约束格式时模型输出带反引号 `` `REFETCH` ``。],
  [Ch 3.6], [路线 06 生成参数恢复], [缺作用域失效实测], [W6800 实测 G4 证明：即使显式标记 `expired=true`，模型仍会继续生成 `READ ref=s1`，必须执行前硬拒绝。],
  [Ch 4], [跨架构执行合同], [事件结构缺 TypeScript 签名], [定义了三态字段但缺可编译的 TS 类型契约、序列化格式及签名激活证书。],
  [Ch 5], [严格正优化统计判据], [发现致命数学与功效缺陷], [`bar(d)` 编译为 $|d|$（Lean4 + Typst `eval` 已证）；80% 功效需 #raw(str(stats-data.sampleSizeComparison.power80N)) 簇（原 `5673` 仅控半宽）。],
  [Ch 6], [文献对照与反事实设计], [假设受 KV 量化干扰], [6.9 假设克隆后完全确定性分叉，但 G1 实测 `cache_n=121` 可致首 token logit 翻转 `+1.4331` / `-0.5726`。],
  [Ch 7], [证据登记与 28 项来源], [复算通过，SMT 缺口], [`recheck.sh` 与 `preview.ts` 全匹配；`dominance.smt2` 漏判 $J_"behavior"$，允许纯存储压缩通过。],
  [Ch 8], [W6800 108+54 实测], [发现 5 项重大遗漏与盲区], [未报告冷热翻转；双 `system` + 裸 `tool` 模板；缺等长中性词、原生 `tools`、`enable_thinking` 与 `>=8 KiB` 长日志。],
  [Ch 9], [核心算子 A0–A7], [FV 未落地且 A1 标错], [A0,A2–A6 标 `formula: true` 但零 Z3/Lean 证明；A1 误标 `formula: false`；`dominance.smt2` 未绑定具体算子。],
  [Ch 10–15], [17 模块双图、R01–R17 与门禁], [发现 W405 悬崖与 Oracle 共享缺陷], [`autofix.ts` 与 `evaluate.ts` 均 494 行（距 W405 仅 6 行）；`verify` 依赖 `metric::dominates` 违反独立性。],
)

== 缺陷汇总表（AUD-01 .. AUD-10）

#let aud-rows = (
  ([AUD-01], [CRITICAL], [`spec/08-contract.typ:53`], [Typst `bar(d)` 编译为绝对值 `lr(|d|)`，使 $|d|+r < 0$ 永假。], [Typst eval + Lean4 `abs_hoeffding_never_negative` + Z3 Q4]),
  ([AUD-02], [CRITICAL], [`spec/08-contract.typ:42,53`], [随机保护端点 $Delta=0$ 必被 $U<=0$ 拒绝；80% 功效需 12,365 簇而非 5,673。], [Lean4 `tied_endpoint_fails_zero_gate` / `concrete_power80_witness` + `stats.ts`]),
  ([AUD-03], [CRITICAL], [`evidence/dominance.smt2:9`], [未区分 $J_"behavior"$ 与字节压缩；A0–A6 缺 FV 证明且 A1 误标 `formula: false`。], [Z3 `z3_dominance_audit.smt2` + `z3_operators_a0_a6.smt2` (14 unsat)]),
  ([AUD-04], [CRITICAL], [`live/runs/.../scored.json`], [W6800 `temp=0` 同 token 在 `cold` 与 `warm(cache_n=121)` 间发生双向 3/3 翻转。], [W6800 G1 `n_probs=10` 实测（`+1.4331` / `-0.5726` logit 边距变化）]),
  ([AUD-05], [HIGH], [`live/gpu.py:175-189 & cue.py`], [双 `system`+裸 `tool` 非法对话格式；缺等长中性词、原生 `tools`、`thinking` 与 `>=8KiB` 回放。], [W6800 G2a(37tok=6/6), G2b(clean delta=2/6), G2c(think=3/3), G3(18KiB)]),
  ([AUD-06], [HIGH], [`live/gpu.py:113 & summary.json`], [含 `time.sleep(1)` (E101)；缺 `id_task` 并发校验、MTP `draft_n` 及 VRAM/GTT 遥测。], [`gpu-client.ts` 无 sleep + `id_task` 连续性断言 + DRM 全量记录]),
  ([AUD-07], [HIGH], [`src/core/autofix/autofix.ts` 等], [`autofix.ts` 与 `evaluate.ts` 已达 494L（W405 上限 500）；`truncateLinesBudget` 120B->1616B。], [`proposal-code.json` 实测 + `COMMIT-03` 修复 + `COMMIT-08` 前置拆分]),
  ([AUD-08], [HIGH], [`spec/30-topology.typ:29-30`], [`verify` 依赖产物 `metric::dominates`，导致支配判据与实现共享缺陷。], [`COMMIT-02` 独立 `oracle.ts` 零产品导入重算并交叉核对]),
  ([AUD-09], [MEDIUM], [`study/scan.py & experiment.py`], [`experiment.py` 按字节切片破坏 UTF-8 且 `@repeat` 无转义；`STAGES` 正则误报引号/heredoc。], [`proposal-code.json` 实测 Shell AST vs 正则与 UTF-8/碰撞]),
  ([AUD-10], [MEDIUM], [Ch 3.3–3.6 & Ch 4], [缺 7 状态异步 FSM、字节填充可逆帧、作用域驱逐协议及签名激活证书与提交链。], [`spec/60-supplemented-spec.typ` & `chain/commit-chain.json`]),
)

#table(
  columns: (0.7fr, 0.75fr, 1.35fr, 2fr, 1.5fr),
  inset: 4pt,
  stroke: 0.4pt + luma(195),
  fill: (x, y) => if y == 0 { rgb("#DDEDEB") } else if calc.odd(y) { luma(249) },
  table.header([*ID*], [*级别*], [*原方案位置*], [*缺陷事实*], [*验证依据*]),
  ..aud-rows.flatten(),
)

== W6800 与 CPU(8082) 实测关键量化数据

=== G1：KV 缓存复现与首 Token 对数概率边距实测（W6800）
在完全相同的输入 token ID 与 `temperature=0, seed=317` 下，仅改变 `cache_n`（`0` vs `121`），W6800 共产生 #gpu12.g1.flipsCount 组确定性翻转（共 #gpu12.g1.totalRuns 次运行，每次均有 `computeDeltaNs > 0` 与连续 `id_task`）：
#table(
  columns: (0.75fr, 0.65fr, 1.4fr, 1.4fr, 1fr, 1fr),
  inset: 4pt,
  stroke: 0.4pt + luma(195),
  table.header([*Case*], [*Arm*], [*Cold 输出*], [*Warm (121) 输出*], [*Cold Δ(OPEN-NEW)*], [*Warm Δ(OPEN-NEW)*]),
  ..gpu12.g1.rows.filter(r => r.flipped).map(r => (
    r.case, r.arm, r.coldText, r.warmText, str(r.coldMargin.marginOpenMinusNew), str(r.warmMargin.marginOpenMinusNew)
  )).flatten(),
)

=== G2：等 Token 中性词、原生 `tools` Schema 与 `enable_thinking` 对照（W6800）
- *G2a 等长中性词（#gpu12.g2.qNewTokens vs #gpu12.g2.qNeutralTokens tokens）*：`cue_NEW` 仅 #gpu12.g2.g2aSummary.at(0).correct/6、`cue_ADD` #gpu12.g2.g2aSummary.at(1).correct/6，而等 token 数中性句 `neutral_matched` 达到 #gpu12.g2.g2aSummary.at(2).correct/6，`omit` 达到 #gpu12.g2.g2aSummary.at(3).correct/6。精确证明动词碰撞而非长度/位置变化导致错误。
- *G2b 原生 `tools` 调用（`/v1/chat/completions`）*：带 `NEW` 说明时 `raw=3/6, plus=6/6, delta=6/6`；而移除 `NEW` 说明（`clean_no_cue`）时 `delta` 骤降至 #gpu12.g2.g2bSummary.at(5).correct/6（模型因不知 `NEW` 语义而误调 `report_none`），且 `<tools>` 定义额外消耗约 193 个输入 token（`627` vs `434`）。
- *G2c `enable_thinking=true` 真实成本*：关闭思考时 `raw=0/3, delta=0/3`；开启思考后 `raw=2/3`（最高 `219` 字符思考、`1.28s`），`delta=3/3`（`65–283` 字符思考、`0.65–1.15s`）。

=== G3：18.3 KiB 真实尺度长日志与路线 01/03/05/06 + 跨模型实测（G4/G5）
#table(
  columns: (1.5fr, 0.8fr, 1.1fr, 2.2fr),
  inset: 4pt,
  stroke: 0.4pt + luma(195),
  table.header([*实测组*], [*通过率*], [*代表样本量/规模*], [*关键发现*]),
  ..gpu3.summaryByView.map(v => (
    "G3 · " + v.view,
    str(v.correct) + "/" + str(v.total),
    "18.3 KiB 原文",
    if v.view == "head_tail_1024B" { "middle 与 namesake 静默误报 NONE（未触发 READ）" } else if v.view == "head_tail_plus_delta" { "1.16 KiB 即保住 100%，prompt token 降 12.6 倍" } else { "约 7,348 prompt tokens，耗时 ~6.6s/请求" },
  )).flatten(),
  [G4 · W6800 路线 01/03/05/06], [#str(gpu45.g4.passed)/#str(gpu45.g4.total)], [10 项边界测试], [无工具硬阻断时模型在 `stale epoch` 仍输出 `RETRY`、在 `expired=true` 仍复用 `ref=s1`、在取消后仍输出 `REPLAY`。],
  [G5 · 跨模型 (W6800 vs CPU 0.6B)], [3/4 vs 0/4], [同提示双端实测], [`Qwen3-0.6B` 对 `cue_NEW`/`cue_ADD` 从 BEFORE 错抄路径，对 `omit` 输出 `NONE`，对 `route03` 输出 Markdown 列表。],
)
