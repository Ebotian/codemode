# 跨 Agent、跨模型的工具行为研究

[正式方案 PDF](report-sync.pdf) · [交互证据浏览](explorer.html) · [六条路线](spec/07-six.typ) · [执行任务](state/todo.typ) · [严格 PRE 结果](pre.json)

**第三次修订**　[本地 GPU 实测](live/README.md) · [运行汇总](live/runs/20261224T084649Z/summary.json) · [严格 SYNC 结果](sync.json)

PDF 第 28–29 页新增 W6800 真机对照。108 次主实验和 54 次换词消融中，单独检查了目标与动词。当前通过 R17 测量能力一项。其余 16 项待验证。

**第二次修订**　[相关工作与反例](related/README.md) · [研究如何改变六条路线](spec/09-related.typ) · [交叉覆盖](related/squares.csv) · [选择策略消融](related/ablation.csv) · [两种预览实现](related/preview.json)

新增 27 项来源与 3 项本机对照。PDF 第 16–21 页给出修订依据，第 24–27 页列出各项来源与对应要求。R02–R15 的验收版本已提升至 2。优先验证最终可见内容与同一任务的独立分叉，拒绝只凭训练零丢失替换既有视图。

本版取代同日 07:34 UTC 的插件中心方案。旧版的实测夹具、原始证据与单插件回归保留。旧版的成功率容忍线、平均改善阈值和部署顺序不再作为本版放行依据。新计划不改变已有生产行为。

## 如何读

- PDF 前 5 页是目标、全量数据与跨宿主对照。六个方向分别提供观测、反例、拟建操作和否决条件。后半是跨架构合同、试验设计、八个算子、双图、17 条要求与 13 项任务。
- explorer.html 无网络依赖。可输入 deepseek-v4.1-flash 比较相同标签的宿主，也可输入 claude-code 比较模型。选联合留出，检查新增和丢失。未观察到的分母显示为空。不同宿主标签和路由标签不代表不同独立产品或模型。
- 轨迹证据只存散列、分类与计数，不含会话正文或原始工具参数。模型标签包含路由名称，仍应按本机私有记录管理。
- 已运行本机模型的单步对照，尚未开展多宿主整程确认，没有修改生产插件。离线对照的明确决定是拒绝全局改用学习式视图。正式验证器是待实现接口。

## 复核

本目录使用 Python 3.14 标准库复算统计，Z3 检查抽象决策逻辑，Typst 0.15.1 负责结构门禁。以下命令不会修改共享轨迹库。

```sh
./recheck.sh
./check.sh pre
```

第一条从已封存的逐记录计数重新生成所有统计表，与存档逐字节比对，并复核原有反例、新的六种投影、交叉覆盖及来源索引。REJECT 是拒绝候选规则，脚本本身应退出 0。第二条只检查设计及生成带 PRE 标识的 PDF。开发中使用 ./check.sh sync，满足目标后再用 ./check.sh post。历史状态不回填。

## 重新从原始轨迹开始

在本机从计划目录运行以下命令。使用独立临时目录和私有索引副本。原始会话可能继续增长，新的记录数必须另立批次，旧版固定 2026-12-24 07:55 UTC 左右的观察面。确切索引身份与解析器版本见 [inventory.json](evidence/inventory.json)。活动索引已扩充 RSI 实验，旧版计数不应用于本版分母。

```bash
set -eu
umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
python -B study/snapshot.py "$work/raw"
python -B study/scan.py "$work/raw"
python -B study/freeze.py "$work/raw" "$work/new"
python -B study/report.py "$work/new" "$work/new"
python -B study/audit.py "$work/new"
python -B study/explore.py "$work/new" "$work/explorer.html"
```

audit.py 是本版的反例回归。新数据无损失时需重新立项审查，不能根据旧裁决自动晋级。临时目录退出即删除。精确复现本次汇总使用 recheck.sh。

## 数据字典与不足

