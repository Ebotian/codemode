#import "../lib/schema.typ": algo
= 核心算子
#let use(s) = (mode:"adopted",spec:s,justification:"")
#let exact(s,j,e) = (mode:"deviated",spec:s,basis:"invariant",justification:j,evidence:(e,))
#algo(id:"A-WIN",name:"按决策窗口归因",domain:"离线学习",formula:true,
 complexity:(time:"O(N) ordered",space:"O(active windows + tasks)"),
 error-bound:"窗口内精确求和。无秩或值近似。标签分歧、缺失和抽样误差另报。",
 evidence:("C-DATA","P-NEXT","P-CHAIN","P-QW","L-ACI"),
 priors:(parallel:use("不同任务并行，组内按因果序"),probabilistic:use("留出任务簇分层随机配对"),rolling:use("按版本滚动发现，评估集冻结"),continuous:use("记录字节、时长和成本分布")),
 body:[
  对窗口 $w$，$B(w)=sum_(i in w) (a_i+r_i+p_i)$。三项按互斥片段记模型发出的工具参数、实际返回模型的结果、额外注入的工具说明与提示。用同一序列化器在最终边界计 UTF-8。缓存命中、重发、历史重注入另列明细。总消费另按每次请求完整工具相关上下文计量。多入口以投影 ID 分配，不能用父结果平均摊给子调用。无可见字节证据记 NA，不能算零。FV 检查索引分区和加法守恒，统计结论由真实试验给出。
 ])
#algo(id:"A-CUT",name:"保留可定位的互斥片段",domain:"1D 输出",formula:true,
 complexity:(time:"O(n + B)",space:"O(B) scratch"),
 error-bound:"超预算 0 B，重叠 0，未声明缺口 0。约束针对字节值，非分位秩。",
 evidence:("C-CUT","P-CUT","P-FV","L-JSON","O-PI"),
 priors:(parallel:exact("同一输出按序结算","后段必须知道前段实际转义长度及分隔符开销。","C-CUT"),probabilistic:exact("精确长度与区间","概率长度估计可能漏掉转义字节或制造假日志行。","P-CUT"),rolling:use("增量计算长度和尾部候选"),continuous:use("按剩余字节调节片段长度")),
 body:[
  将已净化正文分成不可拆转义单元。基础分割为 $[0,h),[h,n-t),[n-t,n)$，$h+t<=n$。在中段提升首条确证异常时，先从缺口扣除该区间。最终 $b_"keep"+b_"marker"+b_"sep"<=B$。分隔和定位符按实际长度预留，数字位数变化用上界再精算一次，禁止反复重扫。单行过长按字节子区间切，整行遗漏与局部遗漏分别计。没有空间时正文可空，缺口转到结构化元数据。投影连必要状态也容不下则执行前拒绝非法上限。
 ])
#algo(id:"A-STATE",name:"先确认已发生的动作",domain:"PTY 与批次",formula:true,
 complexity:(time:"O(events + steps) excluding matcher",space:"O(active sessions + bounded receipts)"),
 error-bound:"不确定写入的自动重发次数 0。状态枚举精确，提示符识别单独评估误判。",
 evidence:("C-STEP","C-IO","C-PI","P-REAL","P-CHAIN","L-RETRY","O-EXPECT"),
 priors:(parallel:use("独立会话并行，同一会话排队"),probabilistic:exact("以事件和写入凭据定性","推测动作完成会重复执行已有副作用或跳过未发送步骤。","P-CHAIN"),rolling:use("消费新事件，游标单调推进"),continuous:use("共享剩余时间和事件间隔")),
 body:[
  对顺序批次 $0<=c<=s<=n$，$c$ 为已取得终态回执的连续前缀，$s$ 为已开始尝试写入的前缀。$[c,s)$ 必须视为可能已执行，$[s,n)$ 确知未发送。终态含失败，和业务成功分开。默认串行最多一个在途。写入未知立即停发。匹配器现有正则代价另测并限输入，不声称任意正则线性。模型生成脚本里的并行调用用逐项 ID 集合，禁止套用前缀公式。
 ])
#pagebreak(weak:true)
#algo(id:"A-GATE",name:"复用已验证的修复与最小诊断",domain:"cm gate",formula:false,
 complexity:(time:"O(input + diagnostics) plus existing validators",space:"O(input + admitted patches)"),
 error-bound:"只在已有许可证明内自动提交，越权容忍 0。未证明时保留拒绝。",
 evidence:("C-GATE","C-HOST","P-NEXT","L-ACI"),
 priors:(parallel:use("独立检查并行，提交单点化"),probabilistic:exact("准入只用既有证明","历史成功率不能授权更改退出语义或文件写入边界。","C-GATE"),rolling:use("执行时刷新文件与能力快照"),continuous:exact("权限与裁决枚举","硬拒绝与允许之间没有合法的中间执行状态。","C-GATE")),
 body:[先核原始 veto，保持现有策略优先级与软硬分级。候选在副本内改写，全量复核后只提交一次。失败回滚到原文和原豁免状态。位置映回原输入。自动改写与提示分支互斥。])
#algo(id:"A-VIEW",name:"有条件地披露下一步",domain:"Pi 与 CLI",formula:false,
 complexity:(time:"O(facts + rendered bytes)",space:"O(bounded receipt)"),
 error-bound:"已确认阻塞信息漏报 0，正常路径新增提示 0 B。未知保持未知。",
 evidence:("C-HOST","C-PI","P-CHAIN","P-QW","L-ACI"),
 priors:(parallel:use("各子调用独立提取事实"),probabilistic:use("离线随机消融选择措辞，线上固定"),rolling:use("按证据版本去重，状态变化重置"),continuous:use("按可用预算调节可选上下文")),
 body:[先按安全边界、写入未知、终止、确定阻塞、截断、普通变化排序。保留全部关键事实，只选一条合法下一动作。无证据证明恢复时只描述子项事实。禁止从字符串或沉默推断脚本失败。])
