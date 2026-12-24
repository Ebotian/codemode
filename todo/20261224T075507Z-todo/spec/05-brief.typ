#set text(size:10.5pt)
#set par(leading:0.78em)
#let teal=rgb("#07675E")
#let navy=rgb("#153454")
#text(fill:teal,weight:"bold",size:10pt)[AGENT INTERFACES   /   RESEARCH & ENGINEERING     ·     2026-12-24    /    #upper(sys.inputs.at("phase",default:"pre"))]
#v(12pt)
#text(size:24pt,weight:"bold",fill:navy)[让模型少做一次无用的决定]
#v(2pt)
#text(size:14pt,fill:teal)[跨 Agent、跨模型的双向字节流与行为优化]
#v(10pt)
#block(fill:rgb("#edf6f4"),inset:11pt,radius:3pt,width:100%)[
  从模型下一步做了什么，反推上一步缺了什么。工具首先消除可以确定的工作。确实要交还决定时，保留选择所需的最少证据。任何改动都要与原路径逐项比较。某些模型的收益不能抵销另一些模型的损失。
]
#v(7pt)
#grid(columns:(1fr,1fr,1fr),gutter:12pt,
 [#text(size:17pt,weight:"bold",fill:navy)[5,637 条] \ 23 个来源，30 个宿主标签。含无调用、摘要与不完整记录。],
 [#text(size:17pt,weight:"bold",fill:navy)[542,280 次] \ 516,352 次顶层动作，25,928 次嵌套调用。分层记账。],
 [#text(size:17pt,weight:"bold",fill:navy)[94.8%] \ 移除含 codemode 的整条记录，仍有 489,675 次顶层动作。])
#v(10pt)
#text(size:12pt,weight:"bold",fill:navy)[先做什么，为什么]
#table(columns:(0.8fr,2fr,2fr),inset:5pt,stroke:0.4pt+luma(196),
 table.header([*方向*],[*全库信号*],[*第一个可证伪的改动*]),
 [01 纠正],[5,263 组报错后改参转为成功。],[只替唯一可证的输入差异，执行前复核。],
 [02 追问],[3,785 个后查文字可在前文定位。],[保留既有证据，检验额外索引能否减少补查。],
 [03 等待],[101 对同句柄连续空轮询均无新输出。],[把等待变成事件订阅，保留随时中断。],
 [04 编码],[25,734 条长结果占已知结果字节 56.3%。],[让重复、变化与取回位置在一个视图共存。],
 [05 组合],[成功标签轨迹中 32,716 次管道操作候选。],[在已返回的快照上执行筛选、切片和比较。],
 [06 生成],[37,927 个路径类字段复用此前取值。],[先试有作用域的只读引用，验证少写后仍选对对象。],
)
#v(4pt)
#block(width:100%,stroke:0.65pt+teal,inset:9pt,radius:3pt)[
 *首项裁决　拒绝把学习到的摘要策略设为默认。* 在同预算下同时留出架构族和模型族，新增 8 次可见命中，另有 10 次原可见命中消失。即使只准训练中从未丢失的规则，也新增 1 次、丢失 2 次。详见“相关工作如何改变六条路线”。
]
#text(size:8.8pt,fill:teal)[本版含 W6800 真机行为对照。局部探针已验证，产品收益仍需多宿主与多模型确认。]
#pagebreak()
