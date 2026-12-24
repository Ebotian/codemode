= 补充技术规格与修复契约

本节给出对 `20261224T075507Z-todo` 缺口的完整工程与数学补充，作为下游 `COMMIT-00 .. COMMIT-09` 的实施基准。

== 统计学门禁与支配公式修正（修复 AUD-01 / AUD-02 / AUD-03）

=== 修正后的三类端点支配模型
将所有已注册的组合 $g in G_+$ 端点划分为三类，分别施以严格匹配的数据类型与不等式（所有差值以 `candidate - baseline` 越小越好统一记账；注意在 Typst 中样本均值统一写作 `overline(d)` $= overline(d)$，严禁使用渲染为 $|d|$ 的 `bar(d)`）：

1. *硬不变量集合 $J_"hard"$*（权限、写集、退出码、基线锚点不丢失 $S subset.eq T$、取消后无兄弟提交）：要求结构化证明或全量零例外，$forall j in J_"hard", Delta_(g,j) <= 0$（由前置 Z3/Lean4 证明或确定性断言保证）。
2. *行为改善目标集 $J_"behavior"$*（至少一项非存储、非压缩的行为代理或模型错误率严格改善）：使用样本均值 $overline(d)_(g,j)$ 与单侧 Bonferroni-Hoeffding 半径 $r_(g,j) = (u_j - l_j) sqrt(ln(K / alpha) / (2 n_g))$，要求：
   $ exists j in J_"behavior", quad U_(g,j) = overline(d)_(g,j) + r_(g,j) < 0 . $
3. *随机受保护端点集 $J_"prot"$*（如端到端任务通过率、尾延迟、总 token）：赋予事前冻结的非劣效容忍界 $tau_j >= 0$（无结构恒等证明时不得设 $tau_j = 0$，防止在 $Delta=0$ 的满分组上以概率 1 误拒），要求：
   $ forall j in J_"prot", quad U_(g,j) = overline(d)_(g,j) + r_(g,j) <= tau_j . $

=== 80% 功效精确样本量公式
对于宽度 $w = u - l$、期望改善 $delta > 0$、家族显著性 $alpha = 0.05$、目标功效 $1 - beta = 0.80$（即 $beta = 0.20$）及多重比较数 $K$，单侧 Hoeffding 检验保证功效所需的最小独立任务簇数为：
$ n_"power80" = ceil((w^2 (sqrt(ln(K / alpha)) + sqrt(ln(1 / beta)))^2) / (2 delta^2)) . $
以原方案示例 $w = 2, K = 60, delta = 0.05$ 代入：原方案 `5,673` 仅使半宽 $< 0.05$（功效不足 50%），真实 80% 功效需要 $n_"power80" = 12{,}365$ 个独立簇（已通过 Lean4 `concrete_power80_witness` 机器验证）。

== 核心可复用 TypeScript 接口与状态机契约（补充 AUD-10）

=== L0 基础契约（`src/interaction/base/{scope,ledger,metric}.ts`）
```ts
export type TriState<T> = { kind: "known"; value: T } | { kind: "unknown" } | { kind: "unavailable" };
export interface ScopeEpoch {
  readonly scopeId: string;
  readonly actor: string;
  readonly cwd: string;
  readonly epoch: number;
  readonly permissions: ReadonlySet<"read" | "write" | "exec">;
  readonly expiresAtUtc: string;
}
export interface ProjectionRecord {
  readonly eventId: string;
  readonly canonicalId: string;
  readonly rawBytes: number;
  readonly finalModelUtf8Bytes: number;
  readonly visibleAnchors: readonly string[];
  readonly epoch: number;
}
```

=== L1 7 状态异步等待与写入凭据 FSM（路线 03 · `src/interaction/ops/watch.ts`）
定义严格离散迁移图：
`IDLE -> WRITING_UNCONFIRMED -> RUNNING_CONFIRMED -> { NEED_INPUT, TERMINATED_OK, TERMINATED_ERR, STREAM_CLOSED }`。
- *不可重发铁律*：处于 `WRITING_UNCONFIRMED`（已写但无回执/断线）时，禁止一切写重试；仅允许无副作用只读状态查询（如 `job=4 write=unknown next=status`）。
- *并发取消屏障（W3）*：一旦触发 `cancel(batchId)`，记录取消栅栏序号并冻结全部同批兄弟句柄的提交权限，独立接收端确认取消后提交数 $= 0$。

