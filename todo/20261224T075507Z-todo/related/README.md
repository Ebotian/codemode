# 相关工作与本机反证

2026-12-24 修订。先读[六页综合分析](../spec/09-related.typ)或[正式 PDF 第 16–21 页](../report-pre.pdf#page=16)。本文按研究问题给出来源、可借鉴的结果、迁移限制及具体测试。采用短题名，编号与正式证据表一致。

## 检索与取舍

对 arXiv、ACL Anthology、PMLR 的原始研究，工程团队文章、开源仓库与本机已安装实现做定向检索。下表整理了可重新搜索的英文关键词。先问能否对同一意图改变一个因素，再找改变方向相反、无效或有附加前提的结果。既有 SWE-agent、Toolformer、观察遮蔽、RFC、Pexpect、Pi 和 Git 的来源保留在[上级索引](../README.md#外部依据)。

| 研究问题 | 复查关键词 | 要排除的误判 |
|---|---|---|
| 宿主与模型 | coding agent harness effects model-specific leaderboard complete square context pressure | 把宿主差异归到模型或插件 |
| 故障反馈 | stateful tool benchmark insufficient information silent failures fault injection | 只看重试成功，无视正常误干预 |
| 后查与定位 | biased feedback propensity position tool-output pruning verbatim context | 看过以后搜索就等于之前应当保留 |
| 等待与提交 | asynchronous function calling speculative cancellation sibling effects pause | 仅统计等待轮数 |
| 字节流与取回 | token optimized notation tool output preview truncation recall tee | 认为截断函数预算等于上行成本 |
| 工作流 | trajectory workflow memory executable actions parallel function calling | 把经常发生当成能够合并 |
| 参数 | slot parallel decoding multi-turn function calling format errors | 把服务端加速当成生成量减少 |
| 确认 | safe policy improvement baseline bootstrapping pass^k counterfactual rollout replay | 用训练零丢失或静态回放认证未见任务 |

采纳条件为能导出具体对照、可审查前提或失败模式。仅报告排行榜分数、营销节省率或转述他人成绩的条目不作为判据。表中标为 arXiv 的记录按预印本版本使用，不推断同行评议状态。标明摘要的条目只用作实验设计线索。工程材料不提供随机因果证据，浮动分支未锁定，正式比较前需记录版本。本轮没有穷尽数据库或逐篇复现实验。

## 三项可复核结果

- [D8 同源四格](squares.csv) 统计每种信号下达到门槛的格数、至少参加一组四格的格数与四格总数。只输出有合格格子的行。原始[来源与标签组合](../evidence/cell.csv)保留空信号。任务、路由与版本尚未匹配。
- [D9 六种视图](ablation.csv) 和 [126 行分组明细](cells.csv) 共用 [族映射](../study/families.py)。changed 为选择非首尾策略的锚点数。positive、negative 按格内净变化，any_loss 按是否丢过任一命中。macro_pp 按 21 格等权。严禁从这些代理推断任务成功率。
- [D10 两套预览函数](preview.json) 的 rawB、previewB、stringJsonB 依次表示原文、预览和预览的 JSON 字符串字节，wrapperB 只在取到宿主函数包装时填写。first 和 last 表示预览出现了首尾哨兵。Qwen Code 基于本机 37f8e851c79abba09c7f8b362f08a49ade21ad01，Pi 基于 1.10.0 编译产物。[复跑脚本](../study/preview.ts)锁定文件散列，使用真实临时目录。只覆盖函数层。

从方案目录执行下列命令。第一条离线复算前两项，校验第三项已存结果、需求引用和本文导出。后两条在本机有匹配依赖时实际复跑预览。Bun 需要能解析仓库中的 TypeScript。

```sh
./recheck.sh
set -o pipefail
bun study/preview.ts | cmp - related/preview.json
```

编辑 [检索说明](search.md) 或 [逐项证据](works.psv) 后，以 `python -B study/references.py > related/README.md` 更新此索引。正文中的证据卡直接读取同一数据。

## 跨宿主与模型

### H1 · [HarnessTax](https://arxiv.org/abs/2612.05657)

arXiv 2026 §9.3　·　R02 R11

八个模型、三类生产宿主、四项评测中，未用工具定义和重复传入上下文也产生成本。 价格、缓存和产品默认值依赖版本。

**本方案采用的测试**　固定模型逐项移除可选说明，用完全不调用工具的任务测静态增量。


### H2 · [Same Model, Different Harness](https://arxiv.org/abs/2608.26218)

arXiv 2026 摘要　·　R12 R14

同模型下，一组上下文与进度干预在紧窗口和宽窗口的效果有差异。 捆绑改动无法归因于单个截断器。

**本方案采用的测试**　固定任务交叉窗口压力，分拆历史遮蔽与进度通知。


### H3 · [Beyond the Model](https://arxiv.org/abs/2609.32459)

arXiv 2026 摘要　·　R11 R12

仓库生成实验中，压缩与通用子代理也可能损害表现。 仓库生成和局部修补的证据需求不同。

**本方案采用的测试**　父子分工与压缩分别开关，检查子结果被消费后是否仍要补读。


### H4 · [Can Coding-Agent Leaderboards Tell Whether a Harness Advantage Is Model-Specific?](https://arxiv.org/html/2612.00693v1)

arXiv 2026 v1 四格定义　·　R03 R12 R14

比较宿主优势是否随模型改变，需要可比的两宿主、两模型四格。 填满标签仍可能存在任务、配置或版本混杂。

**本方案采用的测试**　先枚举同源四格，再在相同任务上对四格分别配对。

## 纠正和故障反馈

### F1 · [ToolSandbox](https://arxiv.org/abs/2408.04682)

arXiv 2024 摘要　·　R04 R09

状态依赖与缺信息会改变下一步可用操作，可用中间里程碑判定进展。 相同参数在不同状态可能对应不同意图。

**本方案采用的测试**　克隆前序状态，仅改一个依赖，验证别名修复能拒绝无效分支。


### F2 · [Beyond Function Calling · ToolBench-X](https://arxiv.org/abs/2606.25819)

arXiv 2026 摘要　·　R04 R11

把规格、调用、执行、输出和信息源冲突分开注入。 可恢复故障不能覆盖不可判定目标。

**本方案采用的测试**　每类保留正常、可恢复、必须停止三份夹具。


### F3 · [Loud Failures, Quiet Failures](https://arxiv.org/html/2610.10062v1)

arXiv 2026 v1 故障条件表　·　R04 R11

显式失败与貌似合理的错误返回对故障发现提出不同要求。 察觉异常、发起重试、恢复成功须分别判断。

**本方案采用的测试**　固定真实状态，注入旧成功回执、错对象和真实空成功，比较误报与恢复。

## 查询、曝光和选择

### Q1 · [Unbiased Learning-to-Rank with Biased Feedback](https://arxiv.org/abs/1608.04468)

arXiv 2016 摘要　·　R02 R05

点击标签受展示位置影响，逆倾向方法依赖可估计的展示过程。 后查可能是核实或目标变化，历史库缺已知展示概率。

**本方案采用的测试**　禁止用历史频率伪造倾向。受控随机换位与无关目标对照另采。


### Q2 · [Squeez](https://arxiv.org/html/2604.04979v1)

arXiv 2026 v1 任务与评测　·　R05

用当前任务焦点挑选小段逐字证据，分开度量保留和开销。 含合成测试的片段指标不能保证整项任务无损。

**本方案采用的测试**　以当前显式查询定位，和诊断词及首尾等预算对照，加入目标切换。


### Q3 · [Lost in the Middle](https://aclanthology.org/2024.tacl-1.9/)

TACL 2024　·　R05 R08

长上下文问答与检索中，相关信息的位置会影响使用。 不能据此重排有时序的终端日志。

**本方案采用的测试**　仅移动互相独立的同长证据块，测首中尾正确选取率。


### Q4 · [SWE-Pruner Pro](https://arxiv.org/abs/2607.18213)

arXiv 2026 摘要　·　R05 R12

利用模型内部表示判断代码上下文的相关性。 封闭接口通常不暴露这类状态，难作跨模型前提。

**本方案采用的测试**　只作能力上限参照，禁用内部张量后复测主路径。

## 等待与取消

### W1 · [AsyncTool](https://arxiv.org/abs/2605.27995)

arXiv 2026 摘要　·　R06

多任务延迟返回下，等待和先处理其他任务都是可观测决策。 模拟延迟无法代替真实终端和取消竞态。

**本方案采用的测试**　在真实慢任务旁放一个独立可读任务，分别记录进展和饥饿。


### W2 · [Building Interactive Real-Time Agents with Asynchronous I/O and Speculative Tool Calling](https://arxiv.org/abs/2605.13360)

arXiv 2026 摘要　·　R06 R13

云端实验报告提速同时伴有准确率损失。 允许质量交换的目标和这里的约束不同。

**本方案采用的测试**　只比较已授权的等待与并行读取，禁止猜测执行，用速度改善且正确率下降作负控。


### W3 · [Stop Means Stop](https://arxiv.org/abs/2607.14166)

arXiv 2026 摘要　·　R07 R15

框架报告暂停时，其他并行分支仍可能产生效果。 需要覆盖所有可提交路径，单看暂停事件不足。

**本方案采用的测试**　用独立接收端记录取消前后提交，覆盖同批兄弟任务和迟到回执。

## 预览和取回

### B1 · [RTK core](https://github.com/rtk-ai/rtk/blob/develop/src/core/README.md)

工程文档 develop 浮动　·　R08 R15

提供过滤、输出取回与统计设施。 缓存命中和估算 token 无法证明模型已见关键内容。

**本方案采用的测试**　以轮换、禁存和错误取回为反例，按最终投影重计。


### B2 · [Qwen Code · truncateAndSaveToFile](file:///home/ebt/qwen-code/packages/core/src/tools/truncation.ts)

本机源码 37f8e85 行72–235　·　R02 R08

按行与 JS 字符预算构造预览，截断时可将全文保存供取回。 调用点、包装和外部截断仍可改变可见内容。

**本方案采用的测试**　同一长单行分别放置开头与结尾哨兵，校验落盘和最终显示差异。

## 组合与轨迹复用

### C6 · [CodeAct](https://arxiv.org/abs/2402.01030)

arXiv 2024 摘要　·　R09 R10

以可执行代码表达一组操作，并通过执行结果继续交互。 解释器、权限与模型编程能力有成本。

**本方案采用的测试**　同意图比较原生逐步、已有脚本和工具内纯组合，计入生成与失败恢复。


### C7 · [An LLM Compiler for Parallel Function Calling](https://arxiv.org/abs/2312.04511)

arXiv 2023 摘要　·　R07 R09

显式依赖图使独立操作可以并发调度。 参数没有引用关系仍可能共享状态。

**本方案采用的测试**　同对象别名、隐藏工作目录和中途版本变化都应阻止合并。


### C8 · [Agent Workflow Memory](https://arxiv.org/abs/2409.07429)

arXiv 2024 摘要　·　R03 R09

从历史任务抽象可重复使用的网页工作流。 经常出现的步骤并不保证语义等价。

**本方案采用的测试**　提名时对比最近轨迹和抽象模板，候选执行仍需对象与效果证明。


### C9 · [From Trajectories to Workflows](https://aclanthology.org/2026.realm-1.78/)

REALM 2026　·　R03 R09

把重复经历整理为有限的工作流，在两个交互环境比较任务成功与记忆成本。 模拟环境缺少真实文件变更和权限切换。

**本方案采用的测试**　对成功及失败前缀做成对挖掘，按模板整组留出，禁止自动复演。


### C10 · [Code execution with MCP for efficient agents](https://www.anthropic.com/engineering/code-execution-with-mcp)

Anthropic 工程文章 2025　·　R09 R11

在执行层筛选中间数据，按需发现工具。 示例依赖执行环境，发现步骤本身也会产生调用。

**本方案采用的测试**　测零调用、首次发现、重复使用和筛选错误四类成本，不引入强制协议。

## 双向格式及生成

### G1 · [Notation Matters](https://arxiv.org/html/2605.29676v1)

arXiv 2026 v1 并行与多轮结果　·　R08 R10 R14

输入压缩与输出改写可有不同结果，格式错误会在并行和多轮交互中放大。 特定格式和开放模型上的数值无法迁移到全部 tokenizer。

**本方案采用的测试**　拆成只改输入、只改生成、都改和都不改，追踪首个解析错误后的整链。


### G2 · [SchemaFill](https://arxiv.org/abs/2610.07086)

arXiv 2026 摘要　·　R10

在解码端利用参数槽位并行生成和验证。 服务器加速不能折算成模型少生成的参数。

**本方案采用的测试**　分别测解码时间、原始输出 token、参数字节与恢复结果。


### G3 · [Berkeley Function Calling Leaderboard](https://proceedings.mlr.press/v267/patil25a.html)

ICML 2025　·　R04 R10

将函数调用评测扩展到多轮环境和多种调用模式。 仅解析成功不能保证最终操作正确。

**本方案采用的测试**　并行交换顺序、工具无关、缺参和同名参数错绑均须验证最终状态。

## 回退和因果验证

### V1 · [Safe Policy Improvement with Baseline Bootstrapping](https://proceedings.mlr.press/v97/laroche19a)

ICML 2019　·　R05 R13 R15

离线策略改进对缺乏支持的状态动作保留基线约束。 这里没有论文所需的决策过程假设与保证。

**本方案采用的测试**　比较稀疏回退和训练零丢失回退，用新组反例检验两者。


### V2 · [τ-bench](https://arxiv.org/abs/2406.12045)

arXiv 2024 摘要　·　R13 R14

按任务终态与多次运行的一致成功衡量可靠性。 终态相同仍可能经历重复写入，多次种子也有相关性。

**本方案采用的测试**　记录三次全成功、首个有效动作、完整提交史与终态，按任务簇聚合。


### V3 · [Counterfactual Rollout Replay](https://arxiv.org/abs/2609.33875)

arXiv 2026 摘要　·　R03 R14

恢复可分叉的执行环境，对替代动作继续运行，比较后续结果。 训练期方法依赖真实可恢复状态，日志本身无法提供。

**本方案采用的测试**　只在隔离副本替换一个观察并各自续跑，禁止复制未来调用作因果结论。

