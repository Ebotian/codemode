#set text(size:10.5pt)
#set par(leading:0.8em)
#let teal = rgb("#075D57")
#let navy = rgb("#153454")
#let current = upper(sys.inputs.at("phase",default:"pre"))
#text(fill:teal, weight:"bold", size:10pt)[CODEMODE   /   cm  +  cm-pty     ·     2026-12-24     ·     #current]
#v(12pt)
#text(size:25pt,weight:"bold",fill:navy)[让工具完成确定的工作]
#v(3pt)
#text(size:14pt,fill:teal)[从真实轨迹优化模型的下一次动作]
#v(8pt)
#block(fill:rgb("#EEF6F4"),inset:11pt,width:100%,radius:3pt)[
  模型读完一维字节流后，应当能判断 *什么已经发生、还缺什么、下一步能做什么*。能由工具在权限内确定的事直接完成。只有仍需模型判断时才增加提示。把成功后无需再问、失败后无需猜测，作为共同设计目标。
]
#v(5pt)
#grid(columns:(1fr,1fr,1fr),column-gutter:10pt,
  [#text(size:18pt,weight:"bold",fill:navy)[120 → 2,063 B] \ 单行实测突破正文预算。先修复首尾重叠和虚构缺口。],
  [#text(size:18pt,weight:"bold",fill:navy)[39 / 50] \ 相邻 send 连续报错中，同一父脚本占多数。先处理工具内的连锁问题。],
  [#text(size:18pt,weight:"bold",fill:navy)[438 / 10,156] \ Harbor Pi 顶层 cm 结果至少 8 KiB 的调用占 4.3%，贡献 37.2% 的结果字节。])
#v(15pt)
#text(size:12pt,weight:"bold",fill:navy)[从现象到改动]
#v(2pt)
#table(columns:(0.7fr,2fr,2.25fr),inset:6pt,stroke:0.4pt+luma(205),
  table.header([*顺序*],[*实施范围*],[*应观察到的行为变化*]),
  [P0],[冻结当前版本和投影，建立行为窗口。修复超限、重复和错位。],[拿到可信证据。模型可直接定位被省略内容，无需重发原命令。],
  [P1],[区分发送、匹配、退出和业务完成。给批次补齐执行边界。],[已得到答案就继续。仍在运行时只等待差异。中途断开不盲重试。],
  [P1],[复用已有安全改写，改进 E106、W204 等剩余阻断。],[可修复请求一次完成。其余只改出错位置，避免重写整份脚本。],
  [P2],[校验外层投影、条件提示和精简工具说明。按任务做随机对照。],[在成功率受保护的条件下，更常直接选对下一步，整任务更短。],
)
#v(5pt)
#block(width:100%,inset:9pt,stroke:0.6pt+teal,radius:3pt)[
  #text(fill:teal,weight:"bold")[拟定验收线]　首个正确动作率提高 5 个百分点，额外模型回合减少 20%，任务双向字节减少 15%。分模型检验成功率，任何重复副作用或越权立即否决。
]
#v(4pt)
#text(size:12pt,weight:"bold",fill:navy)[决策依据]
- Pi 提供直接的嵌套调用证据。Qwen Code 提供跨模型工作负载。其他本机与公共轨迹用于检验接口迁移。各自保留采集差异。
- 上述为现状观测。8 KiB 是抽样切点。不能从长输出推断浪费，不能从两次报错推断模型重试。
- 本文交付方案和基线。状态以验证矩阵为准。PRE 只验证设计，模型收益须由新试验确认。
#v(5pt)
#text(size:8pt,fill:teal)[阅读顺序　优化目标 → 接口与实验 → 证据 → 算法与模块 → 需求与执行 → 验证矩阵]
#pagebreak()
