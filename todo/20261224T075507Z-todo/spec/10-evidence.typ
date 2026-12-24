#import "../lib/schema.typ": evidence
= 证据登记
#let ev(id,kind,source,summary)=evidence(id:id,kind:kind,source:source,summary:summary,goals:("G-ALL",))
#ev("C1","code","src/corpus/types.ts:1–25 · src/corpus/replay.ts:7–35,55–67","原回放入口只接受 shell 与 codemode 文本，侧重阻断率与耗时。保留为旧工具适配器。新研究入口需要任意操作、结果、角色和可见边界。")
#ev("C2","code","src/core/autofix/autofix.ts:18–42,199,378 · src/cli/hooks/pi/evaluate.ts:197–291","已存在有限改写和否决机制。跨宿主只迁移等价条件及验证器，不能把现有某个诊断号当作普遍需求。")
#ev("C3","code","src/pty/session/io.ts:174–196 · src/pty/session/helpers.ts:101–170 · src/pty/rpc/client.ts:130–187","批次、结束、正则回退和连接异常有不同语义。新合同独立记录写入、匹配与终止。")
#ev("C4","code","src/pty/sanitize.ts:286–338 · src/pty/tui-diff.ts:106–154 · integrations/pi/codemode/src/pty/tool.ts:32–46","渲染器与真正的模型投影之间仍有宿主封装。少行重叠作为跨适配器回归夹具。")
#ev("C5","code","~/Documents/traces/local/catalog.py:134–337,388–471,473–774 · harbor_qwen.py","复用实际解析器关联调用与结果，独立计入摘要和试次。输入输出的不同采集层有不同精度。版本固定到 inventory.json。")
#ev("D0","probe","study/snapshot.py → scan.py → freeze.py · evidence/inventory.json","全量重读 5,662 条，核对哈希、顶层与嵌套计数、未配对结果、坏行和别名。规范记录 5,637 条，顶层 516,352 次。")
#ev("D1","probe","evidence/findings.json · corrected / shared / oneWord","5,263 组状态链只得到 267 个带未变非空字段的单字段候选。不能据此宣告意图等价。")
#ev("D2","probe","study/experiment.py · evidence/holdout_both.csv","3,569 个交叉留出搜索目标，8 个新增、10 个丢失。拒绝无条件学习式替换。")
#ev("D3","probe","evidence/harness.csv · quietPairs / waitSame","101 对明确静默轮询与 266 对同名等待同文回执，采集协议不同，按动作类型复核。")
#ev("D4","probe","evidence/sensitivity.csv · codecDelta / linePotential","不同宿主的输出重复度差异很大。去除 gemini 标签导致估计连续行节省量从 64.85 降到 2.40 MB。")
#pagebreak(weak:true)
#ev("D5","probe","evidence/source.csv · winPipes / simpleWin / okPipes","成功层 32,716 次管道词法命中，窄规则仅 6,099 次。先做已返回快照的可证明字面组合。")
#ev("D6","probe","evidence/cell.csv · pathRepeat / adjPath / editSaved","相邻有序复用 11,765 项。变更输入差分能缩短 153,011 个候选，但完整协议、选择和补读成本尚未实测。")
#ev("D7","probe","evidence/dominance.smt2 · ./recheck.sh","三维成本与两个分组的抽象准入引理，含平均数误导与组合反弹的可满足反例。不能代替实际程序或统计证明。")
#ev("P1","paper","Yang et al. 2024 · SWE-agent · arxiv.org/abs/2405.15793","接口同时含模型可采取的动作与得到的反馈。按任务做分项消融，不能外推论文结果。")
#ev("P2","paper","Schick et al. 2023 · Toolformer · arxiv.org/abs/2302.04761","借鉴后续预测价值作为学习信号的思路。本方案的搜索词是弱代理，不是语言模型损失或任务正确性。")
#ev("P3","paper","The Complexity Trap · arxiv.org/abs/2508.21433","观察遮蔽需要作为简单对照，并单计成本与任务行为。研究设定不能保证每种宿主的摘要都有效。")
#ev("P4","paper","Hoeffding 1963 · Probability Inequalities for Sums of Bounded Random Variables · Theorem 2","仅独立有界变量可按指定上界使用。同族多次执行先聚合，依赖不明时不启用。")
#ev("P5","paper","RFC 9110 §9.2.2 · RFC 8259 §§7–8.1","借鉴非幂等重试前提，另证终端写入。JSON 在最终转义及 UTF-8 编码后记账。")
#ev("O1","oss","Pexpect 4.8 expect · Python selectors.BaseSelector.select","匹配、超时、结束和 I/O 就绪有各自语义。按可靠事件驱动，不把就绪误判为业务完成。")
#ev("O2","oss","pi-mono packages/coding-agent/src/core/tools/truncate.ts:31,75–95","为超长首行提供显式退路。原 API 实现只作比较，不增加依赖。")
#ev("O3","oss","Git diff · git-scm.com/docs/git-diff","复用变更概览、详细差分与显式基线分层思路，比较端点和上下文必须可还原。")
#pagebreak(weak:true)
== 本轮对照与原始来源
#ev("D8","probe","study/compare.py · related/squares.csv","按来源和具名标签审计，common 顶层至少 10 条仅 1 组完整四格，后查为 0 组。未校正任务难度。")
#ev("D9","probe","study/compare.py · related/ablation.csv 与 cells.csv","3,569 个锚点、21 组。训练按记录丢 48，训练零丢失仍丢 2。没有任务收益结论。")
#ev("D10","probe","study/preview.ts · related/preview.json","Pi 与 Qwen Code 的五种输入、十五个函数级观测。含落盘一致性和封装开销。缺完整宿主最终投影。")
#let works=csv("../related/works.psv",delimiter:"|",row-type:dictionary)
#for (i,w) in works.enumerate(){
 if calc.rem(i+3,8)==0 {pagebreak(weak:true)}
 let kind=if w.id=="B2" {"code"} else if w.id in ("B1","C10") {"oss"} else {"paper"}
 evidence(id:w.id,kind:kind,goals:("G-ALL",),source:w.name+" · "+w.edition,summary:w.finding+" "+w.boundary)
 text(size:8pt,fill:rgb("#075d57"))[#link(w.url)[#w.id ↗]　#w.req　#w.test]
}
#ev("LC1","code","~/inference/engines/llama.cpp/tools/server/server-common.cpp:148–169 · server-common.h","交叉检查 cache_n、prompt_n、predicted_n 与客户端事件。首 token 由提示末端得出。按每次请求的实际命中量划分缓存组。")
