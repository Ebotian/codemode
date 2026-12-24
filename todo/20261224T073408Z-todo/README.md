> **本版已由[全量跨 Agent 方案](../20261224T075507Z-todo/README.md)取代。** 此处保留单插件证据与复现夹具。

# cm 与 cm-pty 的模型行为优化方案

[完整 PDF](report-pre.pdf) · [一页摘要](spec/05-brief.typ) · [接口规则](spec/06-interface.typ) · [模型实验](spec/07-experiment.typ) · [证据复核](evidence/README.md) · [执行顺序](state/todo.typ)

本目录是独立的 PRE 方案。先以冻结的当前实现测量模型实际看到的内容，解决少行超限与执行状态不明，再以任务配对实验决定是否启用新策略。完整目标、四源证据、算法、目标双图和验收条款由 main.typ 组织。验证器命令是拟建接口，生产实现与模型试验尚未执行。

运行 `./check.sh pre` 重新检查和生成报告。实施阶段用 `./check.sh sync`，所有直接验证完成后用 `./check.sh post`，阶段标记一致。不得将 PRE 通过解释为目标程序已通过。
