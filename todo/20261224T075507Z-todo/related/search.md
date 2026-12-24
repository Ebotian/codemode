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