- [units.jsonl.gz](evidence/units.jsonl.gz) 每个候选一行。unit 是索引 ID 的再散列。别名行只留引用及调用数。规范行按记录保留来源、层级、格式、声明宿主和分模型计数。未单列的非负计数为零，来源不能提供该字段时按不可观测处理。只有补齐全部原件才能重做正文分析，散列不等于原件备份。
- [全来源](evidence/source.csv)、[分层](evidence/tier.csv)、[宿主](evidence/harness.csv)、[模型](evidence/model.csv)、[交叉表](evidence/cell.csv)、[整组移除](evidence/sensitivity.csv)。members 是含该标签的成员次数，不能跨标签求唯一记录。records 仅供来源、宿主、分层及敏感性表。Units 后缀为发生过该行为的成员数。一个记录可拥有多个模型。未知模型可能在同一记录内发生切换，相关顺序只作为弱证据。
- 归一化复用本机 catalog.py 及 harbor_qwen.py。no_cm 按索引的 codemode 类别排除整条记录，包含 OpenCode 格式中映射为该类的 execute，不以字符串提及判断。记录 ID、文件散列、数据完整性、别名、总数和结果长度均检查。OpenCode 的数据由本机数据库读取，主文件散列不能冻结 WAL；对活跃源变化需新快照。摘要使用 ATIF 汇总而非伪造调用。在 summary、hooks、原生聊天和回放之间按 job/trial 保留关系，双 Agent 侧按回放轮次映射。第三方导出仍可能语义重叠。未配对结果不迁移给下一请求。无最终模型边界时不声称线上字节。
- [抽取定义](study/scan.py) 中 top 只取顶层，nested 完全分列。ordered 只检查上一结果位置早于下一调用位置且同记录同模型标签，不等价于因果。corrected 只查归一化状态。exitRecovered 只查另行识别的退出头。waitSame 是同名工具，不保证同作业。winShell 的标签仅为 common 的 worked 或 trial 层 reward=1。词法候选均不能据此执行。cold/unknown 的零信号行参与覆盖及静态成本检查。
- [投影实验](study/experiment.py) 的锚点只看下一次显式 grep 风格简单词，区分大小写的子串。某些引号、选项、非英文和脚本内搜索无法覆盖。诊断视图留 256 B 开头、最多 384 B 中段诊断、其余尾部。只比较净载荷，不保证语义完整或 UTF-8 边界，不直接投放。guardShorter 是仅折叠两端内部完全重复行的对照。linePotential 是乐观估算，未含碰撞转义。codecDelta 与 editSaved 是字节重建实验，未含引用生命周期及模型理解成本。不同方向的数字不可相加。
- [宿主留出](evidence/holdout_harness.csv)、[模型留出](evidence/holdout_model.csv) 与 [双轴留出](evidence/holdout_both.csv) 来自 [report.py](study/report.py) 的明确族映射。分箱为当前工具类、8 KiB 档和错误词有无。训练仅用标签计数，测试输入无未来文字。第一、第二组对标签，第三组只在可映射模型族且排除 RSI 派生回放和摘要的部分做联合留出。探索性实验不是独立验证，任务泄漏、架构别名和来源偏差尚待新数据排除。
- [抽象引理](evidence/dominance.smt2) 的预期序列为 sat / unsat / unsat / unsat / sat / unsat / sat。含未知前提、平均数误导与下游反弹的区分。它只检查有界维度裁决，不证明生产实现、抽样假设或真实模型收益。

## 外部依据

[工具接口实验](https://arxiv.org/abs/2405.15793)、[Toolformer](https://arxiv.org/abs/2302.04761) 与 [上下文管理对照](https://arxiv.org/abs/2508.21433) 分别支持动作与反馈联合设计、后续使用信号和简单消融基线。[Hoeffding 原文](https://userpages.cs.umbc.edu/lomonaco/f08/643/hwk643/Hoeffding.pdf) 的有界独立性前提必须单独验证。

[非幂等重试](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2) 只作类比。[JSON 编码](https://www.rfc-editor.org/rfc/rfc8259.html#section-8.1) 用于字节账本。[Pexpect](https://pexpect.readthedocs.io/en/stable/api/pexpect.html)、[selectors](https://docs.python.org/3/library/selectors.html)、[Pi 截断](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/src/core/tools/truncate.ts) 与 [Git diff](https://git-scm.com/docs/git-diff) 是工程对照。