=== L1 UTF-8 安全与字节填充可逆帧（路线 04 · `src/interaction/ops/codec.ts` & `sanitize.ts`）
修复 `src/pty/sanitize.ts:286` `truncateLinesBudget` 的 120 B 溢出漏洞（UTF-16 `.length` 误算、硬编码 `sum=80`、下界 `h+t>4`）：
- 全程以 `Buffer.byteLength(str, "utf8")` 计费，按 UTF-8 码点边界回退（禁止切分 `0x80..0xBF` 续字节及 UTF-16 高代理 `0xD800..0xDBFF`）。
- 可逆帧头采用显式字节长度前缀：`@F <headBytes> <tailBytes> <escapeVersion>\n`，正文内任何行首 `@` 强制字节填充转义（`@@`），确保零哨兵碰撞；当 `budgetB < minHeaderBytes + essentialFactsBytes` 时立即回退原路径或标记 `READ` 定位。

=== L1/L3 只读组合、作用域恢复与签名激活证书（路线 05 / 06 / 发布）
- *快照钉扎组合（A5）*：仅允许不可变快照在 `execEpoch === snapshot.epoch` 且无未消费写入冲突时执行字面 `filter -> slice`（禁止重排顺序）。
- *唯一绑定与过期驱逐（A6）*：仅当 `candidates.length === 1 && scopeMatches && !compacted` 时展开短引用；显式参数永远覆盖继承值。
- *签名激活证书（L3 `switch.ts`）*：运行时放行须持有绑定 `(hostVersion, modelId, quant, templateSha256, kvCacheType, probeRev)` 的静态只读证书，任一字段漂移立即清零并逐字节旁路回原路径。

== 受控 GPU 与跨宿主实测协议（修复 AUD-04 / AUD-05 / AUD-06）

1. *KV 缓存与 Logit 边距硬约束*：配对臂必须具有完全相等的 `cache_n`；每次确定性诊断调用必须记录 `n_probs >= 5` 首 token 对数概率边距及 `id_task_after - id_task_before`，防止 `Q8_0` KV 量化与外部槽位并发污染对照。
2. *规范化模板与变量隔离*：必须使用符合 Jinja 契约的单一 `system` + `tool_calls`/`tool_call_id` 序列（禁止双 `system` 与裸 `tool` 消息）；任何词汇对照必须保持等 token 长度并设中性同长控制臂；同时单列 `enable_thinking: true/false` 的推理字符与端到端延迟。
3. *长尺度与双端基础设施*：确认测试必须包含 `>= 8 KiB` 真实日志与两轮真实 `READ` 取回闭环，并采集 `drm-engine-compute`、`drm-memory-vram`、`drm-memory-gtt` 与 `draft_n` / `draft_n_accepted`；严禁使用 `time.sleep` / `Bun.sleep`（遵守 `E101`）。

== `codemode` 仓库落地约束与 `W405` 预拆分（修复 AUD-07 / AUD-08）

- *独立 L5 Oracle*：`scripts/verify/interaction/oracle.ts` 零导入 `src/interaction/**`，独立重算分割计数、Shell AST（`src/frontends/shell/parser.ts`）及支配不等式。
- *`W405` 500 行预拆分*：`src/core/autofix/autofix.ts`（494L）与 `src/cli/hooks/pi/evaluate.ts`（494L）均距 500 行上限仅余 6 行，必须在接入 `L4` 适配器前先拆出 `autofix-patches.ts` 与 `evaluate-codemode.ts`（`COMMIT-08`）。
- *`@RO` 保护边界*：所有新测试置于 `tests/interaction/*.test.ts`（`@RW`），绝不触碰 `test/**/*.test.ts`、`package.json`、`tsconfig.json` 或 `.tddmc/**`。
