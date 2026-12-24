#import "../lib/schema.typ": algo
= 核心算子与先验
#let yes(s)=(mode:"adopted",spec:s)
#let no(s,j,e)=(mode:"deviated",basis:"invariant",spec:s,justification:j,evidence:(e,))
#let make(id,name,domain,formula,time,space,bound,e,pri,body)=algo(id:id,name:name,domain:domain,formula:formula,complexity:(time:time,space:space),error-bound:bound,evidence:e,priors:(parallel:pri.at(0),probabilistic:pri.at(1),rolling:pri.at(2),continuous:pri.at(3)),body:body)
#make("A0","证据图与可见投影","全体",true,"O(V+E) ordered","O(active IDs + DAG)","分区计数误差 0。未知不可插补。",("C1","C5","D0","P1","H1","H4","D8","LC1"),
 (yes("源间并行，分支内保持偏序"),no("按真实 ID 配对","按文本近似拼接会把孤立结果归到错误操作。","D0"),yes("版本化追加，旧批次冻结"),yes("记录字节、延迟和缺口")),
 [事件只分配一次。$N_"raw" = N_"canonical" + N_"alias"$。每次投影分别计可见片段。断开的 ID 另建孤点。缺口进入覆盖表。])
#make("A1","受限纠正","01",false,"O(tree + patches) plus oracles","O(tree)","只准唯一、可证且无副作用差异的替代。",("D1","C2","P1","F1","F2","F3"),
 (yes("独立前提并查"),no("授权域内全称验证","任何历史置信度都不能替代写入和意图等价证明。","C2"),yes("能力快照失效即重查"),no("离散许可","权限边界不存在可以执行一半的中间状态。","C2")),
 [保留原 veto，枚举类型化差异，取唯一可验证的等价类。校验失败恢复原判。原始请求与变换请求只提交一次。])
#make("A2","后查反推投影","02",true,"O(KN) fixed K","O(K bins + B)","目标词保留按集合判定，丢失 0。相关性不能证明收益。",("D2","P2","P3","O2","Q1","Q2","Q3","V1","D9"),
 (yes("留出组并行"),yes("分层试验提名候选"),yes("版本漂移更新发现集"),yes("按字节与位置分布排序")),
 [在相同预算下比较原可见集 $S$ 与候选 $T$，要求 $S subset.eq T$，并保护所有关键事实。预测只能支配新增片段，不能删除基线证据。])
#pagebreak(weak:true)
#make("A3","等待与写入凭据","03",true,"O(events) excluding matcher","O(active operations)","不确定写入重试 0，确认的唤醒漏报 0。",("D3","C3","O1","P5","W1","W2","W3"),
 (yes("独立目标共享订阅"),no("以提交凭据驱动","时间预测不能单独判定用户输入已被进程消费。","C3"),yes("单调游标迭代"),yes("剩余时间与背压")),
 [顺序批次中 $0 <= c <= s <= n$，c 为终态回执前缀，s 为尝试写入前缀。中段未知不重发。并发操作按 ID 集合证明，无全局前缀。])
#make("A4","可逆证据编码","04",true,"O(bytes) streaming","O(B + bounded references)","字节值和顺序精确，基线失效则原文。",("D4","C4","P3","O2","O3","B1","B2","D10","G1"),
 (yes("不同对象并行编码"),no("最终长度精算","概率估长可能让预算标记挤掉最后的决定性字段。","C4"),yes("有界基线与增量"),yes("按剩余空间分配")),
 [仅可逆通道要求 $"decode"("encode"(x,b),b)=x$，$|"frame"|<=B$。可见提示、分隔与取回引用一并计费。模型不直接解码底层压缩。])
#make("A5","只读操作组合","05",true,"O(input + emitted) slice","O(B + ranges)","对象、值、顺序和退出状态精确一致。",("D5","C1","O3","C6","C7","C8","C9","C10"),
 (yes("无读写冲突才并行"),no("确定性代数","重排非交换的选择与截断会改变下游看到的集合。","D5"),yes("快照版本更新即撤销"),yes("按复用次数与成本排序")),
 [对纯只读完整快照，验证 $F_(a,b)(x) = b(a(x))$，同时比较错误和副作用。先完成字面筛选再切片，不能交换顺序。排序另算复杂度，不属于首批算子。])
#pagebreak(weak:true)
#make("A6","生成参数恢复","06",true,"O(args + bindings)","O(scope cap)","唯一反解，参数差异 0，过期拒绝。",("D6","P5","O3","G1","G2","G3","D12"),
 (yes("独立绑定并行"),no("唯一反解","近似命中可能选择错误对象并造成越界访问。","D6"),yes("代际和上下文驱逐"),yes("按完整生成成本分档")),
 [仅当 $"expand"("short"(q,s),s)=q$ 且作用域 $s$ 未变时才启用短表示。模型显式值与继承状态冲突时不静默覆盖。])
#make("A7","逐域支配与回退","发布",true,"O(groups × metrics × clusters)","O(groups × metrics)","确定性域零损。统计域全族单侧误放界 0.05，仅在声明假设下。",("D7","P4","D2","H2","H3","V1","V2","V3"),
 (yes("独立簇并行试验"),yes("随机顺序和同时置信界"),yes("滚动失效，独立确认"),yes("使用完整成本向量")),
 [在逐事件硬证据完备后检查各域所有端点的同时界。未知即旁路。必须重新验证包括后续反应在内的组合结果，不能把单项改善相加。])

== 验证工具的职责
- 整数、集合、有限状态变化和反例用 Z3。涉及实数、对数、向上取整与概率定理的证明用 Lean 或可检查的保守上界。以有理区间验证阈值舍入方向。记录所有前提，禁止用统计抽样证明零错误。
- 实现需把源码前置条件、转移、编码器与抽象模型关联，独立 witness 重算，注入违反前提却声称通过的反例。任何 unknown、无查询、前提矛盾、漏项或未绑定代码修订都须失败。
- 所有复杂度指目标程序，B 为输出限额，N 为记录数，K 在投影实验表示候选数。真实解析器、外部 oracle、系统调用、跨语言序列化和任务成本均另测。研究脚本的全量扫描不进入生产包。
